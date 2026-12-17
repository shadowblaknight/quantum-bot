/* eslint-disable */
// api/webhook.js  (Pilot Dashboard v1.1 — manual mode routing)
//
// Adds: when decision.tradingMode === 'manual', writes setup to watched-setups
// for the cron to monitor + notifies user via Telegram. Does NOT place an order.
// Auto mode flow is unchanged.
// ----------------------------------------------------------------------------

const { getRedis, applyCors, roundToPipSize } = require('./_lib');
const { resolveSymbol } = require('./symbol-resolver');
const { fetchAccount, fetchPositions, fetchOrders, fetchCandles, fetchPrice } = require('./broker');
const { placeLimitOrder, placeMarketOrder } = require('./execute');
const { notifyTradePlaced, sendOnce } = require('./telegram');
const { getAssetById } = require('./asset-registry');
const { applyRulesToSignal, logActivity, getTodaysPnL } = require('./rules-store');
const { addWatchedSetup } = require('./watched-setups');
const { templateLabelMap, REACTION_TEMPLATES, SPECIALIST_SIGNALS, LEGACY_TEMPLATES } = require('./_templates');
const { evaluateReactionMTF, tfSetForMode } = require('./reaction-filter');
const { evaluateSignalQuality }             = require('./signal-quality');
const { checkKillZone }                     = require('./kill-zones');
const { getTradeSettings }                  = require('./settings-store');
const { notifySpecialistTradePlaced }       = require('./telegram');
const TEMPLATE_LABELS = templateLabelMap();

// ── V20 Specialist Mode ───────────────────────────────────────────────────────
// true  = only specialist signals accepted; ALL legacy templates are history
// false = legacy templates still active alongside specialists (pre-V20 behaviour)
const V20_SPECIALIST_MODE = true;

// Active sub-signals per specialist — API-level hard gate.
// If zoneType is NOT in this list the signal is silently dropped.
// Update here when a new confirmed signal is unlocked in a specialist Pine.
const SPECIALIST_ALLOWED_ZONES = {
  // GS1 active: M=FRB, H=NYORB, U=SYD, G=LORB.
  // All other sub-signals (FVG, Asian-H/L, SB-FVG, PSYCH, PSYCH-EXT) dropped silently.
  // Without the zone listed here the webhook drops every alert for it silently
  // as specialist-zone-inactive — the same class of miss that blocked
  // sp500-specialist twice.
  //
  // 'SYD'  added 2026-09-16 (Signal U, Sydney ORB).
  // 'LORB' added 2026-09-21 (Signal G, London ORB 08:00-08:30). THIS LINE ARMS G
  //   FOR REAL MONEY — until it existed G fired alerts that were dropped, which
  //   is how it was watched safely against live price.
  //
  //   G MUST NOT SHIP WITHOUT THE OVERLAP GUARD in section 7b. G trades
  //   08:30-11:00, inside M's 07:30-11:00, and the old guard only saw FILLED
  //   positions — so an unfilled M limit was invisible and both could rest, then
  //   both fill, in the same direction. The backtest behind this config ran
  //   pyramiding=0 (one trade at a time), so two same-way fills is a
  //   configuration that was never measured. Both changes live in this file, so
  //   one deploy ships them together; do not cherry-pick this line.
  'gold-specialist':   ['FRB', 'NYORB', 'SYD', 'LORB'],
  // gold-specialist-2 retired — signals get 200 template-disabled from webhook
  'nas100-specialist': ['AMD-FVG'],        // Session Intel: Asian range → London sweep → ORB BOS → NY FVG entry (14:00–16:00 UTC)
  'gbpusd-specialist': ['SFP-L', 'SFP-H', 'AOI-D', 'AOI-W'], // Alex G: Asian SFP + Daily/Weekly AOI zones (London KZ + NY)
  'ger40-bg-specialist': ['B', 'G'], // Frankfurt ORB (B) + London 3-Phase FVG (G), Tue+Thu only
  'sp500-specialist':   ['FRB', 'NYORB'], // Frankfurt ORB (M) + NY ORB (H), Mon+Fri only
};

// v14: tick-rounding must NOT depend on _lib exporting roundToPipSize. If that
// import is ever undefined, calling it would throw mid-placement and silently
// drop EVERY auto-mode trade (skips bypass this path), which looks exactly like
// "signals deliver but never trade". Use the import when it's a real function,
// otherwise fall back to an identical local implementation.
const _roundTick = (typeof roundToPipSize === 'function')
  ? roundToPipSize
  : (value, step, mode) => {
      const s = (step && isFinite(step) && step > 0) ? step : 0.0001;
      const q = value / s;
      const r = mode === 'down' ? Math.floor(q) : mode === 'up' ? Math.ceil(q) : Math.round(q);
      const dec = Math.max(0, Math.min(10, ((String(s).split('.')[1]) || '').length));
      return parseFloat((r * s).toFixed(dec));
    };

const PINE_TO_ASSET = {
  XAUUSD: 'gold', GOLD: 'gold', XAUUSDPRO: 'gold',  // gold aliases (TVC:GOLD, broker PRO variant)
  EURUSD: 'eurusd', GBPUSD: 'gbpusd', USDJPY: 'usdjpy',
  // NAS100 aliases — NAS100.s (Spreadex) strips to NAS100S; NDQ was previously the feed symbol.
  NAS100: 'nas100', NAS100S: 'nas100', NDQ: 'nas100', US100: 'nas100', USTEC: 'nas100',
  NDX: 'nas100', USTECH: 'nas100', NASDAQ: 'nas100', NAS100M: 'nas100', USTECCASH: 'nas100',
  // SP500 aliases — US500.cash (FTMO) strips to US500CASH after non-alphanumeric removal
  SP500: 'us500', US500: 'us500', SPX500: 'us500', SPX: 'us500',
  US500CASH: 'us500', US500S: 'us500', US500M: 'us500',
  BTCUSD: 'btc', BTCUSDT: 'btc', BTCUSDC: 'btc',
  // GER40 aliases — GER40.s (Spreadex) strips to GER40S; others map directly
  GER40: 'ger40', GER40S: 'ger40', DE40: 'ger40', DAX: 'ger40', DAX40: 'ger40', GER40M: 'ger40',
};

const DEDUPE_PREFIX = 'v13:webhook:dedupe:';
const DEDUPE_TTL = 60 * 60;

// V20: specialists accepted; legacy templates still listed so stale TV alerts
// get a 200 (not a 400) and are silently classified as history.
const ACCEPTED_TEMPLATES = V20_SPECIALIST_MODE
  ? [...SPECIALIST_SIGNALS, ...LEGACY_TEMPLATES]
  : ['reaction','reaction-fvg','reaction-ifvg','reaction-ext','orb','orb-pro',
     'silver-bullet','unicorn','turtle-soup','judas-swing','ote-continuation',
     'am-ifvg','gold-fvg','gold-sb','frankfurt-orb','ny-orb',
     ...SPECIALIST_SIGNALS];

// V20: ALL legacy templates are history — silently accepted but never executed.
// Returns 200 with executed:false so TradingView does not retry.
const DISABLED_TEMPLATES = V20_SPECIALIST_MODE
  ? LEGACY_TEMPLATES
  : ['ote-continuation'];

// SB_IMMEDIATE_ONLY: when true, silver-bullet signals that route as retest
// (limit) entries are suppressed. Immediate (market) entries are unaffected.
// Set to false to restore silver-bullet retest entries.
const SB_IMMEDIATE_ONLY = true;

// REACTION_RETEST_BLOCK: reaction templates fire when price is AT the zone, so a
// pending limit either sits above market (→ INVALID_PRICE) or misses the move.
// Recognition memory drill: retest entries on reaction templates = 72% loss rate in
// the short-hold bucket (≤33 min). Explicit retest payloads (actualStyle='retest') are
// already converted to immediate in the sync handler; this catches pre-v15.7 fallthrough.
// Set to false to restore reaction retest (limit) entries.
const REACTION_RETEST_BLOCK = true;

// ── Per-template instrument blocklist ────────────────────────────────────────
// ORB bleeds on BTC and NAS100 (wide opening ranges → far stops → fakeouts).
// All other templates on those instruments remain fully active.
// To re-enable ORB on BTC/NAS100: remove the key or empty the array.
const TEMPLATE_INSTRUMENT_BLOCKS = {
  'orb': ['btc', 'nas100'],
};

// ── Session-open cooldown ─────────────────────────────────────────────────
// Recognition memory simulation: NY 13:30 open catches only losses (0W/4L).
// London 08:00 was removed — it blocked ORB/ORB-pro wins that are designed to
// fire at London open. NY-only window is safe but small; kept for now.
// To disable: set to 0.
const SESSION_OPEN_COOLDOWN_MINS = 0; // was 15 — dropped: blocks ORB/ORB-PRO which fire exactly at NY open

function _escHtml(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function withTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

const BALANCE_CACHE_KEY = 'v13:account:balance';

// 2000ms here was the cause of the 2026-09-29 0.05-lot trade.
//
// broker.js already learned this exact lesson once - see its RESILIENCE CONFIG
// comment: a short timeout "aborts slow-but-ALIVE MetaAPI responses early", and
// it was raised to 14s because "MetaAPI has been observed taking >8s during
// low-activity hours". That fix never reached this caller, which kept racing
// the same call at 2s - TIGHTER than the 3.5s already proven too short.
//
// So any balance read slower than 2s was discarded, sizing fell through to the
// cache and then to the hardcoded 10000. Worse, withTimeout does not cancel the
// underlying fetch: a good balance arriving at 3s was thrown away AND never
// written to the cache, which made the NEXT trade more likely to fail the same
// way. That is what turned one slow response into a self-perpetuating failure.
//
// 10s sits above the >8s MetaAPI has been seen taking, inside broker.js's own
// 14s abort, and leaves ~20s of webhook.js's 30s maxDuration for placement.
const BALANCE_FETCH_MS = parseInt(process.env.BALANCE_FETCH_MS, 10) || 10000;

async function getCapitalFast() {
  const r = getRedis();
  const live = fetchAccount();

  // Late-arrival catcher. If the read beats the race we cache it below as
  // usual; if it arrives AFTER, this still warms the cache for next time.
  // Discarding a slow-but-good balance is what made the failure compound.
  live.then((a) => {
    const b = a && (a.balance || a.equity);
    if (b && r) { try { r.set(BALANCE_CACHE_KEY, String(b), { ex: 86400 }).catch(() => {}); } catch (_) {} }
  }).catch(() => {});

  const account = await withTimeout(live, BALANCE_FETCH_MS, null);
  if (account && (account.balance || account.equity)) {
    const bal = account.balance || account.equity;
    if (r) { try { await r.set(BALANCE_CACHE_KEY, String(bal), { ex: 86400 }); } catch (_) {} }
    return bal;
  }
  if (r) {
    try { const raw = await r.get(BALANCE_CACHE_KEY); if (raw) return parseFloat(raw); }
    catch (_) {}
  }
  return 10000;
}

function isTradingEnabled() {
  return process.env.QB_TRADING_ENABLED === 'true';
}

function parseDualFormat(body) {
  if (!body) return { ok: false, error: 'empty body' };
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    return { ok: true, payload: body };
  }
  const text = typeof body === 'string' ? body : String(body);
  const delimIdx = text.indexOf('\n---');
  if (delimIdx < 0) {
    try { return { ok: true, payload: JSON.parse(text.trim()) }; }
    catch (_) { return { ok: false, error: 'no --- delimiter and body is not JSON' }; }
  }
  const jsonPart = text.slice(delimIdx + 4).trim();
  try { return { ok: true, payload: JSON.parse(jsonPart) }; }
  catch (e) { return { ok: false, error: `JSON parse failed: ${e.message}` }; }
}

async function alreadyExecuted(dedupeKey) {
  if (!dedupeKey) return false;
  const r = getRedis();
  if (!r) return false;
  try { return (await r.get(DEDUPE_PREFIX + dedupeKey)) != null; }
  catch (e) { console.warn('[webhook] Redis dedupe check failed — dedupe disabled for this request:', e && e.message); return false; }
}

async function markExecuted(dedupeKey, info, ttlSeconds = DEDUPE_TTL) {
  const r = getRedis();
  if (!r || !dedupeKey) return;
  try { await r.set(DEDUPE_PREFIX + dedupeKey, JSON.stringify(info), { ex: ttlSeconds }); }
  catch (_) {}
}

async function skipWithReason({ res, dedupeKey, pineTicker, template, reason, extras = {}, notify = true }) {
  await logActivity({
    type: 'skip', asset: extras.assetId || null, template,
    direction: extras.direction || null, reason, ...extras,
  });
  if (notify) {
    try {
      await sendOnce(`skip:${dedupeKey || reason}`,
        `⚠️ <b>Signal SKIPPED — ${pineTicker || extras.assetId || ''}</b>\n\n` +
        (template ? `Template: ${template}\n` : '') +
        `Reason: <code>${reason}</code>`);
    } catch (_) {}
  }
  return res.status(200).json({ ok: true, executed: false, reason, ...extras });
}

// =====================================================================
// FAST-ACK REFACTOR (v1.2)
//   TradingView's webhook waits only a few seconds and does NOT retry. The
//   old flow placed the MetaAPI order INLINE before responding, so a slow
//   broker round-trip blew that budget -> "request took too long and timed
//   out", even though the order usually still placed late. Fix: validate just
//   enough to ACK TradingView instantly (sub-second), then run the heavy
//   pipeline (fetch, rules, place, notify) AFTER the response via waitUntil.
//   The broker latency no longer has TradingView waiting on it.
//   Behaviour (auto place, manual watch, skips, dedupe, Telegram) is identical
//   to v1.1 — only the response timing changed.
// =====================================================================

