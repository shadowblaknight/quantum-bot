/* eslint-disable */
// api/dashboard-feed.js  (Pilot Dashboard v1.1)
const { applyCors, getRedis, safeParse, getCurrentSession } = require('./_lib');
const {
  getRules, setRules, updateInstrumentRule, setActiveMode, setTradingMode,
  emergencyStopAll, getActivity, getTodaysPnL,
} = require('./rules-store');
const { fetchAccount, fetchPositions } = require('./broker');
const { computeDailyPivots } = require('./pivots');
const { getPendingSetups, getCommentary } = require('./watcher');
const { getActiveWatched, removeWatchedSetup } = require('./watched-setups');
const { getTradeSettings, setTradeSettings } = require('./settings-store');

const KNOWN_ASSETS = ['gold','eurusd','gbpusd','usdjpy','nas100','us500','btc'];

function ok(data) { return { ok: true, ...data }; }
function err(message, code = 400) { return { ok: false, error: message, code }; }
function round2(n) { return Math.round((n || 0) * 100) / 100; }

async function withTimeout(promise, ms, fallback) {
  return Promise.race([
    Promise.resolve(promise).catch(() => fallback),
    new Promise((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

// 9s, not 2s. MetaAPI routinely answers these in 12-15s when its connection is
// cold, and broker.js already aborts at BROKER_TIMEOUT_MS - this race only ever
// cut it off EARLIER and threw away the answer that was still coming. At 2s the
// dashboard lost every single time MetaAPI was slow, which is the whole bug.
const BROKER_WAIT_MS = 20000;  // fetchPositions caches in Redis for 30s, so this
                               // long wait is only ever paid on a cache MISS; the
                               // next 30s of polls are served instantly from it.

async function actionSummary() {
  const [account, positions, todaysPnL] = await Promise.all([
    withTimeout(fetchAccount(), BROKER_WAIT_MS, null),
    withTimeout(fetchPositions(), BROKER_WAIT_MS, null),
    getTodaysPnL(),
  ]);
  // null means the BROKER FAILED; [] means it genuinely answered "no positions".
  // broker.js is careful to distinguish these and the old `[]` fallback destroyed
  // the distinction, so an unreachable broker rendered as a flat, confident zero.
  const brokerOk = positions !== null;
  const rules = await getRules();
  const balance = account ? (account.balance || account.equity || 0) : 0;
  const equity = account ? (account.equity || balance) : 0;
  const freeMargin = account ? (account.freeMargin || equity) : 0;
  const managedPositions = (positions || []).filter((p) =>
    p.comment && (p.comment.startsWith('QB-V12-') || p.comment.startsWith('QB-V13-') || p.comment.startsWith('QB-V20-')));
  const watched = await getActiveWatched();
  const watchingCount = watched.filter((w) => w.status === 'watching').length;
  const alertedCount = watched.filter((w) => w.status === 'alerted').length;

  return ok({
    account: {
      balance: round2(balance), equity: round2(equity), freeMargin: round2(freeMargin),
      todaysPnL: round2(todaysPnL),
      todaysPnLPct: balance > 0 ? round2((todaysPnL / balance) * 100) : 0,
    },
    positions: { open: managedPositions.length, total: (positions || []).length, brokerOk },
    brokerOk,
    watched: { watching: watchingCount, alerted: alertedCount, total: watched.length },
    tradingMode: rules.tradingMode || 'auto',
    activeMode: rules.activeMode || 'active',
    emergencyStop: rules.account.emergencyStop || false,
    session: getCurrentSession(),
    ts: Date.now(),
  });
}

async function actionRules() { return ok({ rules: await getRules() }); }

async function actionSetRules(body) {
  if (!body || !body.rules) return err('missing rules in body');
  const result = await setRules({ ...body.rules, modifiedBy: body.modifiedBy || 'dashboard' });
  if (!result.ok) return err(result.error, 500);
  return ok({ rules: result.rules });
}

async function actionSetInstrument(body) {
  if (!body || !body.assetId || !body.patch) return err('missing assetId or patch');
  const result = await updateInstrumentRule(body.assetId, body.patch);
  if (!result.ok) return err(result.error, 500);
  return ok({ rules: result.rules });
}

async function actionSetMode(body) {
  if (!body || !body.mode) return err('missing mode');
  const result = await setActiveMode(body.mode);
  if (!result.ok) return err(result.error, 500);
  return ok({ rules: result.rules });
}

async function actionSetTradingMode(body) {
  if (!body || !body.mode) return err('missing mode');
  const result = await setTradingMode(body.mode);
  if (!result.ok) return err(result.error, 500);
  return ok({ rules: result.rules, tradingMode: body.mode });
}

async function actionEmergencyStop(body) {
  const enable = !!(body && body.enable);
  const result = await emergencyStopAll(enable);
  if (!result.ok) return err(result.error, 500);
  return ok({ rules: result.rules, emergencyStop: enable });
}

async function actionPositions() {
  const [positions, account] = await Promise.all([
    withTimeout(fetchPositions(), BROKER_WAIT_MS, null),
    withTimeout(fetchAccount(), BROKER_WAIT_MS, null),
  ]);
  const brokerOk = positions !== null;
  const managed = (positions || []).filter((p) =>
    p.comment && (p.comment.startsWith('QB-V12-') || p.comment.startsWith('QB-V13-') || p.comment.startsWith('QB-V20-')));
  const enriched = managed.map((pos) => {
    let template = null;
    if (pos.comment) {
      const parts = pos.comment.split('-');
      if (parts.length >= 3) template = parts.slice(2, -1).join('-') || parts[2];
    }
    return {
      id: pos.id, symbol: pos.symbol,
      direction: pos.type === 'POSITION_TYPE_BUY' ? 'LONG' : 'SHORT',
      volume: pos.volume, openPrice: pos.openPrice, currentPrice: pos.currentPrice,
      stopLoss: pos.stopLoss, takeProfit: pos.takeProfit,
      profit: round2(pos.profit || 0), swap: round2(pos.swap || 0), commission: round2(pos.commission || 0),
      template, comment: pos.comment, openTime: pos.time,
    };
  });
  return ok({ positions: enriched, count: enriched.length,
    accountEquity: account ? account.equity : null, ts: Date.now() });
}

async function actionHistory() {
  const token = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region = process.env.METAAPI_REGION || 'london';
  const since = new Date(Date.now() - 7 * 86400000).toISOString();
  const until = new Date().toISOString();
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/history-deals/time/${since}/${until}`;
  try {
    const resp = await fetch(url, { headers: { 'auth-token': token, 'Accept': 'application/json' } });
    if (!resp.ok) return err('failed to fetch history', 500);
    const deals = await resp.json();
    if (!Array.isArray(deals)) return ok({ history: [] });
    const qbDeals = deals.filter((d) => d.comment && (d.comment.startsWith('QB-V12-') || d.comment.startsWith('QB-V13-') || d.comment.startsWith('QB-V20-')));
    const grouped = {};
    for (const d of qbDeals) {
      const pid = d.positionId;
      if (!pid) continue;
      if (!grouped[pid]) grouped[pid] = { positionId: pid, deals: [], totalPnL: 0, symbol: d.symbol, comment: d.comment };
      grouped[pid].deals.push(d);
      grouped[pid].totalPnL += (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
    }
    const history = Object.values(grouped).map((g) => {
      const sorted = g.deals.sort((a, b) => new Date(a.time) - new Date(b.time));
      const opening = sorted[0], closing = sorted[sorted.length - 1];
      let template = null;
      if (g.comment) {
        const parts = g.comment.split('-');
        if (parts.length >= 3) template = parts.slice(2, -1).join('-') || parts[2];
      }
      return {
        positionId: g.positionId, symbol: g.symbol, template,
        direction: opening.type === 'DEAL_TYPE_BUY' ? 'LONG' : 'SHORT',
        openTime: opening.time, closeTime: closing.time,
        openPrice: opening.price, closePrice: closing.price,
        totalPnL: round2(g.totalPnL), dealCount: g.deals.length,
      };
    }).sort((a, b) => new Date(b.closeTime) - new Date(a.closeTime));
    return ok({ history, count: history.length });
  } catch (e) { return err(e.message, 500); }
}

async function actionPivots(_body, query) {
  const assetId = query.asset;
  if (!assetId) return err('missing asset param');
  if (!KNOWN_ASSETS.includes(assetId)) return err(`unknown asset: ${assetId}`);
  const pivots = await computeDailyPivots(assetId);
  if (!pivots) return err('no candle data available', 404);
  return ok({ pivots });
}

async function actionActivity(_body, query) {
  const limit = Math.min(parseInt(query.limit) || 50, 200);
  const activity = await getActivity(limit);
  return ok({ activity, count: activity.length });
}

async function actionCommentary(_body, query) {
  const assetId = query.asset;
  if (!assetId) return err('missing asset param');
  const events = await getCommentary(assetId, 50);
  return ok({ events, count: events.length });
}

async function actionPending(_body, query) {
  const assetId = query.asset;
  if (assetId) {
    const list = await getPendingSetups(assetId);
    return ok({ assetId, pending: list.filter((p) => p.status === 'placed' || p.status === 'filled') });
  }
  const all = {};
  for (const a of KNOWN_ASSETS) {
    const list = await getPendingSetups(a);
    all[a] = list.filter((p) => p.status === 'placed' || p.status === 'filled');
  }
  return ok({ pending: all });
}

async function actionAccounts() {
  const token   = process.env.METAAPI_TOKEN;
  const region  = process.env.METAAPI_REGION || 'london';

  let accounts = [];
  try { accounts = JSON.parse(process.env.METAAPI_ACCOUNTS || '[]'); } catch (_) {}
  if (!accounts.length && process.env.METAAPI_ACCOUNT_ID) {
    accounts = [{ id: process.env.METAAPI_ACCOUNT_ID, name: 'Primary', type: 'unknown' }];
  }
  if (!accounts.length) return ok({ accounts: [], configured: false });

  const results = await Promise.all(accounts.map(async (acct) => {
    if (!token || !acct.id) return { ...acct, connected: false, balance: null };
    try {
      const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${acct.id}/account-information`;
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 5000);
      const resp = await fetch(url, { headers: { 'auth-token': token, Accept: 'application/json' }, signal: controller.signal });
      clearTimeout(tid);
      if (!resp.ok) return { ...acct, connected: false, balance: null, httpStatus: resp.status };
      const d = await resp.json();
      return { ...acct, connected: true, balance: d.balance || 0, equity: d.equity || 0, currency: d.currency || 'USD', leverage: d.leverage || null, server: d.server || null };
    } catch (e) {
      return { ...acct, connected: false, balance: null, error: String(e.message || e).slice(0, 60) };
    }
  }));

  return ok({ accounts: results, configured: true });
}

