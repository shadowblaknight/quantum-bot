/* eslint-disable */
// api/desk-tripwire.js — the relay that wakes the gold DESK on a tripwire
//
// WHY THIS EXISTS
//   The desk's scheduler floor is ONE HOUR. On 2 Dec 2026 a clean 3R setup
//   completed at 13:50 and was finished by 14:05 — fifteen minutes — and the
//   hourly run arrived at 14:08 to a dead trade. TradingView can see it the
//   instant it prints; it just cannot reach Claude, because TradingView alert
//   webhooks send a body and NO custom headers, so they cannot authenticate
//   against any API. This endpoint is the one hop in between.
//
// THE CHAIN
//   QB DESK TRIPWIRE (Pine, 5m)  ->  alert fires on a sweep+reclaim
//     -> POST here (secret in the QUERY STRING, see below)
//       -> opens a GitHub issue labelled `desk-tripwire`
//         -> the Claude webhook trigger fires the desk on issues.opened
//           -> the desk does the full top-down read and decides
//
//   Why an ISSUE and not a repository_dispatch: the trigger API accepts only
//   push, pull_request.*, issues.*, issue_comment and release.* — there is no
//   repository_dispatch. An issue also needs a token with ONLY `Issues: write`,
//   which cannot touch the code, whereas a push marker would need
//   `Contents: write`. Narrower blast radius for the same result, and it
//   leaves a timestamped audit trail of every fire for free.
//
// WHAT IT DELIBERATELY DOES NOT DO
//   - it does NOT decide anything, and it carries no view on direction. The
//     desk re-derives the whole picture from live bars when it wakes, so the
//     payload here is deliberately thin: waking it is the entire job.
//   - it NEVER touches the broker, the bot's settings, Redis, or any trading
//     code path. It imports nothing from this project on purpose.
//   - it holds no webhook key and is unrelated to api/webhook.js. The live
//     trading webhook is not involved and must not be.
//
// AUTH, and why it is a query parameter
//   TradingView cannot send headers, so the shared secret rides in the URL
//   that is stored in HIS alert configuration. That keeps the Pine script
//   itself key-free — it gets pasted around and must stay clean. The secret
//   does appear in Vercel request logs, which is accepted knowingly: the worst
//   anyone can do with it is WAKE CLAUDE. It cannot place, size or modify a
//   trade, and the desk is paper-only regardless.
//
// ENV (both set in Vercel, never committed):
//   DESK_TRIPWIRE_SECRET  — the ?k= value. Any long random string.
//   DESK_GITHUB_TOKEN     — fine-grained PAT, `Issues: Read and write` on
//                           shadowblaknight/quantum-bot and NOTHING else.

const REPO = process.env.DESK_TRIPWIRE_REPO || 'shadowblaknight/quantum-bot';
const LABEL = 'desk-tripwire';
const MIN_GAP_MS = 3 * 60 * 1000;   // at most one wake every 3 minutes
const UA = 'qb-desk-tripwire';

function gh(path, token, init) {
  return fetch('https://api.github.com/repos/' + REPO + path, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': UA,
      'Content-Type': 'application/json',
      ...(init && init.headers)
    }
  });
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ ok: false, error: 'POST only' });
  }

  const secret = process.env.DESK_TRIPWIRE_SECRET;
  const token = process.env.DESK_GITHUB_TOKEN;
  if (!secret || !token) {
    // Say WHICH one is missing - a generic 500 here would be a 20-minute
    // debugging session with no way to see inside the function.
    return res.status(500).json({
      ok: false,
      error: 'relay not configured',
      missing: [!secret && 'DESK_TRIPWIRE_SECRET', !token && 'DESK_GITHUB_TOKEN']
        .filter(Boolean)
    });
  }

  const given = (req.query && (req.query.k || req.query.key)) || '';
  // length-aware compare, so a wrong key cannot be narrowed by timing
  let ok = given.length === secret.length;
  for (let i = 0; i < secret.length; i++) {
    if (given.charCodeAt(i) !== secret.charCodeAt(i)) ok = false;
  }
  if (!ok) return res.status(401).json({ ok: false, error: 'bad key' });

  // The body is whatever the Pine alert() built. Keep it as TEXT: if the
  // script is ever edited and the JSON breaks, the desk should still be woken
  // rather than the relay 500ing on a parse error.
  let raw = req.body;
  if (raw && typeof raw === 'object') raw = JSON.stringify(raw);
  raw = String(raw == null ? '' : raw).slice(0, 1500);

  const now = new Date();
  const stamp = now.toISOString().replace('T', ' ').slice(0, 16) + 'Z';

  try {
    // ---- throttle. A tripwire storm would otherwise open an issue each time
    // and fire a desk run each time.
    const recent = await gh(
      '/issues?state=all&labels=' + LABEL + '&per_page=1', token
    );
    if (recent.ok) {
      const arr = await recent.json();
      if (Array.isArray(arr) && arr.length) {
        const age = Date.now() - Date.parse(arr[0].created_at);
        if (age >= 0 && age < MIN_GAP_MS) {
          return res.status(200).json({
            ok: true, skipped: 'throttled',
            secondsSinceLast: Math.round(age / 1000)
          });
        }
      }
    }

    // ---- make sure the label exists. Self-bootstrapping on purpose: there is
    // nothing for him to create by hand, and 422 already_exists is success.
    const mk = await gh('/labels', token, {
      method: 'POST',
      body: JSON.stringify({
        name: LABEL, color: 'B60205',
        description: 'A sweep+reclaim completed. Wakes the gold desk.'
      })
    });
    if (!mk.ok && mk.status !== 422) {
      const t = await mk.text();
      return res.status(502).json({
        ok: false, step: 'create-label', status: mk.status,
        detail: t.slice(0, 300)
      });
    }

    // ---- the wake itself
    const issue = await gh('/issues', token, {
      method: 'POST',
      body: JSON.stringify({
        title: 'DESK TRIPWIRE ' + stamp,
        labels: [LABEL],
        body: [
          'A structural sweep and reclaim completed on OANDA:XAUUSD 5m and',
          'passed the tripwire gates. **This is a wake-up, not a decision.**',
          '',
          'Read the chart live and run THE DESK ROUTINE in',
          '`bt/TRADING_JOURNAL.md` from step 0. Do not trade off the numbers',
          'below - they are a few minutes old by the time you read them, and a',
          'level posted earlier is exactly what the journal forbids acting on.',
          '',
          '```json', raw, '```',
          '',
          '_relay: api/desk-tripwire.js_'
        ].join('\n')
      })
    });
    if (!issue.ok) {
      const t = await issue.text();
      return res.status(502).json({
        ok: false, step: 'create-issue', status: issue.status,
        detail: t.slice(0, 300)
      });
    }
    const j = await issue.json();
    return res.status(200).json({
      ok: true, woke: true, issue: j.number, url: j.html_url, at: stamp
    });
  } catch (e) {
    return res.status(502).json({ ok: false, error: String(e).slice(0, 300) });
  }
};