// Vercel's waitUntil keeps the function alive for post-response work. Optional:
// if '@vercel/functions' isn't installed we fall back to awaiting the pipeline
// (the async handler stays pending, so Node serverless keeps it alive anyway).
let _waitUntil = null;
try { ({ waitUntil: _waitUntil } = require('@vercel/functions')); } catch (_) {}

// Background skip = skipWithReason without res (used after the ACK).
async function bgSkip({ dedupeKey, pineTicker, template, reason, extras = {}, notify = true }) {
  await logActivity({
    type: 'skip', asset: extras.assetId || null, template,
    direction: extras.direction || null, reason, ...extras,
  });
  if (notify) {
    try {
      await sendOnce(`skip:${dedupeKey || reason}`,
        `\u26a0\ufe0f <b>Signal SKIPPED \u2014 ${pineTicker || extras.assetId || ''}</b>\n\n` +
        (template ? `Template: ${template}\n` : '') +
        `Reason: <code>${reason}</code>`);
    } catch (_) {}
  }
}

// The heavy pipeline. Runs AFTER TradingView has been acked. NEVER touches res.
async function processSignalBackground({ p, assetId, pineTicker, dedupeKey, entry, sl, tp1, tp2, tp3 }) {
  const isSpecialist = SPECIALIST_SIGNALS.includes(p.template);

  // Specialist sub-signal gate: only the confirmed-active zoneType executes.
  // Any other zoneType (inactive Pine module that still fires) is dropped silently.
  if (isSpecialist) {
    const allowed = SPECIALIST_ALLOWED_ZONES[p.template];
    if (allowed && p.zoneType && !allowed.includes(p.zoneType)) {
      try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction || null, reason: `specialist-zone-inactive:${p.zoneType}` }); } catch (_) {}
      return; // silent — expected; Pine module is disabled but can still compile an alert
    }
  }
  // ── SESSION OPEN COOLDOWN ─────────────────────────────────────────────────
  // Block signals fired within SESSION_OPEN_COOLDOWN_MINS of London (08:00 UTC)
  // or NY (13:30 UTC). Checked before shadows/positions so no wasted work.
  if (SESSION_OPEN_COOLDOWN_MINS > 0) {
    const _d   = new Date(p.timestamp || Date.now());
    const _hm  = _d.getUTCHours() * 60 + _d.getUTCMinutes();
    const _opens = [{ label: 'NY-13:30', hm: 810 }];
    const _hit  = _opens.find(o => (_hm - o.hm + 1440) % 1440 < SESSION_OPEN_COOLDOWN_MINS);
    if (_hit) {
      const _minsIn = (_hm - _hit.hm + 1440) % 1440;
      return bgSkip({
        dedupeKey, pineTicker, template: p.template,
        reason: `session-open-cooldown:${_hit.label}+${_minsIn}min`,
        extras: { assetId, direction: p.direction },
        notify: true,
      });
    }
  }
  // ─────────────────────────────────────────────────────────────────────────


  // ── PHASE 4 SESSION-CONTEXT SHADOW ───────────────────────────────────────
  // Registered directly with _waitUntil in the main handler (see below), NOT
  // here. waitUntil() called from inside background async code is a no-op —
  // Vercel captures the lifecycle set before res is sent. Keeping this block
  // empty prevents a double-call; the main handler owns the registration.
  // ─────────────────────────────────────────────────────────────────────────

  // 6. Bounded fetch
  const [positions, restingOrders, capital] = await Promise.all([
    withTimeout(fetchPositions(), 1500, []),
    // Runs in the SAME Promise.all, so it costs no extra wall-clock latency on
    // the entry path. Needed because a C2 retest limit can rest unfilled for
    // hours — see the direction-aware guard below.
    withTimeout(fetchOrders(), 1500, []),
    getCapitalFast(),
  ]);

  // 7. Position-already-open check.
  // Specialists (V20): one position per asset — any open QB-V20 position on the
  //   same instrument blocks a second specialist entry. Specialists handle their
  //   own multi-position logic at the Pine level.
  // Legacy templates: block only the SAME template on the same instrument.
  const _known = Object.keys(TEMPLATE_LABELS).sort((a, b) => b.length - a.length);
  const _tmplFromComment = (c) => {
    if (!c) return null;
    if (/^QB-V20-GS2-/.test(c)) return 'specialist-2'; // gold-specialist-2 positions (H1)
    if (/^QB-V20-/.test(c)) return 'specialist';        // all other V20 specialist positions (15m)
    const m = c.match(/^QB-V1[23]-(.+)$/);
    if (!m) return null;
    const rest = m[1];
    for (const t of _known) { if (rest === t || rest.startsWith(t + '-')) return t; }
    return rest.split('-')[0];
  };
  const existing = (Array.isArray(positions) ? positions : []).find((pos) => {
    const sameInstrument = (pos.assetId === assetId) ||
      (pos.symbol && pineTicker && pos.symbol.toUpperCase().includes(pineTicker));
    if (!sameInstrument) return false;
    if (isSpecialist) {
      const posKind = _tmplFromComment(pos.comment);
      // gold-specialist-2 has its own slot — only blocked by another S2 position.
      // gold-specialist (15m) and gold-specialist-2 (H1) can coexist.
      if (p.template === 'gold-specialist-2') return posKind === 'specialist-2';
      // ger40-bg-specialist: B and G are independent setups — allow both to coexist.
      // Comment format: QB-V20-ger40-B or QB-V20-ger40-G. Block only same zone.
      if (p.template === 'ger40-bg-specialist' && posKind === 'specialist') {
        const existingZone = (pos.comment || '').match(/QB-V20-\w+-(\w+)$/)?.[1];
        if (existingZone && existingZone !== p.zoneType) return false;
      }
      return posKind === 'specialist';
    }
    return _tmplFromComment(pos.comment) === p.template;
  });
  // ── 7b. DIRECTION-AWARE OVERLAP RULE — gold-specialist ONLY ─────────
  // The check above reads /positions, which lists FILLED trades only. A C2
  // retest limit can rest unfilled for hours, so it is invisible there: M arms
  // a limit at 08:00, G fires at 09:00, the guard sees no position, and both
  // orders go live. The backtest that produced 99.44% ran pyramiding=0 — one
  // trade at a time — so two simultaneous fills are a configuration that was
  // never tested, not a tolerable edge case.
  //
  // THE RULE (M 07:30-11:00, G 08:30-11:00 overlap; H at 14:30 can still meet
  // a morning limit that never expired):
  //
  //   SAME DIRECTION  -> ignore the new signal. It is the same idea, and the
  //     earlier signal entered earlier, so it has more room to its target. The
  //     later break is confirmation, not a second trade. This is also the only
  //     genuinely dangerous case: two orders the same way is 2x size on one
  //     idea, ~$15k of risk at 0.5 lot with 150-pt stops.
  //
  //   OPPOSITE DIRECTION -> take it. The new break invalidates the old one.
  //     Opposing positions net out, so exposure during the overlap goes DOWN,
  //     not up. Then:
  //       - blocker is a FILLED position -> the bot never closes trades by
  //         itself here, so it shouts on Telegram and you close it by hand.
  //       - blocker is only a RESTING limit -> nothing to close manually, and
  //         its level is dead the moment price broke the other way. Cancel it,
  //         otherwise it fills later into an unintended hedge.
  //
  // Scoped to gold-specialist deliberately. sp500/nas100/gbpusd/ger40 keep the
  // original "any specialist position blocks" rule — this logic was measured on
  // gold's M/G/H overlap and nothing else.
  const _GOLD_DIR_RULE = p.template === 'gold-specialist';
  const _dirOf = (x) => {
    if (!x) return null;
    if (x.direction === 'LONG' || x.direction === 'SHORT') return x.direction;
    const t = String(x.type || '');
    if (/BUY/i.test(t))  return 'LONG';
    if (/SELL/i.test(t)) return 'SHORT';
    return null;
  };
  const _newDir = p.direction === 'LONG' ? 'LONG' : 'SHORT';

  // NOTE: fetchOrders returns null on broker error (not []), exactly like
  // fetchPositions. Treating null as "no orders" here matches how the position
  // check above already behaves — on a broker outage the guard degrades to the
  // old blind behaviour rather than blocking every trade.
  const restingOrder = _GOLD_DIR_RULE
    ? (Array.isArray(restingOrders) ? restingOrders : []).find((o) => {
        const sameInstrument = (o.assetId === assetId) ||
          (o.symbol && pineTicker && o.symbol.toUpperCase().includes(pineTicker));
        return sameInstrument && _tmplFromComment(o.comment) === 'specialist';
      })
    : null;

  if (_GOLD_DIR_RULE && (existing || restingOrder)) {
    const _blockerIsPos = !!existing;
    const _blocker      = existing || restingOrder;
    const _blockerDir   = _dirOf(_blocker);

    // Unknown direction is treated as SAME — never place on an ambiguous read.
    if (!_blockerDir || _blockerDir === _newDir) {
      return bgSkip({
        dedupeKey, pineTicker, template: p.template,
        reason: _blockerIsPos ? 'same-direction-position-open' : 'same-direction-order-resting',
        extras: {
          assetId, newDirection: _newDir, blockerDirection: _blockerDir || 'unknown',
          blockerKind: _blockerIsPos ? 'position' : 'resting-order', blockerId: _blocker.id,
        },
        notify: true,
      });
    }

    // Opposite direction — the old idea is invalidated.
    if (_blockerIsPos) {
      // A position and a resting order CAN both be live: the OCO fade leg sits
      // on the opposite side until manage-trades cancels it on first fill, and
      // that cron only runs every 60s. If we place a reversal while that fade
      // is still armed, the fade can fill too and leave three legs open. Any
      // resting specialist order is stale the moment a reversal is confirmed,
      // so clear it before adding a new one.
      let _staleCxl = null;
      if (restingOrder) {
        try {
          const { cancelBrokerOrder } = require('./watcher');
          const _r = await cancelBrokerOrder(restingOrder.id).catch((e) => ({ ok: false, error: e?.message }));
          _staleCxl = _r && _r.ok ? 'cancelled' : `failed: ${(_r && _r.error) || 'unknown'}`;
        } catch (e) { _staleCxl = `failed: ${e?.message}`; }
      }
      await logActivity({
        type: 'reversal-signal', asset: assetId, template: p.template,
        direction: _newDir, reason: 'opposite-direction-position-open',
        blockerId: _blocker.id, blockerDirection: _blockerDir,
        staleOrderId: restingOrder ? restingOrder.id : null, staleOrderCancel: _staleCxl,
      });
      try {
        await sendOnce(`flip-close:${dedupeKey}`,
          `🔄 <b>REVERSAL — ${pineTicker}</b>\n\n` +
          `New <b>${_newDir}</b> signal fired against your open <b>${_blockerDir}</b> position.\n` +
          `<b>The new trade was NOT placed</b> — one position at a time.\n\n` +
          `⚠️ <b>Close the ${_blockerDir} position now</b> — ticket <code>${_blocker.id}</code>.\n` +
          `The bot does not close it for you.` +
          (_staleCxl ? `\n\nStale resting order <code>${restingOrder.id}</code>: ${_staleCxl}.` : ''));
      } catch (_) {}
      // ── 2026-11-10, HIS CALL: BLOCK, do not place. ──────────────────
      // This branch used to fall through and place the reversal, on the
      // argument that opposing positions net out so exposure goes DOWN.
      // That holds only while BOTH are open. The moment one stops out the
      // other is naked and can stop out too, so the day can still carry
      // two full losses: M long stops -3.98%, price reverses, G short
      // stops -3.98%, total -7.96% against a 5% FTMO daily cap. And FTMO
      // counts FLOATING P&L, while getTodaysPnL() is realized-only, so
      // the bot's own daily guard reads 0 the whole way down.
      //
      // It also made LIVE disagree with the BACKTEST: the 410-trade /
      // 96.34% / +2714.60 blend was measured at one trade at a time, no
      // exceptions. Placing a reversal was a configuration never tested.
      //
      // ⚠ A RESTING LIMIT is NOT an open position and is handled in the
      // else-branch below: it is cancelled and the new trade IS placed,
      // because nothing is at risk until a fill. His words: "if it still
      // open then no".
      //
      // Flip this back on an account with no daily-loss rule.
      return bgSkip({
        dedupeKey, pineTicker, template: p.template,
        reason: 'opposite-direction-position-open',
        extras: {
          assetId, newDirection: _newDir, blockerDirection: _blockerDir,
          blockerKind: 'position', blockerId: _blocker.id,
          staleOrderCancel: _staleCxl,
        },
        notify: false,
      });
    } else {
      // Resting limit: cancel it. Nothing for you to do by hand.
      let _cxlOk = false, _cxlErr = null;
      try {
        const { cancelBrokerOrder } = require('./watcher');
        const _res = await cancelBrokerOrder(_blocker.id).catch((e) => ({ ok: false, error: e?.message }));
        _cxlOk = !!(_res && _res.ok);
        _cxlErr = _res && _res.error;
      } catch (e) { _cxlErr = e?.message; }
      await logActivity({
        type: 'reversal-signal', asset: assetId, template: p.template,
        direction: _newDir, reason: 'opposite-direction-order-cancelled',
        blockerId: _blocker.id, blockerDirection: _blockerDir,
        cancelOk: _cxlOk, cancelError: _cxlErr || null,
      });
      try {
        await sendOnce(`flip-cancel:${dedupeKey}`,
          `🔄 <b>REVERSAL — ${pineTicker}</b>\n\n` +
          `New <b>${_newDir}</b> signal fired against a resting <b>${_blockerDir}</b> limit.\n` +
          (_cxlOk
            ? `The stale limit was <b>cancelled</b> automatically. Nothing for you to do.`
            : `⚠️ <b>Could not cancel</b> the old limit (<code>${_blocker.id}</code>): ${_cxlErr || 'unknown error'}\nCancel it manually or you may end up hedged.`));
      } catch (_) {}
    }
    // fall through — the new trade is placed below
  } else if (existing) {
    return bgSkip({
      dedupeKey, pineTicker, template: p.template,
      reason: isSpecialist ? 'specialist-already-open' : 'same-template-already-open',
      extras: { assetId, positionTicket: existing.id }, notify: true,
    });
  }

  // 8. Resolve broker symbol
  const brokerSymbol = await resolveSymbol(assetId);
  if (!brokerSymbol) {
    await logActivity({ type: 'placement-failed', asset: assetId, template: p.template, direction: p.direction, reason: `cannot resolve broker symbol for ${assetId}` });
    try { await sendOnce(`diag-nosym:${dedupeKey}`, `\u26a0\ufe0f DIAG \u2014 ${assetId} \u00b7 ${p.template}: cannot resolve broker symbol`); } catch (_) {}
    return;
  }

  // 10. Asset meta
  const assetMeta = getAssetById(assetId);
  if (!assetMeta) {
    await logActivity({ type: 'placement-failed', asset: assetId, template: p.template, direction: p.direction, reason: `no asset registry for ${assetId}` });
    try { await sendOnce(`diag-noreg:${dedupeKey}`, `\u26a0\ufe0f DIAG \u2014 ${assetId} \u00b7 ${p.template}: no asset registry entry`); } catch (_) {}
    return;
  }

  // 11. RULES ENGINE
  const todaysPnL = await getTodaysPnL();
  const managedOpen = (positions || []).filter((pos) =>
    pos.comment && (
      pos.comment.startsWith('QB-V12-') ||
      pos.comment.startsWith('QB-V13-') ||
      pos.comment.startsWith('QB-V20-')
    )
  );
  const decision = await applyRulesToSignal({
    assetId, template: p.template, direction: p.direction,
    entry, sl, tp1, tp2, tp3,
    htfTier: p.htfTier || null, htfBiasAlign: p.htfBiasAlign,
    capital, openPositions: managedOpen, todaysPnL, assetMeta,
  });

  if (!decision.allow) {
    return bgSkip({
      dedupeKey, pineTicker, template: p.template,
      reason: decision.reason,
      extras: { assetId, direction: p.direction, pineSL: sl, pineTP1: tp1 },
      notify: true,
    });
  }

  // \u2550\u2550\u2550\u2550\u2550\u2550\u2550 MANUAL MODE \u2550\u2550\u2550\u2550\u2550\u2550\u2550
  if (decision.tradingMode === 'manual') {
    const watchId = `watch_${assetId}_${p.timestamp}_${Date.now()}`;
    await addWatchedSetup({
      id: watchId,
      asset: assetId,
      template: p.template,
      direction: p.direction,
      entry,
      sl: decision.finalSL,
      tp1: decision.finalTP1, tp2: decision.finalTP2, tp3: decision.finalTP3,
      finalLot: decision.finalLot,
      zoneUpper: parseFloat(p.zoneUpper) || null,
      zoneLower: parseFloat(p.zoneLower) || null,
      zoneType: p.zoneType || null,
      pineSL: sl, pineTP1: tp1, pineTP2: tp2, pineTP3: tp3,
      brokerSymbol,
      window: p.window || null,
      swept: p.swept || null,
      timeframe: p.timeframe,
      status: 'watching',
      createdAt: Date.now(),
      expiresAt: Date.now() + 90 * 60 * 1000,
      rulesApplied: decision.rulesApplied,
    });

    await markExecuted(dedupeKey, { watchId, mode: 'manual', placedAt: Date.now() });

    await logActivity({
      type: 'manual-watching',
      asset: assetId, template: p.template, direction: p.direction,
      entry, sl: decision.finalSL, tp1: decision.finalTP1,
      watchId,
    });

    try {
      const tmplLabel = TEMPLATE_LABELS[p.template] || p.template;
      const dirEmoji = p.direction === 'LONG' ? '\ud83d\udfe2' : '\ud83d\udd34';
      await sendOnce(`watching:${watchId}`,
        `\ud83d\udd14 <b>SETUP FORMING \u2014 ${pineTicker}</b>\n\n` +
        `Setup: ${tmplLabel}\n` +
        `${dirEmoji} ${p.direction}  \u2022  Lot to place: ${decision.finalLot}\n` +
        `Entry: <code>${entry}</code>\n` +
        `SL: <code>${decision.finalSL}</code>\n` +
        `TP1: <code>${decision.finalTP1}</code>\n\n` +
        `\u23f3 Watching for price to enter the zone. You'll get a "TIME TO ENTER" alert when it does.\n` +
        `<i>Manual mode: bot will not auto-place this trade.</i>`
      );
    } catch (_) {}
    return;
  }

  // \u2550\u2550\u2550\u2550\u2550\u2550\u2550 AUTO MODE \u2550\u2550\u2550\u2550\u2550\u2550\u2550
  // 11b. Reaction MTF and signal-quality gates are SKIPPED for specialist signals.
  // Specialists embed bias + quality checks directly in the Pine script — these
  // generic middleware gates would add false positives on top of stricter
  // instrument-specific logic that already ran at the source.

  // 11b. v14.3 — REACTION MTF confirmation (legacy templates only).
  if (!isSpecialist && REACTION_TEMPLATES.includes(p.template)) {
    const rxnMode = decision.activeMode === 'sleep' ? 'swing' : 'day';
    const TFS = tfSetForMode(rxnMode);
    const grab = async (tf, n) => {
      try {
        const r = await withTimeout(fetchCandles(assetId, tf, n), 2500, { candles: [] });
        return (r && r.candles) || [];
      } catch (_) { return []; }
    };
    const [b0, b1, t0, t1] = await Promise.all([
      grab(TFS.bias[0], 40), grab(TFS.bias[1], 40),
      grab(TFS.trigger[0], 60), grab(TFS.trigger[1], 60),
    ]);
    const verdict = evaluateReactionMTF(
      { template: p.template, direction: p.direction, entry, session: p.session, mode: rxnMode, htfBiasAlign: p.htfBiasAlign },
      { biasCandles: [b0, b1], triggerCandles: [t0, t1], combine: 'or' }
    );
    if (verdict.applies && !verdict.pass) {
      await logActivity({
        type: 'reaction-filtered', asset: assetId, template: p.template,
        direction: p.direction, reason: verdict.reason, mode: rxnMode, checks: verdict.checks,
      });
      return bgSkip({
        dedupeKey, pineTicker, template: p.template,
        reason: `reaction-filter:${verdict.reason}`,
        extras: { assetId, direction: p.direction, mode: rxnMode, checks: verdict.checks },
        notify: true,
      });
    }
  }

  // ── FTMO 2-Step guard: block if daily DD ≥ 4% or total DD ≥ 8.5% ─────────
  // Fails open on broker timeout — never silently drops a signal.
  if (isSpecialist) {
    try {
      const { checkFTMOLimits } = require('./ftmo-guard');
      const _ftmo = await checkFTMOLimits().catch(() => ({ canTrade: true }));
      if (!_ftmo.canTrade) {
        return bgSkip({
          dedupeKey, pineTicker, template: p.template,
          reason: _ftmo.reason || 'ftmo-limit',
          extras: { assetId, direction: p.direction,
                    dailyLossPct: _ftmo.dailyLossPct, totalDDPct: _ftmo.totalDDPct },
          notify: true,
        });
      }
    } catch (_ftmoErr) {}
  }

  // ── News filter: block ±1h around high-impact events (impact=3) ────────────
  if (isSpecialist) {
    try {
      const { checkNewsBlock } = require('./news-filter');
      const _news = await checkNewsBlock(p.template).catch(() => ({ canTrade: true }));
      if (!_news.canTrade) {
        try {
          const _dirEmoji = p.direction === 'LONG' ? '🟢' : '🔴';
          const _evTimeStr = _news.evTime
            ? new Date(_news.evTime).toUTCString().replace(/:\d\d GMT$/, ' UTC')
            : '—';
          await sendOnce(`news-block:${dedupeKey}`,
            `📰 <b>NEWS BLOCK — ${pineTicker}</b>\n\n` +
            `${_dirEmoji} ${p.direction}  ·  ${p.template}\n` +
            `Event: <b>${_escHtml(_news.event || 'high-impact event')}</b>\n` +
            `Currency: ${_news.currency || '—'}\n` +
            `Event time: <code>${_evTimeStr}</code>\n\n` +
            `<i>Trade blocked — within ±1h of HIGH impact news window.</i>`);
        } catch (_) {}
        return bgSkip({
          dedupeKey, pineTicker, template: p.template,
          reason: 'news-block',
          extras: { assetId, direction: p.direction,
                    event: _news.event, currency: _news.currency, evTime: _news.evTime },
          notify: false,
        });
      }
    } catch (_newsErr) {}
  }

  // ── V20 Specialist: FTMO 1% risk-based lot sizing ────────────────────────
  // Lot = (capital × 1%) ÷ (SL_distance_in_pips × dollar_per_pip_per_lot)
  // Replaces the momentum ±0.1/±0.5 Redis system.
  if (isSpecialist) {
    try {
      // Risk % comes from the control panel (settings-store), NOT a constant.
      // This used to be `const _RISK_PCT = 0.01` — which is why setting 2% in
      // the UI changed nothing. getTradeSettings() clamps to [0.1%, 5%] and
      // falls back to 1% if Redis is unavailable, so a store failure can only
      // ever make the position SMALLER, never larger.
      const _settings = await getTradeSettings();
      const _RISK_PCT = _settings.riskPct;
      const _LOT_CFG = {
        gold:   { minLot: 0.01, maxLot: 50.0, lotStep: 0.01 },
        nas100: { minLot: 0.01, maxLot: 50.0, lotStep: 0.01 },
        ger40:  { minLot: 0.01, maxLot: 50.0, lotStep: 0.01 },
        us500:  { minLot: 0.01, maxLot: 50.0, lotStep: 0.01 },
      };
      const _slDist = Math.abs(entry - sl);
      if (_slDist > 0 && assetMeta.pipSize > 0 && assetMeta.dollarPerPipPerLot > 0) {
        const _riskDollars = (capital || 0) * _RISK_PCT;
        // EUR-denominated instruments (GER40): pip value is in EUR, convert to USD
        let _fxMult = 1.0;
        if (assetMeta.quoteCurrency === 'EUR') {
          try {
            const _fxRes = await fetchPrice('eurusd');
            if (_fxRes.price > 0.5 && _fxRes.price < 3.0) _fxMult = _fxRes.price;
          } catch (_fxErr) {}
          if (_fxMult === 1.0) _fxMult = 1.12; // conservative fallback if fetch fails
        }
        const _dollarPerLot = (_slDist / assetMeta.pipSize) * assetMeta.dollarPerPipPerLot * _fxMult;
        const _cfg = _LOT_CFG[assetId] || { minLot: 0.01, maxLot: 50.0, lotStep: 0.01 };
        if (_riskDollars > 0 && _dollarPerLot > 0) {
          // ── FIXED LOT + RISK CEILING, 2026-12-17 ──────────────────────
          // HIS SPEC: "a fix 1 lot ... and i want to risk between 2K - 2.5k".
          // Those two are only simultaneously true at ONE stop distance, so
          // this cannot be a bare lot override — it is a lot with a ceiling.
          //   _raw      the risk-mode lot: spends riskPct exactly
          //   _ceiling  the largest lot maxRiskUsd can pay for at THIS stop
          //
          // ★★★ min() OF THE THREE, NEVER max(). If the Pine sends a stop too
          // wide to afford his lot, the LOT gives way — never the loss. On
          // gold a fixed 1.00 lot against the live ~52-pt stop would risk
          // ~$5,200, more than the 4% it replaces; the ceiling cuts it to
          // 0.48 for the same $2,500 he asked for. Nothing on this path can
          // raise risk above maxRiskUsd, so the mode stays safe even if the
          // Pine geometry moves underneath it.
          // The Math.floor to lotStep below rounds DOWN, so the realised
          // risk is always <= maxRiskUsd and never a cent over.
          const _raw = _riskDollars / _dollarPerLot;
          let _want = _raw;
          if (_settings.lotMode === 'fixed') {
            const _ceiling = _settings.maxRiskUsd / _dollarPerLot;
            _want = Math.min(_settings.fixedLot, _ceiling);
            decision.lotSizing = {
              mode: 'fixed',
              fixedLot: _settings.fixedLot,
              maxRiskUsd: _settings.maxRiskUsd,
              stopDistance: Math.round(_slDist * 100) / 100,
              dollarPerLot: Math.round(_dollarPerLot),
              ceilingLot: Math.floor(_ceiling * 100) / 100,
              riskModeLot: Math.floor(_raw * 100) / 100,
              cappedByRisk: _ceiling < _settings.fixedLot,
            };
          }
          decision.finalLot = Math.max(_cfg.minLot, Math.min(_cfg.maxLot,
            Math.floor(_want / _cfg.lotStep) * _cfg.lotStep));
        }
      }
    } catch (_) {}
  }
  let finalLot = decision.finalLot;
  // V20 specialists: use Pine's exact SL/TP — the rules engine auto-promotes TPs
  // to 1R/2R/3R (effectiveMinRR >= 1.0 branch) and may widen SL in elevated regime,
  // both of which override the specialist's structural levels. Bypass for specialists.
  const finalSL  = isSpecialist ? sl  : decision.finalSL;
  const finalTP1 = isSpecialist ? tp1 : (decision.finalTP1 != null ? decision.finalTP1 : tp1);
  // v14 all-or-nothing: broker TP parks at the LAST configured target so the full
  // position rides there. SL ratchets to TP1/TP2 in manage-trades (no partials).
  const _bTP2 = isSpecialist ? tp2 : (decision.finalTP2 != null ? decision.finalTP2 : tp2);
  const _bTP3 = isSpecialist ? tp3 : (decision.finalTP3 != null ? decision.finalTP3 : tp3);
  // EXIT MODE decides which rung the broker TP parks on. Default and any
  // unreadable-store case is the historical TP3 behaviour, so a Redis failure
  // can only ever leave the order where it already was.
  let _exitMode = 'ratchet';
  let _qbSet = null;
  try { _qbSet = await getTradeSettings(); _exitMode = _qbSet.exitMode; } catch (_) {}

  // ─── HIS STAIRCASE: the exit parks on rung stairFinal ─────────────────────
  // His spec closes at TP4 and the Pine only sends tp1/tp2/tp3, so the final
  // rung is DERIVED from the rung spacing: the three targets arrive equally
  // spaced from the ORB level, so one rung is (tp2 - tp1) and the level sits
  // one rung below tp1.
  //
  // ★ IF THE SPACING CANNOT BE RECOVERED, THIS FALLS BACK TO TP3 rather than
  // guessing. A wrong TP here is a real-money error that no later stage can
  // correct: the order would rest at a price the backtest never used.
  // ★★ SPECIALIST-ONLY, AND THE GRID MUST BE EVENLY SPACED. Only the
  // specialist path sends tp_n = ORB level ± range x 0.75 x n, which is his
  // geometry. The legacy templates send 1R/2R/3R from the ENTRY, where this
  // same arithmetic recovers the entry rather than the ORB level - and at
  // tp1Mult 0.75 they are not even equally spaced. Either check failing
  // leaves the TP exactly where it was before this mode existed.
  let _stairTP = null;
  if (_exitMode === 'staircase' && isSpecialist
      && _bTP2 != null && finalTP1 != null && _bTP3 != null
      && isFinite(_bTP2) && isFinite(finalTP1) && isFinite(_bTP3)) {
    const _step = Math.abs(_bTP2 - finalTP1);
    const _even = _step > 0
      && Math.abs(Math.abs(_bTP3 - _bTP2) - _step) < _step * 0.02;
    if (_even) {
      const _up = p.direction === 'LONG';
      const _lvl = _up ? finalTP1 - _step : finalTP1 + _step;
      const _n = (_qbSet && _qbSet.stairFinal) || 4;
      _stairTP = _up ? _lvl + _n * _step : _lvl - _n * _step;
    }
  }

  // ─── THE DOLLAR LADDER PLACES ITS OWN TARGET, NEVER PINE'S TP1 ───────────
  // ★★ THE BUG FOUND 1 DEC 2026. 'dladder' had no case in the switch below,
  // so the broker take-profit fell through to Pine's TP1 — +7.00 pts on that
  // day's LORB long (entry 3654.784, TP1 3661.784, 0.77 lot = $77/pt, so TP1
  // is $539 of floating profit). But rung 1 of the ladder needs dladStep of
  // FLOATING PROFIT: $1,000 / $77 = 13.0 pts. TP1 at 7.0 pts ALWAYS fires
  // first, so rung 1 could never arm and his configured $900 lock was
  // unreachable BY CONSTRUCTION. The trade banked $492.71 against a $900
  // floor. Every win in this mode was capped at ~$500 — the ladder was
  // installed, configured correctly, and dead.
  // ★ AND THE SELF-HEAL WAS DEADLOCKED BEHIND IT: manage-trades parks
  // _dladFinalPrice as the broker TP on every modify, but no modify happens
  // until a stop moves, and in this mode no stop moves until rung 1 — the
  // one thing TP1 was pre-empting.
  // The price uses the SAME expression as manage-trades (volume x
  // contractSize) so the two can never disagree about where a dollar is.
  // ⚠ THE "SUB-POINT" CLAIM THAT USED TO BE HERE WAS WRONG, 2026-12-17.
  // The gap between the signal entry and the fill is not rounding - on MARKET
  // routing it is the CHASE, measured live at ~7.9 pts (modelled 7.87 against
  // 7.89 paid). At 1.00 lot that is $790 of a $5,000 target, and it is short
  // in a fixed direction every time: a LONG fills ABOVE the signal entry, so
  // entry + 50pts is NEARER than the fill + 50pts, and the position closes
  // early. The anchor is therefore re-derived from the PROBED price for
  // market routing further down, which cuts the residual to real slippage
  // (~0.4 pts). What remains true: this order is only a GAP BACKSTOP - the
  // primary exit is manage-trades' own live-price close, and its first modify
  // overwrites this with the fill-exact price (verified: the chosen-stop
  // modify passes finalTPPrice, which is derived from position.openPrice).
  // That self-heal fires at rung 1, which price must reach FIRST because the
  // final sits far beyond it - so only a gap straight through both can hit
  // the un-healed target.
  // dladFinal 0 means NO target, which the measurements support (+26.48 R);
  // it must still never fall through to TP1.
  // A function of the LOT, because the lot is resized later for market entries
  // and $3,000 is a different distance at 0.77 lot than at 0.78. Recomputed
  // after that resize - see the rTP refresh below it.
  // `anchor` defaults to the signal entry, which is all a LIMIT routing can
  // know; market routing passes the probed price instead - see the re-anchor
  // below the lot resize.
  const _dladTPForLot = (lot, anchor) => {
    if (_exitMode !== 'dladder') return null;
    const _a = (anchor != null && isFinite(anchor)) ? anchor : entry;
    const _dUsdPerPt = (lot || 0) * ((assetMeta && assetMeta.contractSize) || 0);
    const _dFinal = (_qbSet && _qbSet.dladFinal) || 0;
    if (!(_dFinal > 0) || !(_dUsdPerPt > 0) || !isFinite(_a)) return null;
    return p.direction === 'LONG'
      ? _a + _dFinal / _dUsdPerPt
      : _a - _dFinal / _dUsdPerPt;
  };
  const _dladTP = _dladTPForLot(finalLot);

  // THE ONE-SHOT places NO take-profit at all, like 'ratchet': the runner is
  // uncapped and leaves only on the frozen stop or the clock. Parking a TP
  // here would cap the exact tail the engine exists to capture - its best win
  // is +7.79R against +2.14R for the staircase, and that difference IS the
  // absent target.
  const brokerTP = _exitMode === 'oneshot'
    ? null
    : _exitMode === 'dladder'
      ? _dladTP
      : _exitMode === 'tp1'
        ? (finalTP1 != null ? finalTP1 : (_bTP2 != null ? _bTP2 : _bTP3))
        : _stairTP != null
          ? _stairTP
          : (_bTP3 != null ? _bTP3 : (_bTP2 != null ? _bTP2 : finalTP1));
  // V20 specialists use QB-V20-{asset}-{signalType}; legacy stays QB-V13-{template}-{window}
  // gold-specialist-2 uses QB-V20-GS2-* prefix so its positions don't block gold-specialist
  // (15m) trades — each specialist has its own 1-per-asset slot.
  const comment = isSpecialist
    ? p.template === 'gold-specialist-2'
      ? `QB-V20-GS2-${assetId.slice(0, 4)}-${(p.zoneType || 'sig').slice(0, 8)}`.slice(0, 64)
      : `QB-V20-${assetId.slice(0, 5)}-${(p.zoneType || p.window || 'sig').slice(0, 10)}`.slice(0, 64)
    : `QB-V13-${p.template}-${(p.window || p.swept || '').slice(0, 12)}`.slice(0, 64);

  // v14: round to the broker's tick increment. Raw Pine prices can carry more
  // decimals than the symbol allows, which the broker rejects as INVALID_PRICE.
  const isLong = p.direction === 'LONG';
  const pipSz = assetMeta.pipSize || 0.0001;

  // v15.7: when actualStyle is present, use the matching entry price from the payload.
  //   immediate -> p.immediateEntry (at-market close Pine computed for this signal path)
  //   retest    -> p.retestEntry   (zone/ORB edge to wait for on a pending limit)
  //   missing   -> p.entry         (pre-v15.7 payload -- geometry probe handles it below)
  const _pStyle = p.actualStyle;
  const _pImmE  = parseFloat(p.immediateEntry);
  const _pRetE  = parseFloat(p.retestEntry);
  const routingEntry = _pStyle === 'immediate' && isFinite(_pImmE) ? _pImmE
                     : _pStyle === 'retest'    && isFinite(_pRetE) ? _pRetE
                     : entry;

  const rEntry = _roundTick(routingEntry, pipSz, 'nearest');
  let   rSL    = _roundTick(finalSL, pipSz, isLong ? 'down' : 'up');
  let rTP      = brokerTP != null ? _roundTick(brokerTP, pipSz, isLong ? 'down' : 'up') : null;

  // Minimum stop distance guard: MT5 brokers enforce a per-symbol stopsLevel that
  // defines how far SL must be from entry. Tight FVG entries (e.g. EURUSD am-ifvg
  // with a 5-pip gap) produce SLs within this freeze zone → INVALID_STOPS rejection.
  // Expand SL outward to the floor. Lot is unchanged (risk increases slightly, but
  // the alternative is the trade being dropped entirely with no notification).
  const _minStopDist = (assetMeta.minStopPips || 0) * pipSz;
  if (_minStopDist > 0 && Math.abs(rSL - rEntry) < _minStopDist) {
    const _prevSL = rSL;
    rSL = _roundTick(isLong ? rEntry - _minStopDist : rEntry + _minStopDist, pipSz, isLong ? 'down' : 'up');
    try { await logActivity({ type: 'sl-expanded-min-stop', asset: assetId, template: p.template, direction: p.direction, from: _prevSL, to: rSL, minStopPips: assetMeta.minStopPips }); } catch (_) {}
  }

  // v15.7: route MARKET vs LIMIT by actualStyle when present; fall back to geometry probe.
  //   immediate -> ORDER_TYPE_BUY/SELL  (fill now, no geometry check)
  //   retest    -> ORDER_TYPE_BUY/SELL_LIMIT at rEntry (= retestEntry, no geometry check)
  //   missing   -> existing _canLimit geometry probe (all pre-v15.7 behavior unchanged)
  // ---- GOLD MARKET ENTRY (2026-10-21) --------------------------------
  // His call, and the live evidence is unambiguous: on 20 Oct the Sydney C2
  // SELL LIMIT rested at 4123.90, price bounced to 4123.15 -- SHORT BY 0.75
  // POINTS -- and then ran far enough to hit TP1 and TP2 and miss TP3 by 0.44.
  // The break was 0.487 of the range, so the signal bar closed 1.54 pts BELOW
  // its own limit; the stronger the break, the further below the limit it
  // closes, and the better the trade turns out to be. C2 has already checked
  // every criterion, so waiting for a retest is asking for a third one.
  //
  // This routes gold-specialist through the PROBE branch rather than straight
  // to market, deliberately: the probe is what supplies a live price, and the
  // run-past guard below it is the only thing stopping an unbounded chase.
  //
  // ★ SUPERSEDED 2026-11-16. The 0.75-point miss above is real, but it is one
  // trade. Measured over the 4.4yr blend with the SAME staircase exit in both
  // arms, and the market chase calibrated to the three real `entry-routing`
  // events in this account's own activity log (7.47 / 13.75 / 4.41 pts,
  // mean 8.4):
  //
  //     limit  at the signal entry   685 tr  89.05% WR  +$126/trade
  //     market at the live chase     731 tr  72.09% WR  -$136/trade
  //
  // The reason is geometric, not statistical. Every staircase rung is anchored
  // on the ORB LEVEL and the stop is level - c2SLBuf, so each point of chase
  // is subtracted from the ladder AND added to the risk. On 2026-11-16: entry
  // 7.89 pts past the signal price turned a 20.28-pt / 50-pt ladder into a
  // 10.70-pt / 59.58-pt one, 0.41R of room down to 0.18R, and the win came in
  // at $207 where the signal price would have paid $853. Breakeven is a
  // 1.7-pt chase. See bt/f99_calibrate.py, [[entry-chase-kills-staircase]].
  //
  // Now a SETTING, so it is his call from the panel rather than mine in a
  // constant, and so the two arms stay A/B-able live.
  //
  // ★ THE FALLBACK IS 'market', NOT 'limit', and that is deliberate. He chose
  // market explicitly on 2026-11-17 ("No entry mode stays market"). If the
  // settings read fails - a Redis hiccup, a cold start - the routing must
  // degrade to the arm he CHOSE, not to the one I prefer. A failed read is
  // not a change of mind. Also: the -$136/trade figure in the note above was
  // a calibration error, corrected to +$96 (see settings-store DEFAULTS); the
  // real gap is $30/trade, which never justified overriding an explicit call.
  const _entryMode = (_qbSet && _qbSet.entryMode) || 'market';
  const _forceMkt = _entryMode === 'market' && p.template === 'gold-specialist';
  // When the order is going to REST, the run-past guard below must not fire:
  // a limit is precisely the right response to price having run past, and
  // skipping the signal throws away the pullback the limit exists to catch.
  const _restingOK = _entryMode === 'limit' && p.template === 'gold-specialist';

  let entryType = 'retest';
  let useMarket = false;
  let _dbgProbed = null, _dbgProbeOk = false, _dbgCanLimit = null, _dbgDriftPips = null;
  let _dbgProbeSrc = null;

  if (!_forceMkt && _pStyle === 'immediate') {
    // Pine explicitly flagged this as an immediate fill -- send MARKET unconditionally.
    useMarket = true;
    entryType = 'immediate';
  } else if (!_forceMkt && _pStyle === 'retest') {
    // Pine explicitly flagged this as a retest -- place LIMIT at rEntry.
    useMarket = false;
    entryType = 'retest';
  } else {
    // No actualStyle: pre-v15.7 payload. Run geometry probe.
    //
    // RESTRUCTURED 2026-09-21. Probe FIRST, guard SECOND. The previous shape
    // nested the entire guard inside the success branch of ONE fetch, which left
    // two holes that both ended the same way -- a blind limit, which is the very
    // bug the guard exists to prevent:
    //   1. the retry recovered a price and then never used it. It set the debug
    //      flag and fell straight out of the block to place an unchecked limit.
    //   2. a THROWN fetch (require failure, network error) hit the outer catch,
    //      whose comment cheerfully read "fall through to limit".
    // Now there is one price variable, one skip path, and no probe outcome that
    // can bypass the guard.
    //
    // SCOPE NOTE: this branch runs only when the payload carries no actualStyle.
    // The gold indicator sends none (verified 2026-09-21), so gold routes through
    // here. But `actualStyle: 'retest'` above ALSO ends in a resting limit and is
    // NOT guarded -- the day gold starts sending it, this protection silently
    // stops running. Left alone deliberately: widening it would change routing
    // for sp500 / nas100 / gbpusd / ger40, none of which has been backtested
    // against a drift guard.
    // ★★ THE PROBE BUDGET, FIXED 2026-11-12 after a live skip.
    //
    // 2026-11-12 08:30:11 UTC, gold-specialist SHORT: both probes missed and
    // the signal was dropped. The cause was a timeout mismatch, not a broker
    // outage - the NEXT signal at 09:00 placed and filled normally.
    //
    //   the probe gave the broker   2500 ms
    //   broker.js is configured at  BROKER_TIMEOUT_MS   = 14000
    //                               BROKER_MAX_ATTEMPTS = 2   (up to 28 s)
    //
    // So a call designed to be patient was abandoned after 2.5 s. This is the
    // SAME BUG as 9cce80b "fix(dashboard): broker calls were given 2s against
    // a 14s broker" - found and fixed on the dashboard path, never fixed here
    // on the ORDER path, which is the one that costs a trade.
    //
    // WHY IT FIRED AT 08:30:11 AND NOT AT RANDOM. The 5m candle cache has a
    // 300 s TTL and 08:30 is a 5m boundary, so the entry had just rolled over.
    // The London ORB trade window opens at exactly 08:30, and nothing else
    // keeps 5m warm (manage-trades only touches 1m and 1h). So the cheap path
    // is COLDEST precisely when Signal G fires, and the expensive path was
    // then cut off at 2.5 s. The code comment below already recorded 4 of 17
    // gold routings reaching this skip - about a quarter - and this is why.
    //
    // BUDGET: webhook.js has maxDuration 30 in vercel.json, and the rest of
    // the placement path measures ~2 s end to end (entry-routing 09:00:10.232
    // -> trade-placed 09:00:12.138). The probe was using 4.9 s of 30. Now 10 s,
    // which still leaves ~18 s of headroom.
    //
    // Deliberately NOT changed: which price is used when the probe succeeds.
    // Reordering to ask the broker first would be more accurate - it is the
    // ask/bid from the very account receiving the order - but it would move
    // the price every signal's drift guard is judged against, and that has
    // not been backtested. A timeout fix must not quietly re-route pricing.
    const _PROBE_CANDLE_MS = 1500;   // was 1200
    const _PROBE_ATTEMPTS  = 2;
    const _PROBE_QUOTE_MS  = 7000;   // was 2500, against a 14000 ms broker

    let _cur = null, _bar = null;
    try {
      const { fetchCandles: _fcSrc } = require('./candle-source');
      for (let _att = 0; _att < _PROBE_ATTEMPTS && _cur == null; _att++) {
        const _cr   = await withTimeout(_fcSrc(assetId, '5m', 3), _PROBE_CANDLE_MS, null);
        const _last = _cr && _cr.candles && _cr.candles.length ? _cr.candles[_cr.candles.length - 1] : null;
        if (_last && isFinite(_last.close)) { _cur = _last.close; _bar = _last; _dbgProbeSrc = 'candles'; }
      }
    } catch (_) { /* fall through to the broker quote below */ }

    // FALLBACK: the BROKER'S OWN LIVE QUOTE.
    //
    // The probe above asks candle-source for 5m history, which on MetaAPI is a
    // paginated REST call behind a concurrency semaphore, given 1200ms twice.
    // When it misses, the signal was being dropped outright - the code comment
    // below records 4 of 17 gold routings reaching that path, and 1 Oct 2026 is
    // the latest. A quarter of signals thrown away for want of one number.
    //
    // fetchPrice is a SINGLE lightweight call to the broker's current-price
    // endpoint, already imported at the top of this file and never used here.
    // It is also the most authoritative price available: it comes from the same
    // account that is about to receive the order, so it is exactly the price the
    // limit will be judged against.
    //
    // Correct side of the spread, not the mid: a LONG buy-limit must rest below
    // the ASK, a SHORT sell-limit above the BID. Mid flatters both by half a
    // spread. Falls back to mid only if one side is missing.
    //
    // THIS CAN ONLY TURN A SKIP INTO A PLACEMENT. It never runs when the candle
    // probe succeeded, so no signal that is placed today changes behaviour.
    if (_cur == null) {
      try {
        const _q = await withTimeout(fetchPrice(assetId), _PROBE_QUOTE_MS, null);
        if (_q && !_q.error) {
          const _side = isLong ? _q.ask : _q.bid;
          const _px   = isFinite(_side) ? _side : (isFinite(_q.price) ? _q.price : null);
          if (_px != null && isFinite(_px) && _px > 0) { _cur = _px; _dbgProbeSrc = 'broker-quote'; }
        }
      } catch (_) { /* _cur stays null -> skipped below, never a blind limit */ }
    }

    // ★★ THIRD FALLBACK, 2026-11-24: THE SIGNAL BAR'S OWN CLOSE.
    //
    // A gold SHORT was skipped this morning with "No live price available"
    // and he had to take it by hand. Both probes above had missed - and the
    // reason they miss together is that THEY ARE BOTH METAAPI:
    // candle-source.js pickProvider returns 'metaapi' for gold (there is no
    // other provider branch left in that file), and fetchPrice is the same
    // account's /current-price endpoint. So the "two independent probes" are
    // one dependency, and one cold or throttled MetaAPI costs the trade.
    //
    // ★ THE POINT: A FORCED-MARKET GOLD ENTRY DOES NOT NEED A LIVE PRICE.
    // _cur is read in exactly three places below - _canLimit, _drift, and the
    // log - and when _forceMkt is true the routing is MARKET whatever
    // _canLimit says (see `if (_forceMkt)` after the run-past guard). So the
    // only decision a live price informs here is the run-past guard. Dropping
    // the signal for want of it, under a message about "not placing a blind
    // limit", throws away an order that was never going to be a limit.
    //
    // barClose is the right number for that guard and it CANNOT time out: it
    // arrives inside the alert body (qb-gold-specialist.pine builds it into
    // `ctx`), and it is the same price g15 models the market fill at
    // (mktpx = the signal bar's close + slip). So the guard still does its
    // real work - it still sees a bar that closed far past the level, which
    // is what the chase actually is.
    //
    // SCOPED TO _forceMkt ON PURPOSE. What this price cannot see is movement
    // between the bar close and this request, which a live probe would have
    // caught. For a MARKET order that is bounded risk and strictly better
    // than not trading. For a LIMIT routing it is not: a stale reference can
    // put the resting order on the wrong side of the market and MT5 rejects
    // it with INVALID_PRICE, so that path still skips.
    //
    // Probe budgets deliberately UNCHANGED. With this fallback in place a
    // slow probe no longer costs a trade, so widening the timeouts would only
    // delay a market fill into more chase. The reason the budgets exist is in
    // the note above; the reason they are no longer critical is this block.
    if (_cur == null && _forceMkt) {
      const _pbc = parseFloat(p.barClose);
      if (isFinite(_pbc) && _pbc > 0) {
        _cur = _pbc;
        _dbgProbeSrc = 'payload-barclose';
        try {
          await logActivity({
            type: 'price-probe-fallback', asset: assetId, template: p.template,
            direction: p.direction, reason: 'both-metaapi-probes-missed',
            usedPrice: _pbc, source: 'payload.barClose', signalEntry: rEntry,
            note: 'market routing: price is used for the run-past guard only',
          });
        } catch (_) {}
      }
    }

    // NO PRICE = NO ORDER. An order that cannot fill still consumes the
    // one-position-per-asset slot, so guessing wrong costs the NEXT signal too.
    // 4 of 17 gold routings reached this path; 18 Sep 17:15 is the worked example.
    // Reaching it now means either a LIMIT routing (where a stale price is not
    // good enough) or an alert with no usable barClose.
    if (_cur == null) {
      await logActivity({
        type: 'placement-skipped', asset: assetId, template: p.template,
        direction: p.direction, reason: 'price-probe-failed',
        signalEntry: rEntry, marketPrice: null, probeSrc: null,
        entryMode: _entryMode, forceMarket: _forceMkt,
        payloadBarClose: p.barClose == null ? null : String(p.barClose),
        // the budgets that were actually in force, so the next occurrence is
        // diagnosable from the log alone instead of from source archaeology
        probeBudgetMs: {
          candle: _PROBE_CANDLE_MS, attempts: _PROBE_ATTEMPTS,
          quote: _PROBE_QUOTE_MS,
          brokerTimeout: parseInt(process.env.BROKER_TIMEOUT_MS, 10) || 14000,
        },
      });
      try {
        // Name the routing. "not placing a blind limit" was being sent for
        // signals that were going to be MARKET orders, which is why this skip
        // read as a bug rather than as a decision.
        await sendOnce(`webhook-noprobe:${dedupeKey}`,
          `\u26a0\ufe0f <b>Signal SKIPPED \u2014 ${pineTicker}</b>\n\n` +
          `Template: ${p.template}\nDirection: ${p.direction}\n` +
          (_forceMkt
            ? `No live price AND no barClose in the alert \u2014 nothing to `
              + `judge the run-past guard against.`
            : `No live price available \u2014 not placing a blind limit `
              + `(entry mode: ${_entryMode}).`));
      } catch (_) {}
      return;
    }

    _dbgProbeOk = true; _dbgProbed = _cur;

    // Guard the subtraction: a candle missing high/low would make _tol NaN, and
    // every comparison against NaN is false, which silently forces MARKET on a
    // trade that should have rested as a limit.
    const _barRng = (_bar && isFinite(_bar.high) && isFinite(_bar.low)) ? (_bar.high - _bar.low) : 0;
    const _tol    = Math.max(_barRng * 0.5, pipSz * 5);
    // A LIMIT is only valid when the entry sits AWAY from price on the correct
    // side: a LONG buy-limit must be BELOW market, a SHORT sell-limit ABOVE it.
    // Anything else -- entry at/through the market, or so close the broker won't
    // accept it -- must go in as MARKET, or MT5 rejects it with INVALID_PRICE.
    const _canLimit = isLong ? (rEntry < _cur - _tol) : (rEntry > _cur + _tol);
    _dbgCanLimit = _canLimit;

    // -- RUN-PAST GUARD --------------------------------------------------
    // This check used to live INSIDE `if (!_canLimit)`, so it could only fire
    // when the limit was invalid. The runaway case -- price gone far past while
    // the limit still rests perfectly legally -- never reached it. Live evidence:
    // 10 Sep drift -25.0 and 28 Aug +17.7 both sailed through as limits and sat
    // unfilled, while 16 Sep drift +0.33 was forced to market. Exactly backwards.
    //
    // The budget was also wrong: 25% of a 150-pt stop is 38 points, but SL and TP
    // are anchored to the ORB LEVEL, so a filled trade only ever has
    // (orbTPMult - retestDepth) x range of room -- about 7 points. Drift past TP1
    // means the target is ALREADY BEHIND price and the trade cannot win at
    // market, at any size. So the honest budget is the profit room itself.
    const _drift = isLong ? (_cur - rEntry) : (rEntry - _cur);
    _dbgDriftPips = +(_drift / pipSz).toFixed(1);
    // EXIT-MODE AWARE BUDGET. This read finalTP1 unconditionally, and finalTP1
    // always arrives on a Pine alert, so the TP1 branch ALWAYS won and every exit
    // mode was policed against TP1's ~8 points of room:
    //   tp1       correct. The position closes at TP1, so once price is past it
    //             there is genuinely no trade left at any size.
    //   final-tp  3x too tight. That position rides to TP3, ~24 points of room.
    //   ratchet   wrong in kind. There is NO fixed target. SL and the rungs are
    //             both anchored to the ORB LEVEL, so a late entry widens the stop
    //             (smaller lot, IDENTICAL dollar risk) and leaves reach untouched.
    //             The trade stays viable; only R degrades - which is exactly what
    //             the 25%-of-stop fallback below already prices. That fallback was
    //             unreachable dead code until now.
    //
    // Live evidence, 2026-09-30: a gold SHORT skipped at drift 133.4 pips against
    // an 81-pip TP1 budget. Under the stop-based budget (202 pips) it is taken,
    // and in ratchet mode it was a perfectly good trade.
    // Staircase IS capped — at rung stairFinal — so it gets a real room
    // budget rather than the uncapped fall-through. Using null here would
    // measure the chase against 25% of the stop instead of against the
    // distance to the actual exit, and would take trades that have already
    // run past the target this engine closes at.
    //   dladder   ★★★ DELIBERATELY UNCAPPED. MEASURED 2026-12-09 — DO NOT
    //             ADD A CHASE BUDGET HERE. I shipped one (dladDriftFrac 0.25,
    //             bounding the chase at a fraction of the distance to rung 1)
    //             on the reasoning that a late fill moves zero up, widens the
    //             stop and shrinks the lot, so it pushes every dollar rung
    //             further away. All three of those are true. The conclusion
    //             was still WRONG, and he caught it: "like that the bot will
    //             constantly skip???"
    //             1,340 live-geometry signals, 15m, 2024-08 -> 2026-10, four
    //             sessions, measuring whether floating profit ever reaches
    //             dladStep before the stop:
    //
    //               frac   skip%   P($1k | skipped)   P($1k | kept)
    //               0.05   78.0%        77.1%             69.5%
    //               0.15   47.1%        76.4%             74.6%
    //               0.25   27.3%        78.1%             74.4%   <- shipped
    //               0.60    6.0%        79.0%             75.2%
    //               none    0.0%          --              75.4%
    //
    //             ★ THE SKIPPED TRADES REACH THE RUNG MORE OFTEN THAN THE
    //             KEPT ONES, at every fraction. A big chase means a strong
    //             break, and a strong break's wider stop buys the room that
    //             gets it to $1,000. Filtering on drift gives FEWER trades at
    //             a LOWER pay rate — strictly worse on both axes, and it cost
    //             213 rung-reaching trades per 1,000 signals at 0.25.
    //             ★ It is also era-dependent exactly as [[break_margin_theorem]]
    //             warns an absolute threshold must be: 9.1% skipped in 2024-H2
    //             against 41.9% in 2026-H1, because the budget is a fixed
    //             dollar step in points while drift scales with the ORB range
    //             (median 4.35 -> 12.82 pts over the same window).
    //             The 9 Dec trade that started this was closed by hand after
    //             8m35s of a 34h cap, and gold never returned to the rung
    //             price — so the chase was never what cost that lock either.
    const _exitTgt = _exitMode === 'tp1'      ? finalTP1
                   : _exitMode === 'staircase' ? _stairTP
                   : _exitMode === 'final-tp' ? (_bTP3 != null ? _bTP3 : (_bTP2 != null ? _bTP2 : finalTP1))
                   : null;   // ratchet AND dladder: uncapped, stop-based budget
    const _room = (_exitTgt != null && isFinite(_exitTgt))
      ? Math.abs(_exitTgt - rEntry) : null;
    const _budget = _room != null
      ? Math.max(_room, pipSz * 5)
      : Math.max(Math.abs(rEntry - rSL) * 0.25, pipSz * 10);

    if (_drift >= _budget && !(_restingOK && _canLimit)) {
      await logActivity({
        type: 'placement-skipped', asset: assetId, template: p.template,
        direction: p.direction, reason: 'ran-past-target',
        signalEntry: rEntry, marketPrice: _cur, exitMode: _exitMode,
        driftPips: _dbgDriftPips, roomPips: _room != null ? +(_room / pipSz).toFixed(1) : null,
        budgetPips: +(_budget / pipSz).toFixed(1), canLimit: _canLimit,
      });
      // Name the constraint that actually fired. Saying "TP1" in ratchet mode
      // would describe a target the position does not have.
      const _skipWhy = _room != null
        ? (_exitMode === 'tp1' ? 'TP1'
           : _exitMode === 'staircase' ? ('rung ' + ((_qbSet && _qbSet.stairFinal) || 4))
           : 'TP3') + ' is already behind'
        : 'that is past 25% of the stop';
      try {
        await sendOnce(`webhook-ranpast:${dedupeKey}`,
          `\u26a0\ufe0f <b>Signal SKIPPED \u2014 ${pineTicker}</b>\n\n` +
          `Template: ${p.template}\nDirection: ${p.direction}\n` +
          `Price ran ${_dbgDriftPips} pips past entry \u2014 ${_skipWhy}. Not chasing.`);
      } catch (_) {}
      return;
    }

    if (_forceMkt) {
      // The confirmation IS the entry. Drift is already inside the run-past
      // budget here -- anything wider returned above -- so this fills now.
      useMarket = true;
      entryType = 'immediate';
    }

    if (!_canLimit) {
      // Entry sits at or through the market and drift is already inside budget,
      // so this is a genuine fills-now case: send it as MARKET.
      //
      // The nested slippage check that used to sit here is REMOVED, not moved.
      // Its budget was max(25% of stop, 10 pips) ~ 38 pts, five times wider than
      // the run-past budget above (~7 pts), so the earlier `return` always fired
      // first and it could never be reached. Dead code that looked like a second
      // line of defence is worse than no code.
      useMarket = true;
      entryType = 'immediate';
    }
  }

  // SB_IMMEDIATE_ONLY: silver-bullet retest (limit) entries are converted to
  // immediate market fills. A pending limit at the FVG edge is never placed —
  // price fills NOW at market. This avoids missed entries when price is already
  // past the FVG by the time the limit would trigger.
  if (SB_IMMEDIATE_ONLY && (p.template === 'silver-bullet' || p.template === 'gold-sb') && !useMarket) {
    useMarket  = true;
    entryType  = 'immediate';
    try { await logActivity({ type: 'sb-retest-to-immediate', asset: assetId, template: p.template, direction: p.direction, note: 'retest converted to market fill' }); } catch (_) {}
  }

  // REACTION_RETEST_BLOCK: reaction templates execute on the bar they fire — a limit
  // order to "wait for a retest" has 72% loss rate in recognition memory (short-hold
  // bucket). Explicit actualStyle='retest' is already patched to 'immediate' in the
  // sync handler; this catches the pre-v15.7 geometry-probe fallthrough path.
  if (REACTION_RETEST_BLOCK && REACTION_TEMPLATES.includes(p.template) && !useMarket) {
    try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction, reason: 'reaction-retest-suppressed', entryType }); } catch (_) {}
    return bgSkip({
      dedupeKey, pineTicker, template: p.template,
      reason: 'reaction-retest-suppressed',
      extras: { assetId, direction: p.direction },
      notify: false,
    });
  }

  // v16.0 signal-quality gate (legacy templates only).
  // Specialists skip this — their Pine scripts already apply stricter quality gates.
  // sqQualityTier is still written for both paths (null for specialists).
  let sqQualityTier = null;
  {
    const sq = isSpecialist
      ? { pass: true, qualityTier: null }
      : await evaluateSignalQuality(p, assetId, dedupeKey).catch(() => ({ pass: true }));
    if (!sq.pass) {
      try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction, reason: `signal-quality-blocked`, blockedBy: sq.blockedBy, qualityTier: sq.qualityTier }); } catch (_) {}
      // ── Telegram: rich blocked-signal notification ───────────────────────────
      try {
        const _dirEmoji = p.direction === 'LONG' ? '🟢' : '🔴';
        const _tierCol  = sq.qualityTier === 'D' ? '🔴' : '🟠';
        const _wickLine = sq.wick
          ? (sq.wick.pass ? `✅ Wick gate — ${Math.round((sq.wick.wickRatio ?? 0) * 100)}% (ok)`
                          : `❌ Wick gate — ${Math.round((sq.wick.wickRatio ?? 0) * 100)}% wick ratio (&gt;50% → blocked)`)
          : null;
        const _sessLine = sq.session
          ? (sq.session.pass ? `✅ Session gate — aligned with prior session`
                             : `❌ Session gate — opposes London/prior session close`)
          : null;
        const _cvdLine  = sq.cvd
          ? (sq.cvd.pass ? `✅ CVD gate — ok`
                         : `❌ CVD gate — low-trust + ${sq.cvd.cvdDivergence || 'divergence'} divergence`)
          : null;
        const _gateLines = [_wickLine, _sessLine, _cvdLine].filter(Boolean).join('\n');
        const _tgResult = await sendOnce(`sq-blocked:${dedupeKey}`,
          `🚫 <b>Signal BLOCKED — ${pineTicker}</b>\n\n` +
          `${_dirEmoji} ${p.template} · ${p.direction}\n` +
          `Tier: ${_tierCol} <b>${sq.qualityTier}</b> (${sq.qualityTier === 'D' ? '2+ gates triggered' : '1 gate triggered'})\n\n` +
          `${_gateLines}\n\n` +
          `<i>Trade will not be placed.</i>`);
        if (_tgResult && !_tgResult.sent) {
          logActivity({ type: 'tg-blocked-notify-fail', reason: _tgResult.reason, dedupeKey }).catch(() => {});
        }
      } catch (_sqNotifyErr) {
        logActivity({ type: 'tg-blocked-notify-error', error: _sqNotifyErr?.message }).catch(() => {});
      }
      // ─────────────────────────────────────────────────────────────────────────
      return bgSkip({
        dedupeKey, pineTicker, template: p.template,
        reason: `signal-quality-blocked:${sq.blockedBy}`,
        extras: { assetId, direction: p.direction, qualityTier: sq.qualityTier, blockedBy: sq.blockedBy },
        notify: false,
      });
    }
    // ── v16.1 NY Open Specialist journal (fire-and-forget) ───────────────────
    try {
      const { isNYSpecialistSignal, recordNYSignal } = require('./ny-session-journal');
      if (isNYSpecialistSignal(assetId, p.template, p.timestamp || Date.now())) {
        recordNYSignal(p, assetId, sq).then(nyCtx => {
          if (nyCtx) logActivity({ type: 'ny-specialist-signal', asset: assetId, template: p.template, direction: p.direction, nyContext: nyCtx }).catch(() => {});
        }).catch(() => {});
      }
    } catch (_nyJErr) {}
    sqQualityTier = sq.qualityTier || null;
    // ─────────────────────────────────────────────────────────────────────────
  }

  // v14.1: one-line record of HOW this signal was routed and WHY, so a suspected
  // immediate/retest mis-route can be diagnosed straight from the activity log.
  try {
    await logActivity({
      type: 'entry-routing', asset: assetId, template: p.template, direction: p.direction,
      pineActualStyle: _pStyle || null, signalEntry: rEntry, routingEntry,
      marketPrice: _dbgProbed, probeOk: _dbgProbeOk, probeSrc: _dbgProbeSrc,
      canLimit: _dbgCanLimit, driftPips: _dbgDriftPips,
      decided: useMarket ? 'immediate(market)' : 'retest(limit)',
    });
  } catch (_) {}

  // ---- RESIZE A MARKET FILL ------------------------------------------
  // finalLot was computed from |alert entry - SL|, but a market fill lands at
  // the CURRENT price, which is further from the stop. Shipping the same lot
  // over a longer stop silently over-risks: at the widest drift the guard
  // allows that is 1.30x the intended amount, and at riskPct 4% that is 5.00%
  // -- the FTMO daily cap, from one trade. Scale by the distance ratio so the
  // dollars at risk stay exactly what was intended.
  if (useMarket && _dbgProbed != null && isFinite(_dbgProbed) && finalLot > 0) {
    const _dSig = Math.abs(entry - finalSL);
    const _dMkt = Math.abs(_dbgProbed - finalSL);
    if (_dSig > 0 && _dMkt > _dSig) {
      const _step = 0.01;
      const _scaled = Math.max(_step, Math.floor((finalLot * _dSig / _dMkt) / _step) * _step);
      if (_scaled < finalLot) {
        try {
          await logActivity({
            type: 'lot-resized-market', asset: assetId, template: p.template,
            from: finalLot, to: +_scaled.toFixed(2),
            sigStopPts: +_dSig.toFixed(2), mktStopPts: +_dMkt.toFixed(2),
            signalEntry: entry, marketPrice: _dbgProbed,
          });
        } catch (_) {}
        finalLot = +_scaled.toFixed(2);
      }
    }
    // ★ RE-ANCHOR THE LADDER TARGET ON THE PRICE WE WILL ACTUALLY FILL AT.
    // Two separate reasons this has to run, and it runs OUTSIDE the resize
    // branch above because only one of them involves the lot changing:
    //   1. the target is a DOLLAR amount, so its distance moves with the lot
    //      ($3,000 is 38.46 pts at 0.78 lot and 38.96 at 0.77), and
    //   2. its ANCHOR is the fill, not the signal entry - the market chase is
    //      ~7.9 pts, which at 1.00 lot is $790 of a $5,000 target, short in
    //      the same direction every time.
    // Reason 2 applies to EVERY market-routed ladder order, including the
    // ones where the lot did not change at all, which is why the old
    // placement inside `if (_scaled < finalLot)` could not fix it - and why
    // it re-derived from `entry` and would not have fixed it there either.
    // Every other exit mode's target is a price, so nothing else moves here.
    const _dladRe = _dladTPForLot(finalLot, _dbgProbed);
    if (_dladRe != null) {
      rTP = _roundTick(_dladRe, pipSz, isLong ? 'down' : 'up');
    }
  }

  let placement = useMarket
    ? await placeMarketOrder(brokerSymbol, p.direction, finalLot, rSL, rTP, comment)
    : await placeLimitOrder(brokerSymbol, p.direction, finalLot, rEntry, rSL, rTP, comment);

  // Catch-all for the last INVALID_PRICE causes. A limit can still be rejected
  // when the price probe failed (blind, possibly wrong-side limit) or when a
  // correct-side limit lands inside the broker's minimum stop distance. Rather
  // than drop the trade, retry once as MARKET — a market fill is always
  // price-valid and, for these near-market cases, lands at the intended entry.
  // SL/TP/lot are unchanged, so risk is preserved.
  if (!placement.ok && !useMarket && /INVALID_PRICE/i.test(placement.error || '')) {
    await logActivity({
      type: 'limit-invalid-retry-market', asset: assetId, template: p.template,
      direction: p.direction, attemptedEntry: rEntry, error: (placement.error || '').slice(0, 120),
    });
    const _mkt = await placeMarketOrder(brokerSymbol, p.direction, finalLot, rSL, rTP, comment);
    placement = _mkt;
    if (_mkt.ok) { useMarket = true; entryType = 'immediate'; }
  }

  if (!placement.ok) {
    await logActivity({ type: 'placement-failed', asset: assetId, template: p.template, direction: p.direction, reason: placement.error });
    try {
      await sendOnce(`webhook-fail:${dedupeKey}`,
        `\u26a0\ufe0f <b>Order REJECTED by broker \u2014 ${pineTicker}</b>\n\n` +
        `Template: ${p.template}\nDirection: ${p.direction}\nLot: ${finalLot}\n` +
        `Error: <code>${(placement.error || 'unknown').slice(0, 200)}</code>`);
    } catch (_) {}
    // Downgrade pending marker to a short-lived failure record. Blocks an immediate
    // TV retry of the same bad signal for 60 s; allows a genuine later signal after.
    await markExecuted(dedupeKey, { status: 'failed', failedAt: Date.now() }, 60);
    return;
  }

  await markExecuted(dedupeKey, { brokerOrderId: placement.orderId, template: p.template, placedAt: Date.now() });


  // v2.3: real R-multiples from actual prices — the SL/minRR recompute can put
  // TP1 at 2R (etc.), so the old hardcoded 1/2/3 labels misreported the trade
  // AND corrupted recognition-memory R-data. Compute the truth from prices.
  const _slDist = Math.abs(entry - finalSL);
  const rOf = (tp) => (tp == null || _slDist <= 0) ? null : Math.round(Math.abs(tp - entry) / _slDist * 10) / 10;

  try {
    const { addPendingSetup } = require('./watcher');
    const finalTP2 = isSpecialist ? tp2 : (decision.finalTP2 != null ? decision.finalTP2 : tp2);
    const finalTP3 = isSpecialist ? tp3 : (decision.finalTP3 != null ? decision.finalTP3 : tp3);
    const slDistance = Math.abs(entry - finalSL);
    const _kzAtSignal  = checkKillZone(new Date(p.timestamp || Date.now()));
    const _sigUtcMin   = (() => { const d = new Date(p.timestamp || Date.now()); return d.getUTCHours() * 60 + d.getUTCMinutes(); })();
    const _minsIntoWindow  = _kzAtSignal.inKillZone ? _sigUtcMin - _kzAtSignal.startUtcMin : null;
    const _sessionClosesAt = _kzAtSignal.inKillZone ? Date.now() + (_kzAtSignal.minutesUntilClose * 60 * 1000) : null;
    const pendingRecord = {
      id: `setup_${assetId}_v13_${p.timestamp}_${Date.now()}`,
      asset: assetId,
      setup: {
        direction: p.direction,
        mode: decision.activeMode === 'sleep' ? 'SWING' : 'DAY',
        session: p.window || (p.swept ? `swept ${p.swept}` : 'unknown'),
        contributingTactics: [p.template], timeframesInPlay: [p.timeframe],
        slDistance, slDistanceATR: parseFloat(p.impulseATR) || null,
        entry, sl: finalSL,
        style: decision.rulesApplied ? decision.rulesApplied.style : null,
        targets: [
          { price: finalTP1, rMultiple: rOf(finalTP1) },
          { price: finalTP2, rMultiple: rOf(finalTP2) },
          { price: finalTP3, rMultiple: rOf(finalTP3) },
        ].filter((t) => t.price != null),
        template: p.template,
        zoneType: p.zoneType || null,
        // ── RESEARCH CONTEXT ──────────────────────────────────────────
        // setup{} was a hand-written whitelist: every field below already
        // arrived on `p` from the Pine alert and was discarded here. That is
        // the single reason live trades carry no signal context and the A+
        // analysis could only ever be run inside Pine, on backtest data.
        //
        // NOT captured (the live indicator does not send them): prior-session
        // pool sweep and the 15m bias. Those exist only in the strategy file.
        // Adding them means a Pine change and a re-paste — deliberately not
        // done here, so this lands with zero disruption to the live chart.
        signal: (() => {
          const n = (v) => { const f = parseFloat(v); return Number.isFinite(f) ? f : null; };
          const zU = n(p.zoneUpper), zL = n(p.zoneLower), bc = n(p.barClose);
          const range = (zU != null && zL != null) ? +(zU - zL).toFixed(5) : null;
          // Break strength in RANGE UNITS — how far past the broken edge the
          // signal bar closed. A LONG breaks the upper edge, a SHORT the lower.
          const edge = p.direction === 'LONG' ? zU : zL;
          const breakStrength = (bc != null && edge != null && range > 0)
            ? +(Math.abs(bc - edge) / range).toFixed(4) : null;
          return {
            zoneUpper: zU, zoneLower: zL, orbRange: range, breakStrength,
            barOpen: n(p.barOpen), barHigh: n(p.barHigh), barLow: n(p.barLow), barClose: bc,
            adrConsumed: n(p.adrConsumed), adrTier: p.adrTier || null,
            gapAtr: n(p.gapAtr), gapDir: p.gapDir || null,
            htfBias: p.htfBias || null, htfTier: p.htfTier || null,
            htfBiasAlign: p.htfBiasAlign != null ? Number(p.htfBiasAlign) : null,
            htfConfluence: p.htfConfluence || null,
            cvdSlope: p.cvdSlope || null,
            cvdConfirms: p.cvdConfirms != null ? !!p.cvdConfirms : null,
            filters: p.filters || null,
            hourUtc: n(p.hourUtc), dayOfWeek: n(p.dayOfWeek),
            minsIntoWindow: p.minsIntoWindow != null ? Number(p.minsIntoWindow) : null,
            rr1: n(p.rr1), rr2: n(p.rr2), rr3: n(p.rr3),
            signalTs: p.timestamp != null ? Number(p.timestamp) : null,
          };
        })(),
      },
      recognition: { advice: 'neutral', matchCount: 0, wins: 0, losses: 0, confidence: 'none' },
      sizing: { baseLot: finalLot, recommendedLot: finalLot, baseRisk: slDistance * (assetMeta.dollarPerPipPerLot / assetMeta.pipSize) * finalLot },
      plannedEntry: entry, slPrice: finalSL,
      tpLevels: [
        { price: finalTP1, rMultiple: rOf(finalTP1), source: decision.rulesApplied.tpMode },
        { price: finalTP2, rMultiple: rOf(finalTP2), source: decision.rulesApplied.tpMode },
        { price: finalTP3, rMultiple: rOf(finalTP3), source: decision.rulesApplied.tpMode },
      ].filter((t) => t.price != null),
      newsFeature: { newsState: 'none', highImpactWithin60min: false },
      createdAt: Date.now(),
      // A RESTING limit must die with its session. The backtest cancels each
      // signal's pending order when its trade window closes (London 150 min,
      // Frankfurt 210, NY 180, Sydney 90); a flat 4 h let a London limit sit
      // 90 min past that and fill during NY against a stale 08:00 level, with
      // the stop anchored to an ORB that is hours old - the same class of gap
      // as [[blind-window-1600-2200]]. Market fills are instant, so this only
      // binds on the limit path.
      expiresAt: (!useMarket && _sessionClosesAt)
        ? Math.min(_sessionClosesAt, Date.now() + 4 * 60 * 60 * 1000)
        : Date.now() + 4 * 60 * 60 * 1000,
      status: 'placed',
      brokerOrderId: placement.orderId, comment, positionId: null,
      entryType, execKind: useMarket ? 'market' : 'limit',
      htfTier: p.htfTier || null,
      dedupeKey,
      minsIntoWindow: _minsIntoWindow,
      sessionClosesAt: _sessionClosesAt,
      killZoneName: _kzAtSignal.inKillZone ? _kzAtSignal.name : null,
      adrConsumed: parseFloat(p.adrConsumed) || null,
      v13: true, pilotRulesApplied: decision.rulesApplied,
    };
    await addPendingSetup(assetId, pendingRecord);

    // Shadow write: log recognition advice at signal time using the same pendingRecord.id
    // that manage-trades.js stamps with the outcome at close — this is the join key.
    // Runs in its own try/catch so a recognition failure never blocks the trade record.
    try {
      const { findSimilarTrades, getSizeMultiplier } = require('./recognition-memory');
      const _recog = await findSimilarTrades({
        asset:               assetId,
        direction:           p.direction,
        template:            p.template,
        session:             p.window || (p.swept ? `swept ${p.swept}` : 'unknown'),
        contributingTactics: [p.template],
        timeframesInPlay:    [p.timeframe],
        newsFeature:         null,
        minsIntoWindow:      _minsIntoWindow,
        adrConsumed:         parseFloat(p.adrConsumed) || null,
        dedupeKey,
      });
      const _adv = _recog && _recog.summary;
      if (_adv) {
        const _advisorMultiplier = getSizeMultiplier(_adv.advice);
        const _sr = getRedis();
        if (_sr) {
          const _shadow = {
            setupId:           pendingRecord.id,
            asset:             assetId,
            direction:         p.direction,
            template:          p.template,
            advice:            _adv.advice,
            matchCount:        _adv.matchCount,
            winRate:           _adv.winRate,
            confidence:        _adv.confidence,
            advisorMultiplier: _advisorMultiplier,
            ts:                Date.now(),
          };
          await _sr.set(`v14:shadow:advice:${pendingRecord.id}`, JSON.stringify(_shadow), { ex: 86400 * 90 });
          await _sr.lpush('v14:shadow:index', JSON.stringify({ setupId: pendingRecord.id, ts: _shadow.ts, asset: assetId }));
          await _sr.ltrim('v14:shadow:index', 0, 499);
        }
      }
    } catch (_) {}
  } catch (e) { console.error('[webhook] pending setup write failed:', e.message); }

  await logActivity({
    type: 'trade-placed', asset: assetId, template: p.template, direction: p.direction,
    lot: finalLot, entry, sl: finalSL, tp1: decision.finalTP1,
    entryType, execKind: useMarket ? 'market' : 'limit',
    activeMode: decision.activeMode, rulesApplied: decision.rulesApplied,
    brokerOrderId: placement.orderId,
  });

  const _tpLevels = [
    { price: decision.finalTP1, rMultiple: rOf(decision.finalTP1), source: decision.rulesApplied.tpMode },
    { price: decision.finalTP2, rMultiple: rOf(decision.finalTP2), source: decision.rulesApplied.tpMode },
    { price: decision.finalTP3, rMultiple: rOf(decision.finalTP3), source: decision.rulesApplied.tpMode },
  ].filter((t) => t.price != null);

  try {
    if (isSpecialist) {
      await notifySpecialistTradePlaced({
        asset: assetId, direction: p.direction,
        lot: finalLot, entry, sl: finalSL,
        tpLevels: _tpLevels,
        riskDollars: Math.abs(entry - finalSL) * (assetMeta.dollarPerPipPerLot / assetMeta.pipSize) * finalLot,
        brokerOrderId: placement.orderId,
        template: p.template,
        zoneType:  p.zoneType  || null,   // FVG / Judas / SB / ORB / PSYCH / FRB / NYORB
        session:   p.window    || null,   // LONDON / NY_AM / NY_PM …
        tier:      p.htfTier   || null,   // A / B
        filterStr: p.filters   || null,
      });
    } else {
      const { notifyTradePlaced: _ntp } = require('./telegram');
      await _ntp({
        asset: assetId, direction: p.direction,
        lot: finalLot, entry, sl: finalSL,
        tpLevels: _tpLevels,
        riskDollars: Math.abs(entry - finalSL) * (assetMeta.dollarPerPipPerLot / assetMeta.pipSize) * finalLot,
        brokerOrderId: placement.orderId, template: p.template,
        qualityTier: sqQualityTier,
      });
    }
  } catch (_) {}
}