async function actionWatchedSetups() {
  const list = await getActiveWatched();
  return ok({ watched: list, count: list.length });
}

async function actionCancelWatched(body) {
  if (!body || !body.id) return err('missing id');
  const result = await removeWatchedSetup(body.id);
  if (!result.ok) return err('cancel failed', 500);
  return ok({ removed: body.id });
}

// ── Live trade settings (risk %, TP in R, BE ladder) ──────────────────────
// These drive real execution: riskPct is read by webhook.js at placement time,
// tpR + ladder by manage-trades.js on every tick. Values are clamped in
// settings-store, so what comes back may differ from what was sent — the UI
// should render the RESPONSE, not the request, so the user sees what actually
// took effect.
async function actionSettings() {
  const settings = await getTradeSettings();
  return ok({ settings });
}

async function actionSetSettings(body) {
  if (!body || typeof body !== 'object') return err('missing body');
  const patch = {};
  if (body.riskPct !== undefined)       patch.riskPct = body.riskPct;
  if (body.exitMode !== undefined)      patch.exitMode = body.exitMode;
  if (body.entryMode !== undefined)     patch.entryMode = body.entryMode;
  if (body.trailArm !== undefined)      patch.trailArm = body.trailArm;
  if (body.trailKeep !== undefined)     patch.trailKeep = body.trailKeep;
  if (body.tpR !== undefined)           patch.tpR = body.tpR;
  if (body.ladderEnabled !== undefined) patch.ladderEnabled = body.ladderEnabled;
  if (body.ladder !== undefined)        patch.ladder = body.ladder;
  // HIS STAIRCASE. staircaseSince is deliberately NOT patchable from the
  // panel: the first day he ran this engine is a historical fact, and a
  // control that can edit it is a control that can erase it by accident.
  // It lives in settings-store DEFAULTS and is only changed in code.
  if (body.stairGive !== undefined)     patch.stairGive = body.stairGive;
  if (body.stairFinal !== undefined)    patch.stairFinal = body.stairFinal;
  if (body.stairArm !== undefined)      patch.stairArm = body.stairArm;
  if (body.stairArmZone !== undefined)  patch.stairArmZone = body.stairArmZone;
  if (body.dladStep !== undefined)      patch.dladStep = body.dladStep;
  if (body.dladLock !== undefined)      patch.dladLock = body.dladLock;
  if (body.dladFinal !== undefined)     patch.dladFinal = body.dladFinal;
  if (body.dladTouch !== undefined)     patch.dladTouch = body.dladTouch;
  if (body.tgMode !== undefined)        patch.tgMode = body.tgMode;
  // FIXED LOT. These three decide the size of a real order, so they are
  // patchable for the same reason riskPct is — he has to be able to change
  // his own risk without a deploy.
  if (body.lotMode !== undefined)       patch.lotMode = body.lotMode;
  if (body.fixedLot !== undefined)      patch.fixedLot = body.fixedLot;
  if (body.maxRiskUsd !== undefined)    patch.maxRiskUsd = body.maxRiskUsd;
  if (body.stairQ !== undefined)        patch.stairQ = body.stairQ;
  // THE ONE-SHOT
  if (body.osArm !== undefined)         patch.osArm = body.osArm;
  if (body.osGive !== undefined)        patch.osGive = body.osGive;
  if (body.osS1Arm !== undefined)       patch.osS1Arm = body.osS1Arm;
  if (body.osS1Keep !== undefined)      patch.osS1Keep = body.osS1Keep;
  if (body.osPartPct !== undefined)     patch.osPartPct = body.osPartPct;
  if (Object.keys(patch).length === 0) return err('no recognised settings in body');
  const result = await setTradeSettings(patch, body.who || 'control-panel');
  if (!result.ok) return err(result.error || 'save failed', 500);
  return ok({ settings: result.settings, saved: true });
}

const ACTIONS = {
  'settings': actionSettings, 'set-settings': actionSetSettings,
  'summary': actionSummary, 'rules': actionRules,
  'positions': actionPositions, 'history': actionHistory,
  'pivots': actionPivots, 'activity': actionActivity,
  'commentary': actionCommentary, 'pending': actionPending,
  'accounts': actionAccounts,
  'watched-setups': actionWatchedSetups,
  'set-rules': actionSetRules, 'set-instrument': actionSetInstrument,
  'set-mode': actionSetMode, 'set-trading-mode': actionSetTradingMode,
  'emergency-stop': actionEmergencyStop, 'cancel-watched': actionCancelWatched,
};

const WRITE_ACTIONS = new Set([
  'set-rules','set-instrument','set-mode','set-trading-mode','emergency-stop','cancel-watched',
  'set-settings',
]);

module.exports = async (req, res) => {
  if (applyCors(req, res)) return;
  const action = (req.query && req.query.action) || (req.body && req.body.action);
  if (!action) return res.status(400).json({ ok: false, error: 'missing action param' });
  const handler = ACTIONS[action];
  if (!handler) {
    return res.status(400).json({ ok: false, error: `unknown action: ${action}`, available: Object.keys(ACTIONS) });
  }
  if (WRITE_ACTIONS.has(action) && req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: `${action} requires POST` });
  }
  try {
    const result = await handler(req.body || {}, req.query || {});
    const code = result.code || (result.ok ? 200 : 400);
    return res.status(code).json(result);
  } catch (e) {
    console.error(`[dashboard-feed] ${action} error:`, e.message);
    return res.status(500).json({ ok: false, error: e.message });
  }
};