module.exports = async (req, res) => {
  if (applyCors(req, res)) return;
  if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'method-not-allowed' });
  const t0 = Date.now();

  // ---- FAST PATH: only sub-second work, then ACK so TradingView never times out ----

  // 1-2. Parse + auth
  const parsed = parseDualFormat(req.body);
  if (!parsed.ok) return res.status(400).json({ ok: false, error: parsed.error });
  const p = parsed.payload;

  const expectedKey = process.env.WEBHOOK_API_KEY || '';
  if (!expectedKey) return res.status(500).json({ ok: false, error: 'WEBHOOK_API_KEY not set' });
  if (p.apiKey !== expectedKey) return res.status(401).json({ ok: false, error: 'invalid-api-key' });

  // 3. Master kill switch (fast skip, no order)
  if (!isTradingEnabled()) {
    return skipWithReason({
      res, dedupeKey: null, pineTicker: p.symbol, template: p.template,
      reason: 'trading-disabled (QB_TRADING_ENABLED != true)', notify: false,
    });
  }

  // 4. Resolve ticker (in-memory, fast)
  const rawSymbol = (p.symbol || '').toUpperCase();
  const colonIdx = rawSymbol.lastIndexOf(':');
  const pineTicker = (colonIdx >= 0 ? rawSymbol.slice(colonIdx + 1) : rawSymbol).replace(/[^A-Z0-9]/g, '');
  // Broker-suffix fallback: some feeds append .s/.m/.d after the pair name.
  // The regex above strips the dot but keeps the letter (XAUUSD.s → XAUUSDS).
  // Try stripping 1 then 2 trailing chars to recover the base symbol.
  const assetId = PINE_TO_ASSET[pineTicker]
    || PINE_TO_ASSET[pineTicker.slice(0, -1)]
    || PINE_TO_ASSET[pineTicker.slice(0, -2)];
  if (!assetId) return res.status(400).json({ ok: false, error: `unknown symbol: ${p.symbol}` });

  // 4b. v14 — Pine SKIP alert (tier-C open-space, or ORB width filter). This is
  // NOT a trade: it has no entry/sl/tp. Notify Telegram so the user SEES what the
  // filter rejected, log it, and stop. Fast/inline — no broker, no background.
  if ((p.action || 'trade') === 'skip') {
    const reason = p.reason || 'filtered';
    const note   = p.note || 'setup formed but filtered';
    const extra  = (p.htfTier ? `\nTier: ${_escHtml(p.htfTier)}` : '') + (p.widthATR != null ? `\nWidth: ${p.widthATR}× ATR` : '') + (p.session ? `\nSession: ${_escHtml(p.session)}` : '');
    try {
      await sendOnce(`pineskip:${assetId}:${p.template}:${reason}:${p.timestamp || ''}`,
        `⚪ ${assetId.toUpperCase()} · ${p.template} · SKIPPED\n${_escHtml(note)}${extra}`);
    } catch (_) {}
    try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction || null, reason: `pine-skip: ${reason}` }); } catch (_) {}
    return res.status(200).json({ ok: true, skipped: true, reason });
  }

  // alexg is backend-only (cron via /api/alexg-run). It has no Pine script and
  // must never be sent as a webhook signal. Return a clear 400 so accidental
  // misconfiguration is caught immediately rather than silently misrouted.
  if (p.template === 'alexg') {
    return res.status(400).json({ ok: false, error: 'alexg is a backend-only strategy — it runs via its own cron (/api/alexg-run) and does not accept Pine webhook signals' });
  }

  if (!ACCEPTED_TEMPLATES.includes(p.template)) {
    return res.status(400).json({ ok: false, error: `unknown template: ${p.template}` });
  }

  // Template blocklist — single-array change to re-enable. Logged for audit.
  if (DISABLED_TEMPLATES.includes(p.template)) {
    try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction || null, reason: 'template-disabled' }); } catch (_) {}
    return res.status(200).json({ ok: true, executed: false, reason: 'template-disabled', template: p.template });
  }

  // Per-template instrument block.
  // Primary: gating-store (Redis, user-configurable via /api/gating-rules).
  // Fallback: TEMPLATE_INSTRUMENT_BLOCKS hardcoded constant if store is unreachable.
  // Returns 200 so TradingView does not retry.
  {
    let _gateResult = null;  // null = allowed; { blocked, ruleKey, updatedBy } = blocked
    try {
      const { isGated } = require('./gating-store');
      _gateResult = await isGated(p.template, p.activeSession || '*', assetId);
    } catch (_gateErr) {
      // Redis unreachable — FAIL OPEN (signal allowed) and log loudly.
      //
      // RETIRED: TEMPLATE_INSTRUMENT_BLOCKS is no longer applied here. Applying
      // it would silently override an explicit user enable (e.g. user un-blocks
      // ORB×BTC in the panel; Redis hiccups; hardcoded constant re-blocks it with
      // no trace). There must be ONE source of truth: the Redis store.
      //
      // Trade-off: during a Redis outage a previously-user-blocked combo could fire.
      // That is the lesser evil compared to silently overriding an explicit user
      // enable. The loud log + Telegram alert below ensures the operator knows.
      const _fallbackMsg = `GATING FALLBACK: Redis threw (${(_gateErr && _gateErr.message) || 'unknown'}) for ${p.template}×${assetId} — FAILING OPEN (signal allowed). Fix Redis immediately; user-set blocks are NOT being enforced.`;
      try {
        const _rErr = getRedis();
        if (_rErr) {
          await _rErr.lpush('v14:gating:errors', JSON.stringify({ ts: Date.now(), error: _fallbackMsg, template: p.template, assetId, failOpen: true, dedupeKey: `${assetId}:${p.template}:${p.direction}:${p.timestamp}` }));
          await _rErr.ltrim('v14:gating:errors', 0, 49);
        }
      } catch (_) {}
      try { sendOnce(`gating-fallback:${p.template}:${assetId}`, `⚠️ ${_fallbackMsg}`); } catch (_) {}
      // _gateResult remains null → signal passes
    }
    if (_gateResult?.blocked) {
      // Build descriptive reason: includes template, session used, and instrument.
      const _ruleKeyParts = (_gateResult.ruleKey || '').split('|');
      const _gatedSess    = _ruleKeyParts[1] || '*';
      const _gateReason   = `gated: user-disabled ${p.template}×${_gatedSess}×${assetId}`;
      try { await logActivity({ type: 'skip', asset: assetId, template: p.template, direction: p.direction || null, reason: _gateReason, gatedBy: _gateResult.updatedBy || null }); } catch (_) {}
      return res.status(200).json({ ok: true, executed: false, reason: _gateReason, template: p.template, asset: assetId });
    }
  }

  // Reaction-family retest signals → convert to immediate market entry.
  // A reaction retest arrives with actualStyle='retest' (SELL LIMIT at zone edge), but
  // by the time the signal fires price is already at/through the zone — a limit would
  // either sit above market (INVALID_PRICE) or miss the move. Convert to 'immediate'
  // so the background executor routes to placeMarketOrder instead of placeLimitOrder.
  if (['reaction', 'reaction-fvg', 'reaction-ifvg', 'reaction-ext'].includes(p.template) && p.actualStyle === 'retest') {
    p.actualStyle = 'immediate';
  }

  // 9. Parse numerics (fast) — fail fast on a malformed payload
  const entry = parseFloat(p.entry);
  const sl    = parseFloat(p.sl);
  const tp1   = parseFloat(p.tp1);
  const _tp2r = parseFloat(p.tp2);
  const _tp3r = parseFloat(p.tp3);
  const tp2   = isFinite(_tp2r) ? _tp2r : null;
  const tp3   = isFinite(_tp3r) ? _tp3r : null;

  // Helper: notify Telegram and return 400. Used below so payload rejections
  // are always visible — previously these were silent 400s with no trace.
  const _reject400 = async (reason) => {
    const _tag = `${assetId}:${p.template}:${p.direction}:${p.timestamp || Date.now()}`;
    try {
      await sendOnce(`wh-reject:${_tag}`,
        `❌ <b>Signal REJECTED — ${pineTicker || assetId}</b>\n` +
        `Template: ${_escHtml(p.template || '?')}\n` +
        `Direction: ${_escHtml(p.direction || '?')}\n` +
        `Reason: <code>${_escHtml(reason)}</code>\n` +
        `E: ${p.entry}  SL: ${p.sl}  TP1: ${p.tp1}`);
    } catch (_) {}
    return res.status(400).json({ ok: false, error: reason });
  };

  if (!isFinite(entry) || !isFinite(sl) || !isFinite(tp1)) {
    return _reject400('invalid entry/sl/tp1 in payload');
  }
  if (Math.abs(entry - sl) === 0) {
    return _reject400('zero-risk payload: sl equals entry');
  }
  if (p.direction !== 'LONG' && p.direction !== 'SHORT') {
    return _reject400('invalid direction');
  }
  const _isLong = p.direction === 'LONG';
  // v15.8: validate TP/SL sides against the ROUTING entry — the price the order
  // actually fills at — not p.entry. For immediate signals p.immediateEntry is the
  // fill reference; for retest p.retestEntry; fallback is p.entry.
  // Independent catch for the immediate-path slDist mis-anchor bug: even if Pine
  // sends entry = OR edge, the guard will reject a TP that lands on the wrong side
  // of the actual fill price.
  const _guardImmE = parseFloat(p.immediateEntry);
  const _guardRetE = parseFloat(p.retestEntry);
  const guardEntry = p.actualStyle === 'immediate' && isFinite(_guardImmE) ? _guardImmE
                   : p.actualStyle === 'retest'    && isFinite(_guardRetE) ? _guardRetE
                   : entry;
  if (_isLong ? (sl >= guardEntry || tp1 <= guardEntry) : (sl <= guardEntry || tp1 >= guardEntry)) {
    return _reject400(`TP/SL wrong side: E=${entry} SL=${sl} TP1=${tp1} dir=${p.direction}`);
  }
  if (tp2 !== null && (_isLong ? tp2 <= guardEntry : tp2 >= guardEntry)) {
    return _reject400(`TP2 wrong side: E=${entry} TP2=${tp2} dir=${p.direction}`);
  }
  if (tp3 !== null && (_isLong ? tp3 <= guardEntry : tp3 >= guardEntry)) {
    return _reject400(`TP3 wrong side: E=${entry} TP3=${tp3} dir=${p.direction}`);
  }

  // 5. Dedupe (fast Redis read)
  const dedupeKey = `${assetId}:${p.template}:${p.direction}:${p.timestamp}`;
  if (await alreadyExecuted(dedupeKey)) {
    return res.status(200).json({ ok: true, executed: false, reason: 'duplicate-signal', dedupeKey });
  }

  // Write a 'pending' dedupe marker BEFORE the ACK. Any TradingView retry that
  // arrives while the order is in-flight will hit alreadyExecuted and be blocked
  // as a duplicate. Overwritten with the real order record on success; downgraded
  // to a short-lived failure record on broker rejection or exception.
  await markExecuted(dedupeKey, { status: 'pending', startedAt: Date.now() });

  // ---- Run the heavy pipeline. Placement MUST survive the response. ----
  // With @vercel/functions installed _waitUntil is a real function (expected
  // production path): ACK TradingView sub-second, then run the full pipeline
  // post-response via waitUntil so Vercel keeps the function alive. Without it
  // (local/dev fallback): inline-await so nothing silently drops — TV may log a
  // timeout but the order still places.
  if (typeof _waitUntil === 'function') {
    res.status(202).json({ ok: true, accepted: true, dedupeKey, ackMs: Date.now() - t0 });
    _waitUntil(
      processSignalBackground({ p, assetId, pineTicker, dedupeKey, entry, sl, tp1, tp2, tp3 })
        .catch(async (e) => {
          try { console.error('[webhook bg] error:', e && e.message); } catch (_) {}
          // QB-DIAG: surface swallowed background throws over Telegram.
          try { sendOnce(`diag-throw:${dedupeKey}`, `\ud83d\udca5 DIAG THROW \u2014 ${assetId} \u00b7 ${p.template}\n${(e && (e.stack || e.message)) ? String(e.stack || e.message).slice(0, 400) : 'unknown error'}`); } catch (_) {}
          // Downgrade pending marker so an unhandled throw doesn't block this signal for a full hour.
          await markExecuted(dedupeKey, { status: 'failed', failedAt: Date.now() }, 60);
        })
    );
  } else {
    // Local / dev fallback
    try {
      await processSignalBackground({ p, assetId, pineTicker, dedupeKey, entry, sl, tp1, tp2, tp3 });
      if (!res.headersSent) res.status(200).json({ ok: true, dedupeKey, ms: Date.now() - t0 });
    } catch (e) {
      try { console.error('[webhook] inline pipeline error:', e && e.message); } catch (_) {}
      // QB-DIAG: surface swallowed inline throws over Telegram.
      try { await sendOnce(`diag-throw:${dedupeKey}`, `\ud83d\udca5 DIAG THROW (inline) \u2014 ${assetId} \u00b7 ${p.template}\n${(e && (e.stack || e.message)) ? String(e.stack || e.message).slice(0, 400) : 'unknown error'}`); } catch (_) {}
      // Downgrade pending marker on exception.
      try { await markExecuted(dedupeKey, { status: 'failed', failedAt: Date.now() }, 60); } catch (_) {}
      if (!res.headersSent) res.status(200).json({ ok: false, error: (e && e.message) || 'pipeline-error', dedupeKey });
    }
  }
};

module.exports.parseDualFormat = parseDualFormat;