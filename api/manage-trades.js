/* eslint-disable */
// V14 — api/manage-trades.js  (v1.4 — tags closed trades with day/swing style)
//
// v1.4 CHANGE (v14 backend coherence):
//   The closed-trade record now carries `style` (day|swing) and an explicit
//   `template`, pulled from the matched pending setup (which the webhook stamps
//   from rules-store's decision). This is what feeds the dashboard's
//   Day-vs-Swing comparison chart. No behavior change to position management.
//
// v1.3 CHANGE (one-line fix that unbroke daily P&L):
//   v1.2 stored closed trades into recognition memory via storeClosedTrade()
//   but NEVER called addDailyPnL(). The dashboard's "Today realized P&L"
//   reads from v13:pilot:daily-pnl:YYYY-MM-DD which was never written.
//   Now: each closed trade contributes its totalPnL to today's daily-pnl key.
//
// v1.2 behavior (unchanged):
//   - At TP1 hit: close 33% of original lot, move SL to TP1
//   - At TP2 hit: close 33% of original lot, move SL to TP2
//   - At TP3 hit: close remaining 34%, position fully closed
//   - When SL hit: position closes naturally
//   - Trailing: once 2R+ in profit AND 2 TPs hit, also enable trailing stop at 1 ATR
// ----------------------------------------------------------------------------

const { getRedis, safeParse, applyCors, atr, getCurrentSession, roundToPipSize } = require('./_lib');
const { getAssetById } = require('./asset-registry');
const { resolveSymbol, resolveAsset } = require('./symbol-resolver');
const { fetchPositions, fetchCandles, refreshBalanceCache } = require('./broker');
const { hourSigma } = require('./session-sigma');
const { getPendingSetups, updatePendingSetup, pushCommentary } = require('./watcher');
const { storeClosedTrade } = require('./recognition-memory');
const { addDailyPnL, logActivity } = require('./rules-store');   // v1.3: NEW import
const goalHandler = require('./jarvis-goal');
const addGoalPnL  = goalHandler.addGoalPnL;
const { writeLedgerRecord } = require('./ledger');  // v14: P&L cost ledger
const {
  notifySLHit, notifyTradeClosed, sendOnce, notifySessionExpired,
  notifySpecialistTradeClosed, notifySpecialistTPConfirmed, notifyStaircaseRung,
  notifyOneShotEvent,
  notifySpecialistSLLocked, notifySpecialistSLWarning, notifyOCOFailed,
  notifyTradeCard,
} = require('./telegram');
const { SPECIALIST_SIGNALS } = require('./_templates');
const { getTradeSettings } = require('./settings-store');
const { checkAllWatchedSetups } = require('./watched-setups-checker');

// v14: all-or-nothing exits. The full position rides to the FINAL TP (parked as
// the broker TP at placement). At TP1/TP2 touches we ONLY ratchet the SL up to
// that TP — no partial closes. Set to true to restore the legacy 33/33/34 scale-out.
const USE_PARTIALS = false;
const USE_SL_RATCHET = true;     // ratchet SL to each confirmed TP level
const USE_TRAILING_STOP = true;  // trail at 1×ATR once 2R+ profit and 2 TPs hit

// ===== Position management state =====
const POSITION_STATE_KEY = (positionId) => `v12:position:${positionId}:state`;

// ===== Manage-trades error log =====
const MT_ERRORS_KEY = 'v14:managetrades:errors';
const MT_ERRORS_CAP = 50;

// ===== Trading enabled gate =====
function isTradingEnabled() {
  return process.env.QB_TRADING_ENABLED === 'true';
}

async function logMTError(obj) {
  const r = getRedis();
  if (!r) return;
  try {
    await r.lpush(MT_ERRORS_KEY, JSON.stringify({ ts: Date.now(), ...obj }));
    await r.ltrim(MT_ERRORS_KEY, 0, MT_ERRORS_CAP - 1);
  } catch (_) {}
}

// Re-reads a single open position's stopLoss from MetaAPI after a modify,
// to verify the broker actually applied the change. Returns the SL as a
// number, or null if the position is gone (closed) or the fetch failed.
// Hard-capped at 5 s so a slow broker never stalls the manage tick.
async function fetchPositionSL(positionId) {
  const token     = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region    = process.env.METAAPI_REGION || 'london';
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/positions`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch(url, {
      headers: { 'auth-token': token, 'Accept': 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const list = await resp.json();
    const pos  = Array.isArray(list) ? list.find(p => p.id === positionId) : null;
    return pos ? (typeof pos.stopLoss === 'number' ? pos.stopLoss : null) : null;
  } catch (_) {
    return null;
  }
}

// =================================================================
// $ ESTIMATION FROM PRICE DISTANCE
// =================================================================

function estimateDollarsFromDistance(assetId, distance, lot) {
  const meta = getAssetById(assetId);
  if (!meta || !meta.pipSize || !meta.dollarPerPipPerLot) return null;
  const pips = Math.abs(distance) / meta.pipSize;
  return pips * meta.dollarPerPipPerLot * lot;
}


// ===== MetaAPI: modify position SL/TP =====
async function modifyPosition(positionId, slPrice, tpPrice, assetId) {
  const token = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region = process.env.METAAPI_REGION || 'london';
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/trade`;

  let sl = slPrice, tp = tpPrice;
  if (assetId) {
    const meta = getAssetById(assetId);
    if (meta && meta.pipSize) {
      sl = roundToPipSize(slPrice, meta.pipSize, 'nearest');
      tp = roundToPipSize(tpPrice, meta.pipSize, 'nearest');
    }
  }

  const payload = {
    actionType: 'POSITION_MODIFY',
    positionId,
    stopLoss: sl,
    takeProfit: tp,
  };
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'auth-token': token, 'Accept': 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { ok: false, error: `modify ${resp.status}: ${txt.slice(0, 200)}` };
    }
    return { ok: true, data: await resp.json() };
  } catch (e) {
    return { ok: false, error: e.name === 'AbortError' ? 'modify-timeout>8s' : e.message };
  }
}

// ===== MetaAPI: partial close =====
async function partialClose(positionId, lotToClose) {
  const token = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region = process.env.METAAPI_REGION || 'london';
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/trade`;
  const payload = {
    actionType: 'POSITION_PARTIAL',
    positionId,
    volume: lotToClose,
  };
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'auth-token': token, 'Accept': 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      return { ok: false, error: `partial ${resp.status}: ${txt.slice(0, 200)}` };
    }
    return { ok: true, data: await resp.json() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ===== Get historical closed trades from MetaAPI for the past 24h =====
async function fetchClosedTradesRecent() {
  const token = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region = process.env.METAAPI_REGION || 'london';
  const since = new Date(Date.now() - 86400000).toISOString();
  const until = new Date().toISOString();
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/history-deals/time/${since}/${until}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, { headers: { 'auth-token': token, 'Accept': 'application/json' }, signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const deals = await resp.json();
    return Array.isArray(deals) ? deals : [];
  } catch (_) {
    return [];
  }
}

// v14.1: REAL today realized P&L straight from the broker's closed deals — so
// the dashboard can never diverge from MT5 again. Sums profit+commission+swap of
// today's deals, excluding balance/credit entries (deposits).
async function getTodayRealized() {
  const token = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region = process.env.METAAPI_REGION || 'london';
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0));
  const since = start.toISOString();
  const until = now.toISOString();
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/history-deals/time/${since}/${until}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, { headers: { 'auth-token': token, 'Accept': 'application/json' }, signal: controller.signal });
    clearTimeout(timer);
    if (!resp.ok) return { ok: false, error: `deals ${resp.status}` };
    const deals = await resp.json();
    const list = Array.isArray(deals) ? deals : [];
    let realized = 0, trades = 0, wins = 0, losses = 0;
    for (const d of list) {
      if (d.type === 'DEAL_TYPE_BALANCE' || d.type === 'DEAL_TYPE_CREDIT') continue; // skip deposits
      realized += (d.profit || 0) + (d.commission || 0) + (d.swap || 0);
      if (d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT') {
        trades += 1;
        if ((d.profit || 0) > 0) wins += 1; else if ((d.profit || 0) < 0) losses += 1;
      }
    }
    return { ok: true, pnl: Math.round(realized * 100) / 100, trades, wins, losses, since, source: 'broker-deals' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// =================================================================
// POSITION STATE TRACKING
// =================================================================

async function getPositionState(positionId) {
  const r = getRedis();
  if (!r) return null;
  try {
    const raw = await r.get(POSITION_STATE_KEY(positionId)).catch(() => null);
    return safeParse(raw);
  } catch (_) {
    return null;
  }
}

async function setPositionState(positionId, state) {
  const r = getRedis();
  if (!r) return;
  try {
    await r.set(POSITION_STATE_KEY(positionId), JSON.stringify(state), { ex: 86400 * 7 });
  } catch (_) {}
}

// =================================================================
// MANAGE A SINGLE POSITION
// =================================================================

async function managePosition(position) {
  if (!isTradingEnabled()) return { id: position.id, skipped: 'trading-disabled' };

  if (!position.comment || !(
    position.comment.startsWith('QB-V12-') ||
    position.comment.startsWith('QB-V13-') ||
    position.comment.startsWith('QB-V20-')
  )) {
    return { id: position.id, skipped: 'not-managed-position' };
  }

  const asset = position.assetId || await resolveAsset(position.symbol);
  if (!asset) return { id: position.id, error: 'cannot resolve asset' };

  const isLong = position.type === 'POSITION_TYPE_BUY' || position.direction === 'LONG';
  const direction = isLong ? 'LONG' : 'SHORT';

  const pendingList = await getPendingSetups(asset);

  let matchedPending = pendingList.find((p) =>
    p.positionId && p.positionId === position.id &&
    (p.status === 'placed' || p.status === 'filled')
  );

  if (!matchedPending) {
    // Candidate setups for THIS asset: placed/filled, same direction, TPs on the
    // correct side of the ACTUAL fill, and not already linked to a different
    // position. Entry-price proximity is NOT required — market-order slippage
    // routinely moves the fill a few points off the plan (e.g. gold planned 4183,
    // filled 4180.70 = 2.30 off, which used to exceed the 2.0 tolerance and orphan
    // the trade so it was never managed). Only one position per asset is allowed,
    // so an asset+direction match is unambiguous.
    const entry = position.openPrice;
    const candidates = pendingList.filter((p) => {
      if (p.status !== 'placed' && p.status !== 'filled') return false;
      if (p.positionId && p.positionId !== position.id) return false; // belongs to another position
      if (!p.setup || p.setup.direction !== direction) return false;
      const tps = p.tpLevels || [];
      if (tps.length === 0) return false;
      // Use some() not every() — large slippage (common on BTC/crypto) can push the
      // actual fill past a tight TP1, making it appear on the wrong side and falsely
      // rejecting the candidate. Requiring at least one reachable TP is sufficient;
      // the direction check above already rules out opposite-direction confusion.
      return tps.some((tp) => (isLong ? tp.price > entry : tp.price < entry));
    });

    if (candidates.length === 1) {
      matchedPending = candidates[0];
    } else if (candidates.length > 1) {
      // tie-break by the setup whose planned entry is closest to the actual fill
      matchedPending = candidates.reduce((best, p) =>
        Math.abs(p.plannedEntry - entry) < Math.abs(best.plannedEntry - entry) ? p : best
      );
    }
  }

  if (matchedPending && matchedPending.status === 'placed') {
    // TIME TO FILL — the only thing that separates a live retest from a stale one.
    //
    // A limit that fills in MINUTES is a break-and-retest: the level is still the
    // level and the setup is intact. One that fills HOURS later is an order resting
    // against a level that stopped being the opening range long ago. Distance from
    // price cannot tell those apart; only the clock can.
    //
    // M, G and U are already bounded by their order windows (210 / 150 / 90 min),
    // so they physically cannot go stale. H is not: nyOrderMins = 0 means its limit
    // rests until the daily roll, up to ~7 hours. H is therefore the only signal
    // where a stale fill is possible, and this turns that from an argument into a
    // measurable distribution.
    //
    // Market fills land here too, with waitSec ~0 — which is what makes the
    // market-vs-limit split readable from the same field.
    const _placedAt = matchedPending.createdAt || null;
    const _waitSec  = _placedAt ? Math.max(0, Math.round((Date.now() - _placedAt) / 1000)) : null;
    const _planned  = typeof matchedPending.plannedEntry === 'number' ? matchedPending.plannedEntry : null;
    const _fillDelta = (_planned != null && typeof position.openPrice === 'number')
      ? +(position.openPrice - _planned).toFixed(5) : null;
    await updatePendingSetup(asset, matchedPending.id, {
      status: 'filled',
      filledAt: Date.now(),
      actualEntry: position.openPrice,
      positionId: position.id,
      waitSec: _waitSec,
    });
    // Logging only — never let a telemetry failure interfere with managing a
    // position that is now open and carrying real risk.
    try {
      await logActivity({
        type: 'order-filled', asset,
        template: matchedPending.setup ? matchedPending.setup.template : null,
        direction, comment: matchedPending.comment || null,
        execKind: matchedPending.execKind || null,
        entryType: matchedPending.entryType || null,
        waitSec: _waitSec,
        waitMin: _waitSec != null ? +(_waitSec / 60).toFixed(1) : null,
        plannedEntry: _planned, actualEntry: position.openPrice,
        fillDelta: _fillDelta,
        positionId: position.id,
      });
    } catch (_) {}
    await pushCommentary(asset, 'fill',
      `Order filled: ${direction} ${position.volume} lot @ ${position.openPrice.toFixed(position.openPrice > 100 ? 2 : 5)}`);
  }

  if (!matchedPending) {
    return { id: position.id, error: 'no matching pending setup found', positionId: position.id };
  }

  // Session-expiry notification — Telegram only, never a broker action.
  // Fires once per trade when the trade is still open past its session close time.
  if (matchedPending.sessionClosesAt && Date.now() > matchedPending.sessionClosesAt) {
    try {
      const r2 = getRedis();
      const expiredFlag = `v17:session-expired-notified:${position.id}`;
      const alreadySent = r2 ? await r2.get(expiredFlag).catch(() => null) : '1';
      if (!alreadySent) {
        const minsExpired = Math.round((Date.now() - matchedPending.sessionClosesAt) / 60000);
        await notifySessionExpired({
          asset:       asset,
          template:    matchedPending.setup?.template,
          direction:   direction,
          positionId:  position.id,
          entry:       position.openPrice,
          minsExpired,
          sessionName: matchedPending.killZoneName || matchedPending.setup?.session || 'session',
        });
        if (r2) await r2.set(expiredFlag, '1', { ex: 7 * 24 * 3600 }).catch(() => {});
      }
    } catch (_) {}
  }

  let state = await getPositionState(position.id);
  if (!state) {
    state = {
      positionId: position.id,
      asset,
      direction,
      originalLot: position.volume,
      entry: position.openPrice,
      pendingId: matchedPending.id,
      dedupeKey: matchedPending.dedupeKey || null,
      tpsHit: [],
      slMoves: [],
      partialCloses: [],
      createdAt: Date.now(),
    };
    await setPositionState(position.id, state);

    // C2 OCO: first time we see this position — cancel the other pending leg
    if (state.dedupeKey) {
      try {
        const _rOco = getRedis();
        if (_rOco) {
          const _ocoRaw = await _rOco.get(`v20:oco:dk:${state.dedupeKey}`).catch(() => null);
          if (_ocoRaw) {
            const _oco = safeParse(_ocoRaw);
            if (_oco && _oco.status === 'armed') {
              const _isFade  = (position.comment || '').includes('-OCO-F');
              const _cancelId = _isFade ? _oco.primaryOrderId : _oco.fadeOrderId;
              if (_cancelId) {
                const { cancelBrokerOrder } = require('./watcher');
                const _cxlResult = await cancelBrokerOrder(_cancelId).catch((e) => ({ ok: false, error: e?.message }));
                if (!_cxlResult.ok) {
                  console.error(`[OCO] cancel failed orderId=${_cancelId}: ${_cxlResult.error} — both legs may be open`);
                  try {
                    await notifyOCOFailed({ orderId: _cancelId, error: _cxlResult.error }).catch(() => {});
                  } catch (_) {}
                }
                await _rOco.set(`v20:oco:dk:${state.dedupeKey}`,
                  JSON.stringify({ ..._oco, status: _cxlResult.ok ? 'settled' : 'cancel-failed', settledAt: Date.now() }),
                  { ex: 86400 }).catch(() => {});
              }
            }
          }
        }
      } catch (_ocoErr) {}
    }
  }

  const tpLevels = matchedPending.tpLevels || [];
  // v14: the broker TP sits here; SL ratchets toward earlier TPs but the broker
  // TP must stay parked at the final target on every modify (null would clear it).
  // Ratchet mode parks NO take-profit at all: the position is uncapped and
  // exits only when the ratcheting stop catches it. modifyPosition receives
  // null, which clears any TP the order was placed with.
  const _qbSettings = await getTradeSettings();
  const RATCHET_MODE = _qbSettings.exitMode === 'ratchet';
  // TP1 MODE: the broker TP parks on the FIRST target instead of the last, so
  // the position closes at TP1 and never rides to TP3. The SL cascade below is
  // then inert by construction - there is no rung above the exit to cascade to.
  const TP1_MODE = _qbSettings.exitMode === 'tp1';
  // ─── HIS STAIRCASE ────────────────────────────────────────────────────────
  // Clearing rung n parks the stop at rung (n - stairGive); rung stairFinal
  // closes the position. Everything is measured in RUNG units from the ORB
  // structural level, which is recoverable from the TPs the Pine already
  // sends: they arrive equally spaced, so one rung is (tp2 - tp1) and the
  // level sits one rung below tp1.
  //
  // ★ WHY rung stairFinal IS COMPUTED AND NOT READ. The Pine sends tp1/tp2/tp3
  // only, and his spec closes at TP4. Parking the exit on tp3 instead would
  // silently trade a DIFFERENT engine - one rung shallower than the one that
  // was backtested - so the final rung is derived from the spacing rather
  // than taken from the last element of tpLevels.
  // ★★ TWO GUARDS, AND THEY ARE NOT DECORATION. Only the SPECIALIST signals
  // send his grid. Read off the live Pine (qb-gold-specialist.pine ~1005):
  //     tp_n = ORB level ± range x c2TpMult x n,  c2TpMult = 0.75
  // so tp2-tp1 is one rung and tp1 minus one rung IS the ORB level - exactly
  // his geometry. The LEGACY templates in the same file (~671) instead send
  //     tp1 = entry ± slDist x (0.75 or 1.0),  tp2 = 2R,  tp3 = 3R
  // where the same arithmetic recovers the ENTRY, not the ORB level, and at
  // tp1Mult 0.75 the three targets are not even equally spaced (1.25R then
  // 1.00R). Running the staircase on those would park the stop and the final
  // TP at prices his spec never names, silently trading a different engine.
  //
  // So: specialist-only, AND the grid must be a true arithmetic progression.
  // Either check failing falls back to the previous behaviour rather than
  // guessing, and says so in the actions list.
  const STAIR_MODE = _qbSettings.exitMode === 'staircase';
  // One rung, in ORB-RANGE units. This mirrors `c2TpMult` in the live
  // qb-gold-specialist.pine (tp_n = level ± range × c2TpMult × n) and is the
  // ONLY way to recover the opening range from the grid the Pine sends:
  // range = _stairStep / STAIR_RUNG_STEP. If c2TpMult ever changes in the
  // Pine this constant must change with it, or stairArm silently measures in
  // the wrong unit.
  const STAIR_RUNG_STEP = 0.75;
  const _stairSpecialist = !!(matchedPending?.setup
    && SPECIALIST_SIGNALS.includes(matchedPending.setup.template));
  const _stairStep = tpLevels.length >= 2
    ? Math.abs(tpLevels[1].price - tpLevels[0].price) : 0;
  const _stairEven = tpLevels.length >= 3 && _stairStep > 0
    ? Math.abs(Math.abs(tpLevels[2].price - tpLevels[1].price) - _stairStep)
      < _stairStep * 0.02
    : tpLevels.length === 2 && _stairStep > 0;
  const _stairLevel = (_stairStep > 0)
    ? (isLong ? tpLevels[0].price - _stairStep : tpLevels[0].price + _stairStep)
    : null;
  const _stairOK = STAIR_MODE && _stairStep > 0 && _stairLevel != null
    && _stairSpecialist && _stairEven;
  const _stairFinalPrice = _stairOK
    ? (isLong
        ? _stairLevel + _qbSettings.stairFinal * _stairStep
        : _stairLevel - _qbSettings.stairFinal * _stairStep)
    : null;
  // ─── THE ONE-SHOT ────────────────────────────────────────────────────────
  // Stage 1 cuts the risk early, the lock fires ONCE and is then frozen, a
  // third is banked at tp1, and NO take-profit is ever placed - the runner
  // is uncapped and exits on the frozen stop or the clock. Same two guards
  // as the staircase: only the SPECIALIST grid encodes the ORB range the
  // banked leg needs, and the grid must be a true arithmetic progression.
  const ONESHOT_MODE = _qbSettings.exitMode === 'oneshot';
  const _osOK = ONESHOT_MODE && _stairSpecialist && _stairEven
    && _stairStep > 0 && _stairLevel != null;
  // Sigma is fetched ONLY in one-shot mode, and a failure degrades to
  // "leave the stop where it is" rather than guessing a distance. Sizing a
  // live stop off a fallback number nobody measured is worse than not
  // moving it at all.
  let _osSigma = null, _osSigmaErr = null;
  if (_osOK) {
    try {
      const _s = await hourSigma(asset);
      if (_s && isFinite(_s.sigma) && _s.sigma > 0) _osSigma = _s.sigma;
      else _osSigmaErr = (_s && _s.error) || 'no sigma';
    } catch (e) { _osSigmaErr = `sigma threw: ${e && e.message}`; }
  }

  // --- THE DOLLAR LADDER: SETUP ------------------------------------------
  // HIS DESIGN, 2026-11-27: a rung every dladStep dollars of floating profit,
  // the stop parked at dladLock on rung 1 and (n-1)*step + lock on rung n, the
  // whole position closed at dladFinal.
  //
  // * IT NEEDS NOTHING FROM THE SIGNAL. The staircase must recover the ORB
  // range from the specialist TP grid and the one-shot must fetch an hourly
  // sigma; each degrades when its input is missing. This measures in DOLLARS,
  // which the position itself carries exactly:
  //     $ = (price - entry) x dir x volume x contractSize
  // so there is no grid check and no sigma fetch that can fail. The registry
  // carries contractSize per symbol (gold 100), so it is exact for any asset.
  //
  // _dladEntry is the ONE source of truth for the fill in this engine - the
  // rung prices and the final target must not be able to disagree about where
  // zero is.
  const DLAD_MODE = _qbSettings.exitMode === 'dladder';
  const _dladEntry = position.openPrice;
  // getAssetById is called again here rather than reusing `assetMeta`, which
  // is declared further down: the broker take-profit is resolved on the very
  // next line and must not reference a binding that does not exist yet.
  const _dladMeta = getAssetById(asset);
  const _dladUsdPerPrice = (position.volume || 0)
    * ((_dladMeta && _dladMeta.contractSize) || 0);
  const _dladOK = DLAD_MODE && _dladUsdPerPrice > 0
    && typeof _dladEntry === 'number' && isFinite(_dladEntry);
  // dladFinal 0 means NO target, which the measurements support: at lock $900
  // a $3,000 cap scores +27.44 R, no cap +26.48 and his $5,000 +25.93 - and in
  // 4.4 years not one trade ever climbed past rung 4, so $5,000 never fired.
  const _dladFinalPrice = (_dladOK && _qbSettings.dladFinal > 0)
    ? (isLong
        ? _dladEntry + _qbSettings.dladFinal / _dladUsdPerPrice
        : _dladEntry - _qbSettings.dladFinal / _dladUsdPerPrice)
    : null;

  // ★★★ 2026-12-17: THE PINE TP GRID MUST NOT CLOSE A LADDER TRADE.
  // TP3 sits range x (3 x c2TpMult - c2MinBreakStr) = range x 1.99 from a
  // break-trigger entry, which on a $5.5 Frankfurt/London opening range is
  // ~$11 of move = ~$770 at 0.70 lot - against a dladFinal of $5,000. Letting
  // TP3 set `finalTouched` therefore shuts the trade at roughly 15% of the
  // target he chose. That is precisely the defect the staircase is already
  // protected from at the `finalIdx` guard below ("quietly trade a shallower
  // engine than the one he chose"), and it is the direct cause of the one
  // complaint the $900 ladder study could not explain: it solved his small
  // wins but "does NOT make bigger wins" and its best trade was CAPPED. The
  // cap was never the ladder - it was the Pine TP3 backstop closing the
  // position before rung 1 ($2,000) could even arm.
  // ⚠ CONDITIONAL ON THE LADDER HAVING A FINAL OF ITS OWN. At dladFinal 0
  // there is no broker target at all, so the TP3 backstop stays ON as the
  // only close besides the climbing rung stop - removing it there would leave
  // a runaway winner with no exit, the hazard the one-shot needs a time exit
  // for. The ladder's rung stop does climb, so this is a backstop, not the
  // engine.
  const _dladOwnsFinal = _dladOK && _dladFinalPrice != null;

  const _tpIdx = TP1_MODE ? 0 : tpLevels.length - 1;
  const finalTPPrice = (RATCHET_MODE || _osOK)
    ? null
    : _dladOK
      ? _dladFinalPrice
      : _stairOK
        ? _stairFinalPrice
        : (tpLevels.length ? tpLevels[_tpIdx].price : null);
  if (tpLevels.length === 0) {
    return { id: position.id, error: 'no TP levels in pending setup' };
  }

  // v14.1: derive a RELIABLE current price + the favorable EXTREME since open.
  // TP-touch detection uses the favorable extreme reached SINCE the position
  // opened. CRITICAL: we build that extreme FORWARD from the entry using only
  // current price data — never a historical candle window. Reading history (even
  // a time-sliced one) let pre-fill price action — e.g. where price sat while a
  // limit waited to fill — masquerade as TPs already hit, force-closing brand-new
  // trades on their first tick. Seeding at the entry and only ever ratcheting
  // forward makes this immune to fill timing, late limit fills, and anchor drift.
  const assetMeta = getAssetById(asset);
  let livePrice = (isFinite(position.currentPrice) && position.currentPrice > 0) ? position.currentPrice : null;
  let lastWick = null;
  // advWick is the OPPOSITE wick of the same in-progress candle. lastWick feeds
  // the favourable extreme (TP detection); advWick feeds the adverse one (MAE).
  // Sampling MAE from livePrice alone would miss every intra-minute spike, and
  // MAE is the metric every A+ finding in the research rests on.
  let advWick = null;
  try {
    const cr = await fetchCandles(asset, '1m', 2); // only the current poll window
    const cs = (cr && cr.candles) || [];
    const last = cs[cs.length - 1];
    if (last) {
      if (livePrice == null && isFinite(last.close)) livePrice = last.close;
      lastWick = isLong ? last.high : last.low; // the in-progress candle's wick only
      advWick  = isLong ? last.low  : last.high;
    }
  } catch (_) {}
  if (livePrice == null) livePrice = position.openPrice;

  // priorExtreme seeds at the entry on the first tick and only moves forward in
  // the favorable direction thereafter — it can never reach back to pre-fill lows.
  const priorExtreme = (typeof state.extreme === 'number' && isFinite(state.extreme)) ? state.extreme : state.entry;
  const extreme = isLong
    ? Math.max(priorExtreme, livePrice, lastWick != null ? lastWick : -Infinity)
    : Math.min(priorExtreme, livePrice, lastWick != null ? lastWick :  Infinity);
  state.extreme = extreme;

  // MAE — the exact mirror of the block above, ratcheting in the ADVERSE
  // direction instead. Seeds at the entry and only ever moves against you, so
  // like state.extreme it is immune to fill timing and pre-fill price action.
  // Read at close by buildLedgerRecord to give every live trade the same
  // maximum-adverse-excursion figure the Pine tables use.
  const priorWorst = (typeof state.worst === 'number' && isFinite(state.worst)) ? state.worst : state.entry;
  state.worst = isLong
    ? Math.min(priorWorst, livePrice, advWick != null ? advWick :  Infinity)
    : Math.max(priorWorst, livePrice, advWick != null ? advWick : -Infinity);

  const currentPrice = livePrice;   // used by the trailing block below
  const actions = [];

  const initialSLForR = Math.abs(state.entry - matchedPending.slPrice) || 1;
  // Which rung counts as FINAL - the one that closes the position. In TP1 mode
  // that is index 0, so the backstop close and the broker TP agree.
  const finalIdx = _tpIdx;

  // Trade style: ORB template → scalp (target TP1, exit ≤30min, lock to break-even after TP1).
  // All other templates → day (ride to TP2/TP3, lock SL at TP price after each rung).
  const isScalp = matchedPending.setup?.template === 'orb' || matchedPending.setup?.style === 'scalp';

  // Hoisted here so the TP-detection Telegram can reference stopBuffer.
  const pipSz      = (assetMeta && assetMeta.pipSize) || (currentPrice > 100 ? 0.01 : 0.0001);
  // Proportional buffer: 25% of SL, floored at 2 pips, capped at 8 pips.
  // Replaces the old flat 8-pip floor that blocked ratcheting on tight-stop trades
  // (orb-pro 10-pip SL: old buffer = 8 pip, new = 2.4 pip; 20-pip SL: 4.9 pip; 32-pip+ = 8 pip).
  const stopBuffer = Math.min(Math.max(initialSLForR * 0.25, pipSz * 2), pipSz * 8);

  // ─── TP TOUCH DETECTION (wick-aware, CONFIRMED) ──────────────────
  // A TP counts as hit only when price trades a confirmation buffer BEYOND it.
  // Scalp (ORB): 1% of SL — fast confirmation, near-zero spread noise for tight setups.
  // Day (reaction-ifvg, am-ifvg, etc.): 3% of SL — enough to filter spread on larger moves.
  const confirmBuffer = initialSLForR * (matchedPending.tpConfirmR || (isScalp ? 0.01 : 0.03));
  let finalTouched = false;
  for (let i = 0; i < tpLevels.length && i < 3; i++) {
    const tpName = `TP${i + 1}`;
    const tpPrice = tpLevels[i].price;
    const tpOnProfitSide = isLong ? tpPrice > state.entry : tpPrice < state.entry;
    if (!tpOnProfitSide) continue;

    const confirmed = isLong ? extreme >= tpPrice + confirmBuffer : extreme <= tpPrice - confirmBuffer;
    if (!confirmed) continue;

    // In STAIRCASE mode tp1/tp2/tp3 are ALL rungs, never the close — the
    // close sits on the computed rung stairFinal below. Letting tp3 set
    // finalTouched here would shut the trade one rung early and quietly
    // trade a shallower engine than the one he chose. The DOLLAR LADDER has
    // the same property and a far wider final (see _dladOwnsFinal above):
    // TP3 lands at ~$770 against its $5,000 target.
    if (i === finalIdx && !_stairOK && !_osOK && !_dladOwnsFinal) { finalTouched = true; continue; }

    if (!state.tpsHit.includes(tpName)) {
      state.tpsHit.push(tpName);
      actions.push({ action: 'tp-hit', tpName, tpPrice });
      // Use the pre-stored rMultiple (computed from planned entry at signal time).
      // This matches the order-placed notification and stays correct even when
      // the actual fill has slippage vs the planned entry.
      const rMult = tpLevels[i].rMultiple ?? (Math.abs(tpPrice - state.entry) / initialSLForR);
      await pushCommentary(asset, 'tp-hit',
        `${tpName} confirmed @ ${tpPrice.toFixed(tpPrice > 100 ? 2 : 5)} (${rMult.toFixed(1)}R)`);
      // TP-hit Telegram: fires at detection, BEFORE and SEPARATE FROM the lock attempt.
      // Ensures the user is always notified even when the ratchet can't lock immediately
      // (e.g. price bounced back within the stop-buffer window).
      try {
        // Suppressed in card mode: the live card shows the deepest level
        // price has reached, so a message per level is pure duplication.
        if (_qbSettings.tgMode !== 'card') {
          await notifySpecialistTPConfirmed({ positionId: position.id, asset, direction, tpName, tpPrice, rMult });
        }
      } catch (_) {}
    }
  }

  // ─── FINAL TP backstop close ─────────────────────────────────────
  const finalName = `TP${finalIdx + 1}`;
  // In ratchet mode the last TP is just another rung — never a close. Same for
  // the dollar ladder whenever it carries its own final: the broker already
  // holds dladFinal as the take-profit, so this backstop would only ever fire
  // EARLY, at the Pine TP3 distance.
  if (!RATCHET_MODE && !_osOK && !_dladOwnsFinal && finalTouched && !state.tpsHit.includes(finalName)) {
    const tpPrice = tpLevels[finalIdx].price;
    const closeResult = await partialClose(position.id, position.volume);
    if (closeResult.ok) {
      state.tpsHit.push(finalName);
      state.partialCloses.push({ tpName: finalName, lotClosed: position.volume, atPrice: tpPrice, ts: Date.now() });
      actions.push({ action: 'final-tp-close', tpName: finalName, ok: true });
      await pushCommentary(asset, 'tp-hit',
        `${finalName} (final) hit @ ${tpPrice.toFixed(tpPrice > 100 ? 2 : 5)} — closed full ${position.volume} lot`);
    } else {
      actions.push({ action: 'final-tp-close', tpName: finalName, error: closeResult.error });
    }
    await setPositionState(position.id, state);
  }

  // ─── ONE-SHOT: the best CLOSE, and the banked third ──────────────────────
  // ★ CLOSES, NOT THE EXTREME. Measured: arming off state.extreme takes the
  // breach rate at 4% risk from 0.0% to 38.0%. Only bars that have actually
  // CLOSED count, and only bars at or after the fill bar. The high-water
  // lives in state, so a missed cron tick costs nothing as long as the next
  // fetch still covers the gap - 60 bars is 15 hours of cover.
  // ★ THE STAIRCASE ALSO ARMS ON THE BAR CLOSE, not the extreme.
  // It was reading `extreme`, which fires a rung on a bar that merely WICKS
  // through it. Measured on 4.4yr: arming the staircase off the extreme gives
  // totR +6.83 / R/DD 1.70, against +17.14 / 3.33 off the close - the live
  // engine was the 2.5x WORSE variant of the one that was backtested. It also
  // matters for his rule "don't move it at all until it hit tp1": the close
  // arms LATER than a wick, so this moves the stop less eagerly, not more.
  if ((_osOK && _osSigma) || _stairOK || _dladOK) {
    try {
      const _BAR = 15 * 60 * 1000;
      const _cr = await fetchCandles(asset, '15m', 60);
      const _cs = (_cr && _cr.candles) || [];
      const _now = Date.now();
      const _fill = state.createdAt || _now;
      let _bc = (typeof state.osBestClose === 'number' && isFinite(state.osBestClose))
        ? state.osBestClose : null;
      let _bts = state.osBestCloseTs || 0;
      for (const c of _cs) {
        const t = new Date(c.time).getTime();
        if (!isFinite(t)) continue;
        if (t + _BAR > _now) continue;        // still forming
        if (t + _BAR <= _fill) continue;      // closed before the fill
        if (t <= _bts) continue;              // already folded in
        const cl = Number(c.close);
        if (!isFinite(cl)) continue;
        _bc = _bc == null ? cl : (isLong ? Math.max(_bc, cl) : Math.min(_bc, cl));
        if (t > _bts) _bts = t;
      }
      if (_bc != null) {
        state.osBestClose = _bc;
        state.osBestCloseTs = _bts;
      }
    } catch (_) {}

    // THE BANKED THIRD, at tp1 = ORB level + 0.75 x range = tpLevels[0].
    // Fires on the same CONFIRMED touch the TP detector uses, so it is a
    // touch price has genuinely traded through, not a wick.
    // ONE-SHOT ONLY — the staircase shares the close tracker above but banks
    // nothing, so this must stay gated on _osOK or switching to the staircase
    // would start closing a third of every position.
    const _pp = _osOK ? _qbSettings.osPartPct : 0;
    if (_pp > 0 && !state.osPartDone && state.tpsHit.includes('TP1')) {
      // 0.01 is the gold lot step. Both legs must clear it or the broker
      // rejects the order and the position is left in an odd state.
      const _lot = Math.round(position.volume * _pp * 100) / 100;
      const _rest = Math.round((position.volume - _lot) * 100) / 100;
      if (_lot >= 0.01 && _rest >= 0.01) {
        const _pc = await partialClose(position.id, _lot);
        if (_pc.ok) {
          state.osPartDone = true;
          state.partialCloses.push({
            tpName: 'TP1-bank', lotClosed: _lot,
            atPrice: tpLevels[0].price, ts: Date.now(),
          });
          actions.push({ action: 'oneshot-bank', lot: _lot, ok: true });
          await pushCommentary(asset, 'tp-hit',
            `ONE-SHOT banked ${(_pp * 100).toFixed(0)}% (${_lot} lot) at tp1 `
            + `${tpLevels[0].price.toFixed(2)} — ${_rest} lot runs on`);
          try {
            await notifyOneShotEvent({
              positionId: position.id, asset, direction, kind: 'bank',
              price: tpLevels[0].price, lot: _lot, rest: _rest,
            });
          } catch (_) {}
          await setPositionState(position.id, state);
        } else {
          actions.push({ action: 'oneshot-bank', error: _pc.error });
        }
      } else {
        // too small to split - say so instead of silently running full size
        state.osPartDone = true;
        actions.push({ action: 'oneshot-bank', skipped: 'lot step',
                       lot: _lot, rest: _rest });
        await setPositionState(position.id, state);
      }
    }
  }

  // ─── STAIRCASE: the rung high-water, and the rung-stairFinal close ───────
  // Reach is measured from the ORB LEVEL in rung units and kept as a
  // HIGH-WATER mark, so a spike that clears a rung and retraces keeps the
  // rung it earned. This is computed here, above the SL section, because the
  // close check and the stop both need it.
  let _stairReach = null;
  // ★★ FIX 2, 2026-11-17 — THE ARM. The rungs are anchored on the ORB LEVEL
  // but a MARKET fill lands PAST it (1.891 rungs past it on 16 Nov), so rung 1
  // was already cleared when the position opened and the stop jumped to rung
  // 0.5 on the first managed tick: a 59.6-pt stop became a 7.1-pt stop before
  // the trade had done anything, on a market whose median opening range is
  // 5.39 pts. Measured over 4.4 yr at 4% risk that setting is WORSE THAN
  // HAVING NO STAIRCASE AT ALL ($13/trade against $246), and 20 of 20
  // coin-flip arm times beat it. stairArm is the excursion FROM THE FILL, in
  // ORB-RANGE units, required before ANY stop move.
  //   1.25 is DERIVED, not ranked: stop = cleared - stairGive >= fill +
  //   stairArm - 1.5 rungs, so any arm above 1.125 ranges makes the first
  //   stop move a guaranteed profit lock - his own "never move the SL to a
  //   loss" rule, enforced by arithmetic instead of a second guard.
  // ⚠ The exact value is NOT established (arm 2.00 vs 1.00 is t=+1.71 and the
  // best-scoring cell sits inside the coin-flip distribution), so this is a
  // delay chosen on principle. Do not tune it off a sweep. [[staircase-arm-leak]]
  let _stairArmed = false;
  if (_stairOK) {
    // ★ FROM THE BAR CLOSE, NOT THE EXTREME. See the tracker above: the wick
    // version measures 2.5x worse and arms a rung on a bar that only poked
    // through it. Falls back to the extreme ONLY while no 15m bar has closed
    // since the fill, so a brand-new trade is not left unmanaged.
    const _ref = (typeof state.osBestClose === 'number'
      && isFinite(state.osBestClose)) ? state.osBestClose : extreme;
    const r = isLong
      ? (_ref - _stairLevel) / _stairStep
      : (_stairLevel - _ref) / _stairStep;
    state.maxReach = Math.max(state.maxReach || 0, r);
    _stairReach = state.maxReach;

    // The arm, off the SAME reference the rungs use, so the two can never
    // disagree about where price has been. One ORB range is _stairStep /
    // rungStep (0.75), which is how the range is recovered from the grid the
    // Pine sent. Latched in state: once armed it stays armed, exactly as the
    // rung high-water does.
    // * PER-SIGNAL ARM, 2026-11-27. FRB arms LATER (2.00 ranges), NYORB
    // EARLIER (0.50); LORB and SYD stay on the global. That pair took the
    // 4.4-yr book from +20.53 R / maxDD 6.73 / R/DD 3.05 to +31.04 R /
    // maxDD 5.17 / R/DD 6.01, and is the only config found that raised big
    // wins AND cut big losses instead of trading one for the other.
    //
    // ! SCOPED BY TEMPLATE, NOT BY ZONE. sp500-specialist uses the SAME
    // zoneType keys ('FRB', 'NYORB') and was never measured for this, so
    // keying on zoneType alone would silently re-arm the S&P engine off a
    // gold study. Any other template, or a missing/unknown zone, falls back
    // to the global stairArm - so this can only ever change gold.
    const _armZone = (matchedPending?.setup?.template === 'gold-specialist')
      ? matchedPending.setup.zoneType : null;
    const _armRanges = (_armZone && _qbSettings.stairArmZone
      && typeof _qbSettings.stairArmZone[_armZone] === 'number')
      ? _qbSettings.stairArmZone[_armZone]
      : _qbSettings.stairArm;
    const _armDist = _armRanges * (_stairStep / STAIR_RUNG_STEP);
    const _gain = isLong ? (_ref - state.entry) : (state.entry - _ref);
    if (_gain >= _armDist) state.stairArmed = true;
    _stairArmed = !!state.stairArmed;

    // Rung advance notifications. tpsHit already covers rungs 1-3 via the
    // detection loop; this covers rung 4 and beyond, which the Pine never
    // sent, so he still hears about the rung that closes the trade.
    // ★ 2026-11-27: THIS MESSAGE USED TO LIE WHILE UNARMED. It fired on the
    // rung high-water alone and said "stop goes to rung X", but the actual
    // stop move further down is gated on _stairArmed - so on an unarmed trade
    // nothing moved and he was told it had. The per-signal arm makes that
    // WORSE, not better: FRB now arms at 2.00 ranges, so a trade can clear
    // several rungs before anything touches the stop.
    //
    // TWO SEPARATE LATCHES, not one. If the unarmed notice reused
    // stairRungAnnounced, then arming later would find the rung already
    // announced and stay silent - and the stop actually moving is the one
    // event he most needs to hear. stairRungWaiting tracks what he has been
    // told about while parked; stairRungAnnounced still tracks real moves.
    const cleared = Math.floor(_stairReach);
    const _armHave = (_stairStep > 0)
      ? _gain / (_stairStep / STAIR_RUNG_STEP) : 0;
    const _rungNotify = async (armed) => {
      actions.push({ action: armed ? 'stair-rung' : 'stair-rung-waiting',
                     rung: cleared, armed });
      await pushCommentary(asset, 'tp-hit', armed
        ? `STAIRCASE rung ${cleared} cleared — stop goes to rung `
          + `${(cleared - _qbSettings.stairGive).toFixed(2)}`
        : `STAIRCASE rung ${cleared} reached — stop NOT moved; the arm needs `
          + `${_armRanges.toFixed(2)}× the ORB range from the fill and the trade `
          + `is at ${_armHave.toFixed(2)}×`);
      // Suppressed in card mode: the card carries the rung AND whether the
      // stop actually moved, which is exactly what these two messages said.
      if (_qbSettings.tgMode !== 'card') {
        try {
          await notifyStaircaseRung({
            positionId: position.id, asset, direction, rung: cleared,
            slRung: cleared - _qbSettings.stairGive,
            finalRung: _qbSettings.stairFinal,
            armed, needRanges: _armRanges, haveRanges: _armHave,
          });
        } catch (_) {}
      }
      await setPositionState(position.id, state);
    };
    if (cleared >= 1 && _stairArmed
        && cleared > (state.stairRungAnnounced || 0)) {
      state.stairRungAnnounced = cleared;
      await _rungNotify(true);
    } else if (cleared >= 1 && !_stairArmed
               && cleared > (state.stairRungWaiting || 0)) {
      state.stairRungWaiting = cleared;
      await _rungNotify(false);
    }

    // The close. His TP4 is also parked as the broker TP at placement, so
    // this is a BACKSTOP for the case where the broker TP did not fill
    // (cleared intrabar, gapped, or the order was modified without it).
    if (_stairReach >= _qbSettings.stairFinal
        && !state.tpsHit.includes('STAIR-FINAL')) {
      const closeResult = await partialClose(position.id, position.volume);
      if (closeResult.ok) {
        state.tpsHit.push('STAIR-FINAL');
        state.partialCloses.push({
          tpName: `rung${_qbSettings.stairFinal}`, lotClosed: position.volume,
          atPrice: _stairFinalPrice, ts: Date.now(),
        });
        actions.push({ action: 'stair-final-close', rung: _qbSettings.stairFinal, ok: true });
        await pushCommentary(asset, 'tp-hit',
          `STAIRCASE rung ${_qbSettings.stairFinal} (final) reached — `
          + `closed full ${position.volume} lot`);
      } else {
        actions.push({ action: 'stair-final-close', error: closeResult.error });
      }
      await setPositionState(position.id, state);
    }
  }

  // ─── THE DOLLAR LADDER: THE PEAK, AND THE FINAL TARGET ───────────────
  // * THE PEAK IS A BAR CLOSE, NOT A WICK. Measured over 4.4 years:
  // close-triggered +25.93 R against intrabar-touch +18.74 R. "If price
  // reaches 1000$" literally means a touch, but a wick arms a rung that the
  // bar then gives back - the same lesson as the arm-on-bar-1 bug. dladTouch
  // switches to the touch reading for anyone who wants it; it is measurably
  // worse and ships OFF.
  // The peak is a HIGH-WATER in state, so a retrace can never un-lock a rung
  // that has already been cleared.
  let _dladRung = 0, _dladLockUsd = 0;
  if (_dladOK) {
    const _dref = _qbSettings.dladTouch
      ? extreme
      : ((typeof state.osBestClose === 'number' && isFinite(state.osBestClose))
          ? state.osBestClose : extreme);
    const _dpeak = (isLong ? (_dref - _dladEntry) : (_dladEntry - _dref))
      * _dladUsdPerPrice;
    state.dladPeakUsd = Math.max(state.dladPeakUsd || 0, _dpeak);
    // EPS: a peak that lands EXACTLY on a rung computes a hair under it.
    // (ref - entry) * usdPerPrice subtracts two numbers near 4,000, so a
    // true +$1,000.00 came out $999.9999999999909 and Math.floor returned
    // rung 0 - the stop would NOT have locked on a trade sitting precisely
    // at the rung. Caught by _staircase.test.js, and it matters: 27 Nov
    // peaked at about $1,000 exactly. 1e-9 RELATIVE is ~1e-6 dollars at a
    // $1,000 step, a thousand times the observed float noise and
    // economically nothing. g15.py uses the identical epsilon so the
    // backtest and production cannot disagree about where a rung is.
    const DLAD_EPS = 1e-9;
    _dladRung = Math.floor(
      state.dladPeakUsd / _qbSettings.dladStep + DLAD_EPS);
    if (_dladRung >= 1) {
      _dladLockUsd = (_dladRung - 1) * _qbSettings.dladStep
        + _qbSettings.dladLock;
      state.dladRung = Math.max(state.dladRung || 0, _dladRung);
    }

    // The close. _dladFinalPrice is parked as the broker take-profit on every
    // modify, so this is a BACKSTOP for the case where that order did not
    // fill: a gap through it, or a modify that failed. Measured on the LIVE
    // price, not the peak, because a target is a price that must still be
    // available to trade at.
    if (_qbSettings.dladFinal > 0 && !state.tpsHit.includes('DLAD-FINAL')) {
      const _dnow = (isLong ? (currentPrice - _dladEntry)
                            : (_dladEntry - currentPrice)) * _dladUsdPerPrice;
      if (_dnow >= _qbSettings.dladFinal) {
        const closeResult = await partialClose(position.id, position.volume);
        if (closeResult.ok) {
          state.tpsHit.push('DLAD-FINAL');
          state.partialCloses.push({
            tpName: `dlad-final@$${Math.round(_qbSettings.dladFinal)}`,
            lotClosed: position.volume, atPrice: _dladFinalPrice,
            ts: Date.now(),
          });
          actions.push({ action: 'dlad-final-close', ok: true,
                         atUsd: Math.round(_dnow) });
          await pushCommentary(asset, 'tp-hit',
            `LADDER final target $${Math.round(_qbSettings.dladFinal)} `
            + `reached — closed full ${position.volume} lot`);
        } else {
          actions.push({ action: 'dlad-final-close',
                         error: closeResult.error });
        }
        await setPositionState(position.id, state);
      }
    }
  }

  // ─── SL RATCHET — lock the deepest TP price has actually reached ──
  // "TP hit -> SL at that TP." NO entry-breakeven, ever: the stop only moves to a
  // TP level price has genuinely traded through, and only when that level is a
  // broker-valid stop (beyond market by the min-stop buffer). If price has retraced
  // above every hit TP, the stop simply WAITS where it is — it never hands the win
  // back to entry. A reversal into a locked TP is a real win at that TP.
  // (pipSz and stopBuffer hoisted above TP detection — see declarations above the loop.)
  // Use the better of broker-reported SL and the last SL we successfully verified.
  // MetaAPI often serves a stale position.stopLoss on the tick immediately after a
  // modify — using stateVerifiedSL as a floor prevents the ratchet from thinking
  // the lock hasn't happened yet and firing a spurious SKIPPED on the next tick.
  const brokerSL        = (typeof position.stopLoss === 'number' && position.stopLoss > 0) ? position.stopLoss : null;
  const stateVerifiedSL = (typeof state.lastVerifiedSL === 'number' && isFinite(state.lastVerifiedSL)) ? state.lastVerifiedSL : null;
  const curSL = (() => {
    if (brokerSL == null && stateVerifiedSL == null) return null;
    if (brokerSL == null)      return stateVerifiedSL;
    if (stateVerifiedSL == null) return brokerSL;
    return isLong ? Math.max(brokerSL, stateVerifiedSL) : Math.min(brokerSL, stateVerifiedSL);
  })();

  // hit TP rungs (exclude the final/close rung), deepest-profit first
  const hitRungs = [];
  for (const n of state.tpsHit) {
    if (n === finalName) continue;
    const idx = parseInt(n.slice(2), 10) - 1;
    if (tpLevels[idx]) hitRungs.push({ name: n, price: tpLevels[idx].price });
  }
  hitRungs.sort((a, b) => (isLong ? b.price - a.price : a.price - b.price));

  const isSpecialistTrade = !!(matchedPending?.setup && SPECIALIST_SIGNALS.includes(matchedPending.setup.template));
  let chosen = null;

  if (_osOK && _osSigma) {
    // ─── THE ONE-SHOT STOP ───────────────────────────────────────────
    //   stage 1 at +osS1Arm sigma  -> entry - osS1Keep x risk
    //   the lock at +osArm  sigma  -> entry + (osArm - osGive) sigma, ONCE
    // Both latch, and the excursion is measured from the best CLOSE. The
    // lock never moves again once set: that is what lets a winner run,
    // and it is the single property separating this from the ratchet.
    const _bc = state.osBestClose;
    if (typeof _bc === 'number' && isFinite(_bc)) {
      const _exc = isLong ? (_bc - state.entry) : (state.entry - _bc);
      const _cands = [];
      // ★★ osS1Arm <= 0 MEANS OFF, NOT "ARM IMMEDIATELY".
      // Without this guard, `_exc >= 0 * sigma` is true the moment the trade
      // is at or above breakeven, so stage 1 would fire on the FIRST tick and
      // park the stop at entry - 0.25 x risk on every trade, forever. The
      // panel offers 0 labelled "off", so the UI would have promised the
      // exact opposite of what the engine did - and stage 1 pulling the stop
      // to a LOSS while a trade has not yet proven anything is precisely the
      // behaviour he objected to. Same bug class as trailArm = 0 meaning
      // "arm at zero excursion" rather than "no trail".
      const _s1on = _qbSettings.osS1Arm > 0;
      if (_s1on && !state.osS1 && _exc >= _qbSettings.osS1Arm * _osSigma) {
        state.osS1 = true;
      }
      if (_s1on && state.osS1) {
        _cands.push(['s1', state.entry - (isLong ? 1 : -1)
          * _qbSettings.osS1Keep * initialSLForR]);
      }
      // ★★ THE LOCK PRICE IS STORED, NOT RECOMPUTED. sigma is a 14-day
      // rolling mean, so it changes every day, and these holds run up to 5
      // days. Deriving the level from the CURRENT sigma on every tick would
      // move it whenever sigma grew - and since the stop may only improve,
      // it would ratchet upward: a FROZEN lock quietly becomes a slow trail,
      // which is the one thing this engine exists not to do. Measured cost
      // of that mistake, from the close-vs-extreme test: R/DD 19.40 -> 4.90.
      // The backtest sets the level once from the firing bar's sigma and
      // never touches it again, so the price is frozen in state here.
      if (!state.osLocked && _exc >= _qbSettings.osArm * _osSigma) {
        state.osLocked = true;
        state.osLockPx = state.entry + (isLong ? 1 : -1)
          * (_qbSettings.osArm - _qbSettings.osGive) * _osSigma;
        state.osLockSigma = _osSigma;
        await setPositionState(position.id, state);
        try {
          await notifyOneShotEvent({
            positionId: position.id, asset, direction, kind: 'lock',
            price: state.osLockPx, sigma: _osSigma,
          });
        } catch (_) {}
      }
      if (state.osLocked && typeof state.osLockPx === 'number'
          && isFinite(state.osLockPx)) {
        _cands.push(['lock', state.osLockPx]);
      }
      for (const [nm, px0] of _cands) {
        // CLAMP to a broker-valid stop instead of discarding the level. This
        // is g15's `max(old, min(candidate, close))`: if price has already
        // retraced past the level, the stop goes as close as the broker
        // allows rather than being skipped entirely. Because the candidate
        // is a FIXED price, this stops moving the moment price clears it -
        // so it cannot become a trail, which is what the retrace lock would
        // have done.
        const px = isLong
          ? Math.min(px0, currentPrice - stopBuffer)
          : Math.max(px0, currentPrice + stopBuffer);
        const improves = curSL == null ? true : (isLong ? px > curSL : px < curSL);
        if (!improves) continue;
        if (chosen == null
            || (isLong ? px > chosen.price : px < chosen.price)) {
          chosen = { name: `os-${nm}`, price: px };
        }
      }
    }
  } else if (_osOK) {
    // ONE-SHOT with no sigma. Deliberately does NOTHING: without sigma there
    // is no measured distance to place a stop at, and falling through to the
    // specialist cascade below would silently run a DIFFERENT engine - SL to
    // breakeven at TP1, SL to TP1 at TP2 - on a position he set to one-shot.
    // The trade keeps its original stop and `oneshot-no-sigma` is reported
    // on every tick.
  } else if (_stairOK) {
    // ─── HIS STAIRCASE ───────────────────────────────────────────────
    //   cleared rung n -> SL to rung (n - stairGive)
    //   rung 1 (0.75) -> 0.375    rung 3 (2.25) -> 1.875
    //   rung 2 (1.50) -> 1.125    rung 4 (3.00) -> closed above
    //
    // The giveback is a FIXED fraction of ONE rung, which is what separates
    // this from 'ratchet': there the stop sits at trailKeep x the whole
    // excursion, so the giveback GROWS with the win and the realised share
    // is pinned at trailKeep however far price travelled. Here it is always
    // stairGive rungs, whatever the trade did.
    //
    // ★★ FIX 1, 2026-11-17 — stairQ, THE GRID THE STOP STEPS ON, IN RUNGS.
    // At stairQ 1 only whole rungs count, so reach 3.828 parks the stop on
    // rung 2.5 and the 0.828 is DISCARDED. On 16 Nov that rounding cost $286
    // where the designed half-rung giveback cost $172 - the rounding was the
    // bigger loss. Across 4.4 yr the mean fraction thrown away is 0.482 rungs
    // (p90 0.870). stairQ 0.25 steps the stop on quarter-rungs instead, which
    // keeps the FIXED giveback that defines this engine - unlike 'ratchet',
    // whose giveback grows with the win - and drops only the rounding.
    // 16 Nov repriced: rung 2.500 -> 3.250, $210 -> $469.
    // ⚠ HONEST COST, measured: on the whole tape stairQ 0.25 is a WASH
    // ($171/trade against $179, maxDD 34.4% against 29.8%). It moves money
    // TOWARD deep-reach trades like 16 Nov and away from the rest. He chose
    // it knowing that.
    // ⚠ And it moves the stop on bars where no whole rung fired, so this is
    // no longer "one move per rung". Every move is still on a bar CLOSE, so
    // Pine can express it, but the Tester cannot replay it rung by rung.
    //
    // ★ THE ARM GATES EVERYTHING. Before stairArm is cleared the stop is not
    // touched at all - and no other path can touch it either, because the ATR
    // trail, the scalp breakeven, the TP cascade and the retrace emergency
    // lock are all excluded by `!_stairOK`. The trade keeps the stop it was
    // placed with, which is the entire point.
    const cleared = Math.floor(_stairReach);
    if (cleared >= 1 && _stairArmed) {
      const _q = _qbSettings.stairQ;
      // Never below rung 1, so the FIRST stop move is identical to stairQ 1
      // whatever grid is chosen (a q that does not divide 1 evenly, e.g. 0.3,
      // would otherwise snap 1.0 down to 0.9 and place the first stop LOWER
      // than production does).
      const _k = _q >= 1
        ? cleared
        : Math.max(1, Math.floor(_stairReach / _q) * _q);
      const lockRung = _k - _qbSettings.stairGive;
      const slTarget0 = isLong
        ? _stairLevel + lockRung * _stairStep
        : _stairLevel - lockRung * _stairStep;
      // same clamp as the one-shot, and for the same reason: a fixed level
      // placed as close as the broker allows, never a moving one
      const slTarget = isLong
        ? Math.min(slTarget0, currentPrice - stopBuffer)
        : Math.max(slTarget0, currentPrice + stopBuffer);
      const improves = curSL == null ? true : (isLong ? slTarget > curSL : slTarget < curSL);
      if (improves) {
        chosen = { name: `stair-r${_k.toFixed(2)}@${lockRung.toFixed(2)}`, price: slTarget };
      }
    } else if (cleared >= 1 && !_stairArmed) {
      // Say so on every tick, or a trade sitting on its original stop looks
      // like an unmanaged position rather than a deliberate one.
      actions.push({
        action: 'stair-unarmed', rung: cleared,
        // the arm ACTUALLY in force, which is per-signal for gold - reporting
        // the global here would misstate why the trade is unmanaged.
        needRanges: _armRanges, armZone: _armZone,
      });
    }
  } else if (_dladOK) {
    // ─── THE DOLLAR LADDER STOP ──────────────────────────────────────
    // rung n parks the stop at (n-1) x dladStep + dladLock dollars of
    // profit, so the giveback is a FIXED number of dollars at every rung.
    // That is the property his spec has and 'ratchet' does not: there the
    // stop sits at trailKeep x the whole excursion, so the giveback GROWS
    // with the win and the realised share is pinned however far price ran.
    //
    // Nothing is touched before rung 1, so a trade that never reaches
    // dladStep keeps exactly the stop it was placed with. There is no
    // separate arm to tune - the first rung IS the arm, which is why this
    // engine has one fewer number in it than the staircase.
    if (_dladRung >= 1 && !state.tpsHit.includes('DLAD-FINAL')) {
      const _dslTarget0 = isLong
        ? _dladEntry + _dladLockUsd / _dladUsdPerPrice
        : _dladEntry - _dladLockUsd / _dladUsdPerPrice;
      // Same clamp every other engine here uses, for the same reason: a stop
      // parked the wrong side of market is rejected by the broker and the
      // trade is left unmanaged on its original stop.
      const _dslTarget = isLong
        ? Math.min(_dslTarget0, currentPrice - stopBuffer)
        : Math.max(_dslTarget0, currentPrice + stopBuffer);
      const _dimproves = curSL == null
        ? true : (isLong ? _dslTarget > curSL : _dslTarget < curSL);
      if (_dimproves) {
        chosen = { name: `dlad-r${_dladRung}@$${Math.round(_dladLockUsd)}`,
                   price: _dslTarget };
      }
    }
    // Reported every tick, armed or not, so a trade sitting on its original
    // stop reads as a deliberate state rather than an unmanaged position.
    actions.push({ action: 'dlad', rung: _dladRung,
                   peakUsd: Math.round(state.dladPeakUsd || 0),
                   lockUsd: Math.round(_dladLockUsd),
                   stepUsd: _qbSettings.dladStep });
  } else if (RATCHET_MODE && tpLevels.length >= 2) {
    // ─── UNBOUNDED RATCHET ───────────────────────────────────────────
    // tp1/tp2/tp3 arrive equally spaced from the ORB level, so one step is
    // (tp2 - tp1) and the level sits one step below tp1. That lets us extend
    // rungs past TP3 forever instead of stopping at the last TP the Pine sent.
    //
    //   cleared rung 1 (= tp1) -> SL to ENTRY   (breakeven)
    //   cleared rung n         -> SL to rung n-1
    //
    // Rung is derived from the favourable EXTREME since open, not the live
    // price, so a spike that ratchets and then retraces keeps its locked level.
    const step  = Math.abs(tpLevels[1].price - tpLevels[0].price);
    const level = isLong ? tpLevels[0].price - step : tpLevels[0].price + step;
    if (step > 0) {
      // Excursion beyond the ORB level, in range units (1.0 = one TP step).
      const reach = isLong ? (extreme - level) / step : (level - extreme) / step;
      // High-water: a retrace can never reduce what has already been locked.
      state.maxReach = Math.max(state.maxReach || 0, reach);

      if (state.maxReach >= _qbSettings.trailArm) {
        // Stop sits at a FRACTION of the furthest excursion — locking profit,
        // not returning to entry. reach 0.75 with keep 0.75 -> 0.5625 locked.
        const lockUnits = state.maxReach * _qbSettings.trailKeep;
        const slTarget  = isLong ? level + lockUnits * step : level - lockUnits * step;
        const valid     = isLong ? slTarget <= currentPrice - stopBuffer : slTarget >= currentPrice + stopBuffer;
        const improves  = curSL == null ? true : (isLong ? slTarget > curSL : slTarget < curSL);
        if (valid && improves) {
          chosen = { name: `trail-${lockUnits.toFixed(2)}x`, price: slTarget };
        }
      }
    }
  } else if (isSpecialistTrade && hitRungs.length > 0) {
    // ─── SPECIALIST SL CASCADE (gold-specialist / gold-specialist-2 / nas100-specialist) ──────────
    // ICT/SMC risk management: each confirmed TP locks the previous level, not itself.
    //   TP1 hit → SL moves to breakeven (entry)   — trade becomes risk-free
    //   TP2 hit → SL moves to TP1 price           — 1R locked in guaranteed
    //   TP3/final → full close (handled by final backstop above)
    const deepest  = hitRungs[0]; // already sorted deepest-profit first
    const deepIdx  = parseInt(deepest.name.slice(2), 10) - 1; // 0=TP1, 1=TP2, …
    const slTarget = deepIdx === 0 ? state.entry : tpLevels[deepIdx - 1].price;
    const valid    = isLong ? slTarget <= currentPrice - stopBuffer : slTarget >= currentPrice + stopBuffer;
    const improves = curSL == null ? true : (isLong ? slTarget > curSL : slTarget < curSL);
    if (valid && improves) {
      chosen = { name: deepest.name + (deepIdx === 0 ? '-be' : ''), price: slTarget };
    }
  } else {
    // ─── STANDARD: deepest hit rung that is valid and improves current SL ────
    for (const c of hitRungs) {
      const valid    = isLong ? c.price <= currentPrice - stopBuffer : c.price >= currentPrice + stopBuffer;
      const improves = curSL == null ? true : (isLong ? c.price > curSL : c.price < curSL);
      if (valid && improves) { chosen = c; break; }
    }
    // ─── SCALP: override SL target to entry (break-even) after any TP hit ───
    // Day trades lock SL at the TP price and ride to the next target.
    // Scalp (ORB) trades lock SL at entry — capturing 0R guaranteed — then let
    // the trade close at TP1 or break-even. Never ride a scalp back to the original SL.
    if (isScalp && chosen && !chosen.name.endsWith('-retrace')) {
      const beSL       = isLong ? state.entry : state.entry;
      const beImproves = curSL == null || (isLong ? beSL > curSL : beSL < curSL);
      const beValid    = isLong ? beSL <= currentPrice - stopBuffer : beSL >= currentPrice + stopBuffer;
      if (beImproves && beValid) {
        chosen = { name: chosen.name + '-be', price: beSL };
      }
    }
  }

  // ─── RETRACE EMERGENCY LOCK ────────────────────────────────────────────────
  // Fires when a TP was confirmed but price retraced below TP + stopBuffer before
  // the ratchet could submit the SL (e.g. wick confirmation, immediate reversal).
  // The deadlock: once price is below TP, the valid check above always fails, so
  // the confirmed TP never generates SL protection and the trade rides back to the
  // original SL. Fix: lock at currentPrice - stopBuffer (any positive profit above
  // entry) so at least some R is captured. This fires repeatedly until a better
  // (improving) level exists — it self-cancels once the normal ratchet can fire.
  // ★★ NOT FOR THE ONE-SHOT, THE STAIRCASE OR THE DOLLAR LADDER. All three
  // place their stop at a DELIBERATE, FIXED level and then leave it there.
  // Once the stop is at that level `improves` is false, so `chosen` is null
  // on every later tick - and this block would then fire repeatedly and drag
  // the stop up to just behind price, turning a frozen lock into a tight
  // trail. That is the single property all three engines exist to avoid, and
  // it is measured: arming/trailing closer takes the one-shot from R/DD 19.40
  // to 4.90 and his staircase from totR +17.14 to +6.83. The retrace lock
  // stays on for 'ratchet', 'tp1' and the legacy cascade, which were all
  // built expecting it.
  //
  // ★★★ THE DOLLAR LADDER WAS MISSING FROM THIS LIST UNTIL 2026-12-17, and
  // that is the whole reason his ladder has never run as specified. The
  // ladder arms on FLOATING DOLLARS (rung 1 = dladStep), while `hitRungs` is
  // populated by the Pine TP grid, and on gold those two live on completely
  // different scales:
  //   Pine TP1 - entry = ORB range x (c2TpMult 0.75 - c2MinBreakStr 0.26)
  //                    = range x 0.49, which on a $4-6 Frankfurt/London
  //                      opening range is $2-3 of move = ~0.036R
  //   ladder rung 1    = dladStep $2,000 of floating profit
  //                    = ~$28.6 of move at 0.70 lot = ~0.50R
  // So TP1 lands in `hitRungs` roughly FOURTEEN TIMES earlier than rung 1 can
  // arm. `chosen` is still null (the ladder has not moved anything), every
  // other condition here is satisfied, and this block parks the stop a
  // stopBuffer behind price. The next few cents of noise then closes the
  // trade at the TP1 distance and the ladder never exists.
  // MEASURED ON HIS OWN FILLS, 16 Dec 2026, both XAUUSD SHORT, exitMode
  // 'dladder' with dladStep 2000 / dladLock 900 / dladFinal 5000:
  //   08:30:11 -> 08:42:57  3669.50 -> 3667.45  $2.05 move  +$137.91  (0.034R)
  //   08:45:12 -> 09:08:38  3666.29 -> 3663.15  $3.14 move  +$231.66  (0.058R)
  // Both exits sit exactly at range x 0.49. This is the SECOND independent
  // path by which the ladder has been dead in production; the first was the
  // webhook brokerTP fallthrough to TP1, fixed in 151a00a on 1 Dec. Neither
  // defect is visible in g15.py, which has no retrace lock and no TP grid
  // competing with the rungs - so every backtest figure ever quoted for the
  // ladder was measured WITHOUT this block.
  if (!chosen && USE_SL_RATCHET && hitRungs.length > 0 && !_osOK && !_stairOK && !_dladOK) {
    const retraceLock = isLong ? currentPrice - stopBuffer : currentPrice + stopBuffer;
    const locksProfit = isLong
      ? retraceLock > state.entry + pipSz
      : retraceLock < state.entry - pipSz;
    const lockImproves = curSL == null
      ? locksProfit
      : (isLong ? retraceLock > curSL : retraceLock < curSL);
    if (locksProfit && lockImproves) {
      chosen = { name: hitRungs[0].name + '-retrace', price: retraceLock };
    }
  }

  if (_osOK && !_osSigma && _osSigmaErr) {
    // The engine cannot run without sigma. Say so on every tick rather than
    // appearing to manage a position that is in fact only on its hard stop.
    actions.push({ action: 'oneshot-no-sigma', reason: _osSigmaErr });
  }

  if (USE_SL_RATCHET && chosen) {
    // Pre-submit: broker minimum stop distance.
    // assetMeta.brokerMinStopDist is the minimum PRICE distance from market
    // the broker requires for stops (e.g. 50 pts for BTC). The app's internal
    // stopBuffer (~14 pts for BTC) is far below the broker minimum -- submitting
    // inside it returns MetaAPI HTTP 200 but the broker silently rejects it.
    // Detect this before submitting and clamp to the nearest valid level if viable.
    const minStopDist = (assetMeta && assetMeta.brokerMinStopDist) || 0;
    let slCandidate  = chosen.price;
    let slClamped    = false;
    let skipRatchet  = false;

    if (minStopDist > 0) {
      const distFromMarket = isLong ? currentPrice - slCandidate : slCandidate - currentPrice;
      if (distFromMarket < minStopDist) {
        const raw     = isLong
          ? currentPrice - minStopDist - pipSz
          : currentPrice + minStopDist + pipSz;
        const clamped = roundToPipSize(raw, pipSz, 'nearest');
        const clampedImproves    = curSL == null
          ? (isLong ? clamped > state.entry : clamped < state.entry)
          : (isLong ? clamped > curSL : clamped < curSL);
        const clampedOnProfitSide = isLong ? clamped > state.entry : clamped < state.entry;
        if (clampedImproves && clampedOnProfitSide) {
          slCandidate = clamped;
          slClamped   = true;
          actions.push({ action: 'sl-clamp', tpName: chosen.name, proposed: chosen.price, clamped, minStopDist });
          await pushCommentary(asset, 'sl-clamped',
            `SL clamped from ${chosen.price.toFixed(2)} to ${clamped.toFixed(2)} (broker min-stop ${minStopDist} pts)`);
        } else {
          skipRatchet = true;
          actions.push({ action: 'sl-skip', reason: 'inside-broker-min-stop-unclamped', tpName: chosen.name, proposed: chosen.price, distFromMarket, minStopDist });
          await pushCommentary(asset, 'sl-skip',
            `SL-lock SKIPPED: ${chosen.price.toFixed(2)} is ${distFromMarket.toFixed(2)} pts from market (min ${minStopDist}) -- clamp not viable`);
          await logMTError({ type: 'sl-skip-unclamped', asset, positionId: position.id, tpName: chosen.name, proposed: chosen.price, distFromMarket, minStopDist });
          try {
            await notifySpecialistSLWarning({ positionId: position.id, asset, tpName: chosen.name, type: 'skip',
              detail: `SL ${chosen.price.toFixed(2)} is ${distFromMarket.toFixed(2)} pts from market (min ${minStopDist} pts) — position unprotected` });
          } catch (_) {}
        }
      }
    }

    if (!skipRatchet) {
      // Retry-with-backoff: transient MetaAPI errors (429, network hiccup) cause a
      // single-attempt modify to fail silently and leave the position unprotected
      // until the next tick. Three attempts with 1.5 s / 3 s delays cost at most
      // ~4.5 s total — well inside manage-trades' 30 s Vercel budget.
      let modifyResult = { ok: false, error: 'not-attempted' };
      for (let _mAttempt = 1; _mAttempt <= 3; _mAttempt++) {
        modifyResult = await modifyPosition(position.id, slCandidate, finalTPPrice, asset);
        if (modifyResult.ok) break;
        if (_mAttempt < 3) await new Promise(r => setTimeout(r, 1500 * _mAttempt));
      }
      if (modifyResult.ok) {
        // Post-submit verification.
        // MetaAPI HTTP 200 = order QUEUED, not broker-confirmed. MT5 can still
        // reject after accepting (INVALID_STOPS, etc.). Wait 1 s for the
        // broker round-trip then re-read the actual SL to confirm it landed.
        await new Promise(resolve => setTimeout(resolve, 1000));
        const slAfter    = await fetchPositionSL(position.id);
        // null = position closed during the wait, or verify fetch failed.
        // Treated as "unverified" -- no Telegram until confirmed on next tick.
        const slTol      = Math.max(pipSz * 3, 1.0);
        const slVerified = slAfter !== null && Math.abs(slAfter - slCandidate) <= slTol;

        if (slVerified) {
          state.slMoves.push({ atTP: chosen.name, newSL: slCandidate, clamped: slClamped, ts: Date.now() });
          actions.push({ action: 'sl-move', newSL: slCandidate, at: chosen.name, ok: true, verified: true, clamped: slClamped });
          await pushCommentary(asset, 'sl-moved',
            `SL locked at ${chosen.name} @ ${slCandidate.toFixed(slCandidate > 100 ? 2 : 5)}${slClamped ? ' (clamped)' : ''}`);
          state.lastVerifiedSL = slCandidate;
          if (state.lockedTP !== chosen.name) {
            state.lockedTP = chosen.name;
            // R from planned entry/SL so it matches the order-placed notification.
            const plannedSLDist = Math.abs(matchedPending.plannedEntry - matchedPending.slPrice);
            const rMult = plannedSLDist > 0
              ? Math.abs(slCandidate - matchedPending.plannedEntry) / plannedSLDist
              : (Math.abs(slCandidate - state.entry) / initialSLForR);
            try {
              // Suppressed in card mode. With stairQ 0.10 the stop steps on
              // tenth-of-a-rung grids, so this one line could fire dozens of
              // times in a single trade - the single worst source of the noise
              // he complained about. The card shows the live stop instead.
              if (_qbSettings.tgMode !== 'card') {
                await notifySpecialistSLLocked({ positionId: position.id, asset, direction, tpName: chosen.name, slPrice: slCandidate, rMult });
              }
            } catch (_) {}
          }
        } else if (slAfter === null) {
          // Position closed while waiting, or verify fetch timed out.
          // No state write, no Telegram -- next tick will resolve.
          actions.push({ action: 'sl-unverified', submittedSL: slCandidate, tpName: chosen.name });
          await pushCommentary(asset, 'sl-unverified',
            `SL-lock unverified after submit (position closed or broker unreachable) -- check MT5`);
        } else {
          // Got a response but SL value did not change at the broker.
          const errDetail = `submitted ${slCandidate.toFixed(2)}, broker shows ${slAfter.toFixed(2)}`;
          actions.push({ action: 'sl-rejected', error: `broker-verify-failed: ${errDetail}`, submittedSL: slCandidate, brokerSL: slAfter });
          await pushCommentary(asset, 'sl-rejected', `SL-lock rejected by broker: ${errDetail}`);
          await logMTError({ type: 'sl-verify-failed', asset, positionId: position.id, tpName: chosen.name, submittedSL: slCandidate, brokerSL: slAfter });
          try {
            await notifySpecialistSLWarning({ positionId: position.id, asset, tpName: chosen.name, type: 'reject',
              detail: `Submitted ${slCandidate.toFixed(2)}, broker shows ${slAfter.toFixed(2)} — position UNPROTECTED` });
          } catch (_) {}
        }
      } else {
        actions.push({ action: 'sl-move', error: modifyResult.error, attemptedSL: slCandidate });
        await pushCommentary(asset, 'sl-move-rejected',
          `SL lock to ${chosen.name} rejected (retries next tick): ${modifyResult.error.slice(0, 70)}`);
        await logMTError({ type: 'sl-lock-failed', asset, positionId: position.id, tpName: chosen.name, attemptedSL: slCandidate, error: modifyResult.error });
        // Alert the user: the lock failed so the position is currently unprotected.
        // The SL modify will be retried on the next manage-trades tick.
        try {
          await notifySpecialistSLWarning({ positionId: position.id, asset, tpName: chosen.name, type: 'fail',
            detail: `SL ${slCandidate.toFixed(2)} rejected — position UNPROTECTED, retrying next tick. ${(modifyResult.error || '').slice(0, 80)}` });
        } catch (_) {}
      }
    }
  }


  await setPositionState(position.id, state);

  // ─── TRAILING STOP ──────────────
  const initialSLDistance = Math.abs(state.entry - matchedPending.slPrice);
  const profitDistance = isLong ? currentPrice - state.entry : state.entry - currentPrice;
  const profitR = initialSLDistance > 0 ? profitDistance / initialSLDistance : 0;

  // ★★ NOT FOR THE ONE-SHOT, THE STAIRCASE OR THE DOLLAR LADDER. This is an
  // independent ATR trail: after 2R and two TPs it drags the stop to
  // currentPrice - 1 x ATR(1h) and re-tightens every 15 minutes. On any of the
  // three that OVERRIDES the level the engine deliberately chose - the
  // staircase's rung, the one-shot's frozen lock, or the ladder's
  // (n-1) x dladStep + dladLock - and converts it into exactly the trail all
  // three exist to avoid. It never appeared in the backtest of any of them,
  // because g15 has no such block.
  //
  // ★ The ladder was added to this list on 2026-12-17 alongside the retrace
  // lock. It bites later than the retrace lock (this needs 2R AND two TPs, so
  // rung 1 has normally armed first) but the damage is the same in kind: the
  // ladder's whole point is that the giveback is a FIXED number of dollars at
  // every rung, and a 1 x ATR(1h) trail - ~$11-13 on current gold - replaces
  // that with a volatility-sized one that re-tightens every 15 minutes.
  if (USE_TRAILING_STOP && !_osOK && !_stairOK && !_dladOK
      && profitR >= 2.0 && state.tpsHit.length >= 2) {
    const candles = await fetchCandles(asset, '1h', 30);
    const atrValue = atr(candles.candles || [], 14);
    if (atrValue) {
      const trailDistance = atrValue * 1.0;
      const trailSL = isLong ? currentPrice - trailDistance : currentPrice + trailDistance;
      const currentSL = position.stopLoss;

      const wouldImprove = isLong ? trailSL > currentSL : trailSL < currentSL;
      const lastMove = state.slMoves[state.slMoves.length - 1];
      const lastMoveAge = lastMove ? Date.now() - lastMove.ts : Infinity;

      if (wouldImprove && lastMoveAge > 15 * 60 * 1000) {
        const modifyResult = await modifyPosition(position.id, trailSL, finalTPPrice, asset);
        if (modifyResult.ok) {
          state.slMoves.push({ trailing: true, newSL: trailSL, atProfitR: profitR, ts: Date.now() });
          actions.push({ action: 'trail-sl', newSL: trailSL });
          await pushCommentary(asset, 'sl-trailing',
            `Trailing SL moved to ${trailSL.toFixed(trailSL > 100 ? 2 : 5)} (${profitR.toFixed(1)}R profit secured)`);
          await setPositionState(position.id, state);
        }
      }
    }
  }

  // ─── SCALP TIME PRESSURE ─────────────────────────────────────────────────────
  // ORB trades must close within 30 min. If no TP1 hit after 30 min, the momentum
  // is gone — move SL to break-even so the trade exits at zero rather than a full loss.
  // Does not fire if SL was already moved (state.slMoves.length > 0).
  // ★★ HIS RULE, 2026-11-13: "don't move sL to Be or -0.25 don't move it at
  // all untill it hit tp1". This block is the only automatic path in the file
  // that moves a stop BEFORE TP1 — it drags it to breakeven after 30 minutes
  // with `state.tpsHit.length === 0`, i.e. precisely when TP1 has NOT been
  // hit. It does not currently reach his gold trades (isScalp needs template
  // 'orb' or style 'scalp', and the gold specialist resolves to style 'day'),
  // but it is one config edit away from doing so, and he asked for the rule
  // to hold absolutely rather than by accident. So all three fixed-stop
  // engines are excluded explicitly, and the exclusion is asserted in
  // _wiring.audit.js. (The ladder was added 2026-12-17 — it was the one
  // missing from all three of these lists, which is exactly how a defect
  // that an audit was written to catch survived three weeks of 182/0 passes.)
  if (isScalp && USE_SL_RATCHET && !_osOK && !_stairOK && !_dladOK
      && state.tpsHit.length === 0 && state.slMoves.length === 0 && !state.scalpTimeoutLocked) {
    const openMinutes = (Date.now() - (state.createdAt || Date.now())) / 60000;
    if (openMinutes >= 30) {
      const beSL      = isLong ? state.entry : state.entry;
      const beValid   = isLong ? beSL <= currentPrice - stopBuffer : beSL >= currentPrice + stopBuffer;
      const beImproves = curSL == null || (isLong ? beSL > curSL : beSL < curSL);
      if (beValid && beImproves) {
        const modResult = await modifyPosition(position.id, beSL, finalTPPrice, asset);
        if (modResult.ok) {
          state.scalpTimeoutLocked = true;
          state.slMoves.push({ atTP: 'scalp-timeout', newSL: beSL, ts: Date.now() });
          state.lastVerifiedSL = beSL;
          actions.push({ action: 'scalp-timeout-lock', newSL: beSL, openMinutes: Math.round(openMinutes) });
          await pushCommentary(asset, 'sl-moved',
            `Scalp 30-min limit — SL moved to break-even ${beSL.toFixed(beSL > 100 ? 2 : 5)} (no TP1 in ${Math.round(openMinutes)}m)`);
          try {
            await sendOnce(`scalp-timeout:${position.id}`,
              `⏰ <b>SCALP TIME LIMIT — ${asset.toUpperCase()}</b>\n\n` +
              `${isLong ? '🟢' : '🔴'} ${direction} · ${Math.round(openMinutes)}min elapsed, TP1 not reached\n` +
              `SL → break-even <code>${beSL.toFixed(beSL > 100 ? 2 : 5)}</code>\n` +
              `Trade exits at zero or better. Momentum window closed.`);
          } catch (_) {}
          await setPositionState(position.id, state);
        }
      }
    }
  }

  // ─── THE LIVE TRADE CARD ─────────────────────────────────────────────
  // ONE Telegram message per position, edited in place instead of a message
  // per event. Placed LAST on purpose: every engine above has finished, so
  // the stop and rung reported here are the ones actually in force going
  // into the next tick - a card rendered earlier could announce a stop that
  // a later block then overrode.
  // Wrapped whole in try/catch: a notifier must never be able to affect
  // trade management.
  if (_qbSettings.tgMode === 'card') {
    try {
      const _upp = _dladUsdPerPrice;
      // The stop the broker has CONFIRMED, preferred over the one read off
      // the position: MetaAPI often serves a stale stopLoss on the tick
      // right after a modify, which would make the card understate the lock.
      const _eSL = (typeof state.lastVerifiedSL === 'number'
        && isFinite(state.lastVerifiedSL)) ? state.lastVerifiedSL : curSL;
      const _cdir = isLong ? 1 : -1;
      const _nowUsd = _upp > 0
        ? (currentPrice - _dladEntry) * _cdir * _upp : null;
      const _peakUsd = _dladOK
        ? (state.dladPeakUsd || 0)
        : (_upp > 0 ? (extreme - _dladEntry) * _cdir * _upp : null);
      // What the stop GUARANTEES, in dollars. Floored at 0 so a stop still
      // below the fill reads as "not moved yet" rather than a negative lock.
      const _lockUsd = (_upp > 0 && _eSL != null)
        ? Math.max(0, (_eSL - _dladEntry) * _cdir * _upp) : 0;
      // Only touch Telegram when a number a reader would notice has moved.
      // An unchanged edit is harmless - the API answers "not modified" and
      // notifyTradeCard treats that as success - but it is a wasted round
      // trip on every cron tick of every open position.
      const _csig = [Math.round(_nowUsd || 0), Math.round(_peakUsd || 0),
                     Math.round(_lockUsd), state.dladRung || 0].join('|');
      if (_csig !== state.tgCardSig) {
        const _cr = await notifyTradeCard({
          positionId: position.id, messageId: state.tgCardId || null,
          asset, direction, entry: _dladEntry, sl: _eSL,
          lot: position.volume,
          riskDollars: (matchedPending.sizing && matchedPending.sizing.baseRisk)
            || (initialSLForR * _upp) || null,
          signal: (matchedPending.setup && matchedPending.setup.zoneType)
            || null,
          nowUsd: _nowUsd, peakUsd: _peakUsd, lockUsd: _lockUsd,
          rung: state.dladRung || 0,
          stepUsd: _dladOK ? _qbSettings.dladStep : 0,
          finalUsd: _dladOK ? _qbSettings.dladFinal : 0,
          status: 'open',
        });
        if (_cr && _cr.messageId) {
          state.tgCardId = _cr.messageId;
          state.tgCardSig = _csig;
          await setPositionState(position.id, state);
        }
      }
    } catch (_) {}
  }

  return { id: position.id, asset, actions, state };
}

// =================================================================
// CLOSE DETECTION + RECOGNITION FEED
// =================================================================

// Reads updated daily goal and pushes a brief Telegram progress message.
// No-ops silently if no target is set or on any error.
async function pushGoalProgress(r, pnl, assetLabel) {
  try {
    const rawD = await r.get('v1:jarvis:goal:daily').catch(() => null);
    if (!rawD) return;
    const gd = safeParse(rawD);
    if (!gd || gd.target <= 0) return;
    const pct  = Math.min(100, (gd.achieved / gd.target * 100)).toFixed(0);
    const rem  = Math.max(0, gd.target - gd.achieved).toFixed(0);
    const icon = gd.achieved >= gd.target ? '🏆' : pct >= 75 ? '🔥' : pct >= 50 ? '✅' : '📊';
    const { telegramPush } = require('./telegram');
    await telegramPush(
      `${icon} <b>Goal Update</b>\n` +
      `${assetLabel ? assetLabel.toUpperCase() : 'Trade'} closed <b>${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}</b>\n` +
      `$${gd.achieved.toFixed(0)} of $${gd.target} — ${pct}% · $${rem} to go`
    ).catch(() => {});
  } catch (_) {}
}

async function detectAndProcessClosed(currentOpenIds) {
  const r = getRedis();
  if (!r) return [];

  const KNOWN_KEY = 'v12:positions:known';
  const knownRaw = await r.get(KNOWN_KEY).catch(() => null);
  const known = safeParse(knownRaw) || [];

  const closed = known.filter((id) => !currentOpenIds.includes(id));

  const stillOpen = known.filter((id) => currentOpenIds.includes(id));
  const allKnown = [...new Set([...stillOpen, ...currentOpenIds])];
  await r.set(KNOWN_KEY, JSON.stringify(allKnown), { ex: 86400 * 7 }).catch(() => {});

  if (closed.length === 0) return [];

  const recentDeals = await fetchClosedTradesRecent();
  const recordings = [];

  for (const positionId of closed) {
    const state = await getPositionState(positionId);

    if (!state) {
      // No position state — pending setup was never matched (invalidated by watcher,
      // MetaAPI timing, signal gate blocked placement, etc.). Reconstruct from broker
      // deals so the trade is never silently lost regardless of how state creation failed.
      const noStateDeals = recentDeals.filter(d => d.positionId === positionId);
      if (noStateDeals.length === 0) continue;
      const nsEntry = noStateDeals.find(d => d.entryType === 'DEAL_ENTRY_IN');
      const nsExit  = noStateDeals.find(d => d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT');
      if (!nsExit) continue;
      const nsSymbol = ((nsEntry || noStateDeals[0]).symbol || '').trim();
      const nsAsset  = nsSymbol ? await resolveAsset(nsSymbol).catch(() => null) : null;
      if (!nsAsset) continue;
      const nsTradeId    = `trade_${nsAsset}_${positionId}`;
      const nsAlreadyDone = await r.get(`v14:ledger:trade:${nsTradeId}`).catch(() => null);
      if (nsAlreadyDone) continue;
      const nsPnL       = noStateDeals.reduce((s, d) => s + (d.profit || 0) + (d.commission || 0) + (d.swap || 0), 0);
      const nsDirection = (!nsEntry || nsEntry.type === 'DEAL_TYPE_BUY') ? 'LONG' : 'SHORT';
      const nsOpenedAt  = nsEntry?.time ? new Date(nsEntry.time).getTime() : null;
      const nsClosedAt  = nsExit.time   ? new Date(nsExit.time).getTime()  : Date.now();
      const noStateTrade = {
        id: nsTradeId, asset: nsAsset, direction: nsDirection,
        template: null, style: null, mode: null, session: null,
        tpsHit: [], maxTP: 0,
        pnl: nsPnL, riskDollars: null,
        openedAt: nsOpenedAt || nsClosedAt, closedAt: nsClosedAt,
        dedupeKey: null,
        reconstructedClose: true, noPositionState: true, synthetic: false,
      };
      try {
        const { lookupQualityForTrade } = require('./signal-quality');
        const sq = await lookupQualityForTrade(nsAsset, null, noStateTrade.openedAt, null);
        if (sq) {
          if (sq._template)  noStateTrade.template  = sq._template;
          if (sq._dedupeKey) noStateTrade.dedupeKey = sq._dedupeKey;
        }
      } catch (_) {}
      try { await storeClosedTrade(noStateTrade); } catch (_) {}
      try { await addDailyPnL(nsPnL); } catch (_) {}
      try { await addGoalPnL(r, nsPnL); await pushGoalProgress(r, nsPnL, nsAsset); } catch (_) {}
      const nsOutcome = nsPnL > 0.5 ? '✓ WIN' : nsPnL < -0.5 ? '✗ LOSS' : '— BE';
      recordings.push({ positionId, asset: nsAsset, pnl: nsPnL, stored: true, noPositionState: true });
      await pushCommentary(nsAsset, 'trade-closed',
        `${nsOutcome} — ${nsDirection} closed (no-state recovery): ${nsPnL >= 0 ? '+' : ''}$${nsPnL.toFixed(2)}`);
      try {
        await notifyTradeClosed({ asset: nsAsset, direction: nsDirection, totalPnL: nsPnL,
          tpsHit: [], positionId, openedAt: noStateTrade.openedAt, closedAt: nsClosedAt });
      } catch (_) {}
      continue;
    }

    const positionDeals = recentDeals.filter((d) => d.positionId === positionId);
    if (positionDeals.length === 0) continue;

    const totalPnL = positionDeals.reduce((sum, d) => sum + (d.profit || 0) + (d.commission || 0) + (d.swap || 0), 0);

    const pendingList = await getPendingSetups(state.asset);
    const matchedPending = pendingList.find((p) => p.id === state.pendingId);
    if (!matchedPending) {
      // FALLBACK: pending setup was cleared before close detection ran.
      // Reconstruct from position state + broker deals so the trade is not
      // silently lost from ledger, recognition memory, and daily P&L.
      const tradeId      = `trade_${state.asset}_${positionId}`;
      const alreadyDone  = await r.get(`v14:ledger:trade:${tradeId}`).catch(() => null);
      const hasExitDeal  = positionDeals.some(d => d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT');
      if (!alreadyDone && hasExitDeal) {
        const reconstructed = {
          id: tradeId, asset: state.asset, direction: state.direction,
          template: null, style: null, mode: null, session: null,
          tpsHit: state.tpsHit || [],
          maxTP: (state.tpsHit || []).reduce((m, n) => Math.max(m, parseInt(String(n).slice(2), 10) || 0), 0),
          pnl: totalPnL, riskDollars: null,
          openedAt: state.createdAt, closedAt: Date.now(),
          dedupeKey: state.dedupeKey || null,
          reconstructedClose: true, synthetic: false,
        };
        try { await storeClosedTrade(reconstructed); } catch (_) {}
        try { await writeLedgerRecord({ state, matchedPending: null, positionDeals, positionId, extraFlags: { reconstructedClose: true } }); } catch (_) {}
        try { await addDailyPnL(totalPnL); } catch (_) {}
        try { await addGoalPnL(r, totalPnL); await pushGoalProgress(r, totalPnL, state.asset); } catch (_) {}
        recordings.push({ positionId, asset: state.asset, pnl: totalPnL, stored: true, reconstructedClose: true });
        await updatePendingSetup(state.asset, state.pendingId, { status: 'closed', finalPnL: totalPnL, closedAt: Date.now() }).catch(() => {});
        const outcome = totalPnL > 0.5 ? '✓ WIN' : totalPnL < -0.5 ? '✗ LOSS' : '— BE';
        await pushCommentary(state.asset, 'trade-closed',
          `${outcome} — ${state.direction} closed (reconstructed): ${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(2)}`);
        try {
          await notifyTradeClosed({
            asset: state.asset, direction: state.direction, totalPnL,
            tpsHit: state.tpsHit || [], positionId,
            openedAt: state.createdAt, closedAt: Date.now(),
          });
        } catch (_) {}
      }
      continue;
    }

    const closedTrade = {
      id: `trade_${state.asset}_${positionId}`,
      asset: state.asset,
      direction: state.direction,
      mode: matchedPending.setup.mode,
      // v14: day/swing style + explicit template, for the Day-vs-Swing chart.
      // style comes from the webhook decision (rules-store), carried on the
      // pending setup. Falls back to pilotRulesApplied for in-flight setups.
      style: matchedPending.setup.style
             || (matchedPending.pilotRulesApplied && matchedPending.pilotRulesApplied.style)
             || null,
      template: matchedPending.setup.template
             || (matchedPending.setup.contributingTactics || [])[0]
             || null,
      // v14: carry the entry-style label through to closed trades so the
      // Immediate-vs-Retest comparison can aggregate win-rate / count / P&L.
      // Only trades placed after this ships will have it (older ones = null).
      entryType: matchedPending.entryType || null,
      execKind: matchedPending.execKind || null,
      htfTier: matchedPending.htfTier || null,
      // v14.1: which TP rungs the trade reached (for per-template TP-hit stats)
      tpsHit: state.tpsHit || [],
      maxTP: (state.tpsHit || []).reduce((m, n) => Math.max(m, parseInt(String(n).slice(2), 10) || 0), 0),
      session: matchedPending.setup.session || getCurrentSession(),
      contributingTactics: matchedPending.setup.contributingTactics,
      timeframesInPlay: matchedPending.setup.timeframesInPlay,
      slDistance: matchedPending.setup.slDistance,
      slDistanceATR: matchedPending.setup.slDistanceATR,
      pnl: totalPnL,
      riskDollars: matchedPending.sizing.baseRisk,
      newsState: matchedPending.newsFeature ? matchedPending.newsFeature.newsState : 'none',
      highImpactWithin60min: matchedPending.newsFeature ? matchedPending.newsFeature.highImpactWithin60min : false,
      enabledTools: null,
      openedAt: state.createdAt,
      closedAt: Date.now(),
      dedupeKey: state.dedupeKey || null,
      minsIntoWindow: matchedPending.minsIntoWindow || null,
      adrConsumed: matchedPending.adrConsumed || null,
      synthetic: false,
    };

    const stored = await storeClosedTrade(closedTrade);

    // v14: write full cost breakdown to ledger (gross, commission, swap, slippage)
    try {
      await writeLedgerRecord({ state, matchedPending, positionDeals, positionId });
    } catch (e) {
      console.error('[manage-trades] ledger write failed:', e.message);
    }

    // Shadow close: stamp the signal-time advice record with actual outcome.
    // Lets the shadow log compare advice→outcome without any post-hoc adjustment.
    try {
      const _shadowKey = `v14:shadow:advice:${matchedPending.id}`;
      const _shadowRaw = await r.get(_shadowKey).catch(() => null);
      const _shadow = _shadowRaw
        ? (typeof _shadowRaw === 'string' ? safeParse(_shadowRaw) : _shadowRaw)
        : null;
      if (_shadow && !_shadow.closedAt) {
        const _outcome     = totalPnL > 0.5 ? 'WIN' : totalPnL < -0.5 ? 'LOSS' : 'BREAKEVEN';
        const _riskDollars = matchedPending.sizing?.baseRisk;
        await r.set(_shadowKey, JSON.stringify({
          ..._shadow,
          outcome:   _outcome,
          netPnl:    Math.round(totalPnL * 100) / 100,
          pnlR:      (_riskDollars > 0) ? Math.round(totalPnL / _riskDollars * 100) / 100 : null,
          closedAt:  Date.now(),
        }), { ex: 86400 * 90 }).catch(() => {});
      }
    } catch (_) {}

    // v1.3: NEW — contribute to today's realized P&L
    // Without this, dashboard's "Today realized" stays at $0 forever.
    try {
      await addDailyPnL(totalPnL);
    } catch (e) {
      console.error('[manage-trades] addDailyPnL failed:', e.message);
    }
    try {
      await addGoalPnL(r, totalPnL);
      await pushGoalProgress(r, totalPnL, state.asset);
    } catch (_) {}

    recordings.push({ positionId, asset: state.asset, pnl: totalPnL, stored });

    await updatePendingSetup(state.asset, state.pendingId, {
      status: 'closed',
      finalPnL: totalPnL,
      closedAt: Date.now(),
    });

    const outcome = totalPnL > 0.5 ? '✓ WIN' : totalPnL < -0.5 ? '✗ LOSS' : '— BE';
    await pushCommentary(state.asset, 'trade-closed',
      `${outcome} — ${state.direction} closed: ${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(2)}`);

    try {
      const tpsHit    = state.tpsHit || [];
      const _tmpl     = matchedPending.setup?.template || null;
      const _isV20    = SPECIALIST_SIGNALS.includes(_tmpl);

      // ─── CARD MODE: the card's LAST state IS the close message ───────
      // One message per trade, start to finish. If the edit fails for any
      // reason notifyTradeCard posts a fresh card instead, so the close can
      // never be lost - which is why it is safe to suppress the per-event
      // close notifications below rather than send both.
      if (_qbSettings.tgMode === 'card' && state.tgCardId) {
        const _lastDeal = positionDeals[positionDeals.length - 1] || {};
        const _exitPx = [_lastDeal.price, _lastDeal.closePrice]
          .find((v) => typeof v === 'number' && isFinite(v));
        await notifyTradeCard({
          positionId, messageId: state.tgCardId,
          asset: state.asset, direction: state.direction,
          entry: state.entry, exit: _exitPx == null ? null : _exitPx,
          lot: state.originalLot || null,
          riskDollars: (matchedPending.sizing && matchedPending.sizing.baseRisk)
            || null,
          signal: (matchedPending.setup && matchedPending.setup.zoneType)
            || null,
          peakUsd: state.dladPeakUsd == null ? null : state.dladPeakUsd,
          rung: state.dladRung || 0,
          stepUsd: 0, finalUsd: 0,
          closedUsd: totalPnL,
          heldMs: state.createdAt ? (Date.now() - state.createdAt) : null,
          status: 'closed',
        });
      } else if (_isV20) {
        const _zoneType = matchedPending.setup?.zoneType || null;
        await notifySpecialistTradeClosed({
          asset:       state.asset,
          direction:   state.direction,
          template:    _tmpl,
          zoneType:    _zoneType,
          session:     matchedPending.setup?.session || null,
          totalPnL,
          tpsHit,
          riskDollars: matchedPending.sizing?.baseRisk || null,
          positionId,
          openedAt:    state.createdAt,
        });
      } else {
        const isCleanSLHit = tpsHit.length === 0 && totalPnL < -0.5;
        if (isCleanSLHit) {
          const lastSL = state.slMoves && state.slMoves.length > 0
            ? state.slMoves[state.slMoves.length - 1].newSL
            : matchedPending.slPrice;
          await notifySLHit({
            asset:       state.asset,
            direction:   state.direction,
            slPrice:     lastSL,
            dollarsLost: totalPnL,
            positionId,
            riskDollars: matchedPending.sizing?.baseRisk || null,
            openedAt:    state.createdAt,
          });
        } else {
          await notifyTradeClosed({
            asset:       state.asset,
            direction:   state.direction,
            totalPnL,
            tpsHit,
            positionId,
            openedAt:    state.createdAt,
            closedAt:    Date.now(),
            template:    _tmpl,
            session:     matchedPending.setup?.session    || null,
            riskDollars: matchedPending.sizing?.baseRisk  || null,
          });
        }
      }
    } catch (_) {}
  }

  return recordings;
}

// =================================================================
// MAIN ENTRY POINT
// =================================================================

// Cheap Redis-only pre-check — returns false only when certain there is nothing
// to manage or record, avoiding a MetaAPI call on idle ticks.
async function hasAnyWork(r) {
  // If we have recently-seen position IDs we must verify they're still open.
  const knownRaw = await r.get('v12:positions:known').catch(() => null);
  const known = safeParse(knownRaw) || [];
  if (known.length > 0) return true;

  // No known positions — check if any asset has a placed/filled pending setup.
  const wlRaw = await r.get('v12:watchlist').catch(() => null);
  const watchlist = safeParse(wlRaw) || [];
  if (watchlist.length === 0) return false;

  const raws = await Promise.all(
    watchlist.map((asset) => r.get(`v12:watcher:${asset}:pending`).catch(() => null))
  );
  return raws.some((raw) => {
    const setups = safeParse(raw) || [];
    return setups.some((s) => s.status === 'placed' || s.status === 'filled');
  });
}

async function runManageTick() {
  if (!isTradingEnabled()) {
    return { ts: Date.now(), tradingEnabled: false };
  }

  // Keep the balance cache warm so sizing can never fall back to the
  // hardcoded 10000 in webhook.js getCapitalFast(). Self-rate-limited to
  // once per 15 min inside refreshBalanceCache().
  //
  // This sits ABOVE the hasAnyWork() gate on purpose: the gap it closes
  // happens precisely when we are flat and nothing else contacts MetaAPI.
  // It is placed BELOW isTradingEnabled() so the kill switch still means
  // "no broker contact at all".
  let heartbeat = 'error';
  try { heartbeat = await refreshBalanceCache(); } catch (_) {}

  // ─── FTMO EQUITY SNAPSHOT ────────────────────────────────────────────
  // The FTMO guard runs inside the webhook, where a slow broker call costs the
  // trade outright. So it never contacts MetaAPI itself - it reads a snapshot,
  // and this is where the snapshot is written.
  //
  // COSTS NOTHING EXTRA: balance comes from the cache the heartbeat above
  // already maintains, and floating P&L is summed from positions this tick has
  // already fetched. No additional broker request anywhere.
  //
  // Written TWICE per tick on purpose. Here it covers the FLAT case, where the
  // hasAnyWork() gate below returns early and positions are never fetched - and
  // flat means floating is zero, so balance alone is the correct equity. The
  // second write, after fetchPositions, adds real floating P&L when a trade is
  // open. Fully wrapped: this is a reporting side-effect and must never be able
  // to break the trade manager.
  const _snapWrite = async (redis, floating) => {
    try {
      if (!redis) return;
      const raw = await redis.get('v13:account:balance');
      const bal = parseFloat(raw);
      if (!bal || !isFinite(bal)) return;
      await redis.set('v20:ftmo:equity_snapshot',
        JSON.stringify({ balance: bal, equity: bal + (floating || 0), ts: Date.now() }));
    } catch (_) { /* never throw out of a snapshot write */ }
  };

  // Skip MetaAPI entirely when Redis confirms nothing is open or pending.
  const r = getRedis();
  await _snapWrite(r, 0);
  if (r) {
    const hasWork = await hasAnyWork(r);
    if (!hasWork) {
      return { ts: Date.now(), tradingEnabled: true, skipped: 'no-active-positions', heartbeat };
    }
  }

  const positions = await fetchPositions();
  if (positions === null) {
    console.warn('[manage-trades] broker positions fetch failed — skipping tick to preserve state');
    return {
      ts: Date.now(),
      tradingEnabled: true,
      skipped: 'broker-positions-unavailable',
    };
  }

  // Now that positions are known, rewrite the snapshot with real floating P&L.
  // FTMO counts unrealised P&L toward the daily loss, so a trade running toward
  // its stop has to be visible to the guard BEFORE it closes.
  try {
    const _floating = positions.reduce(
      (s, p) => s + (p.profit || p.unrealizedProfit || 0) + (p.swap || 0), 0);
    await _snapWrite(r, _floating);
  } catch (_) {}

  const managedPositions = positions.filter((p) => p.comment && (
    p.comment.startsWith('QB-V12-') ||
    p.comment.startsWith('QB-V13-') ||
    p.comment.startsWith('QB-V20-')
  ));

  const manageResults = await Promise.all(managedPositions.map(managePosition));

  const openIds = positions.map((p) => p.id);
  const recordings = await detectAndProcessClosed(openIds);

  const watched = await checkAllWatchedSetups().catch((e) => ({ error: e.message }));

  // All trade-management work is done. Build result before the evaluator runs so
  // a slow candle fetch or error can never corrupt the manage-tick return value.
  const result = {
    ts: Date.now(),
    tradingEnabled: true,
    openCount: managedPositions.length,
    manageResults,
    closedAndRecorded: recordings,
    watched,
  };

  return result;
}


// ── Backfill helpers for orphaned closed positions ────────────────────────────
// An orphaned position is one where detectAndProcessClosed ran AFTER the pending
// setup was already cleared, causing ledger/recognition writes to be skipped.
// Call action=backfill-orphaned to recover those trades from MetaAPI history.

async function fetchOrphanedDeals(positionIds) {
  const token     = process.env.METAAPI_TOKEN;
  const accountId = process.env.METAAPI_ACCOUNT_ID;
  const region    = process.env.METAAPI_REGION || 'london';
  const since     = new Date(Date.now() - 30 * 86400000).toISOString();
  const until     = new Date().toISOString();
  const url = `https://mt-client-api-v1.${region}.agiliumtrade.ai/users/current/accounts/${accountId}/history-deals/time/${since}/${until}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch(url, {
      headers: { 'auth-token': token, 'Accept': 'application/json' },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) { const t = await resp.text().catch(() => ''); throw new Error(`MetaAPI ${resp.status}: ${t.slice(0, 120)}`); }
    const deals  = await resp.json();
    if (!Array.isArray(deals)) throw new Error('non-array from MetaAPI history');
    const wanted = new Set(positionIds.map(String));
    const byPos  = {};
    for (const d of deals) {
      if (!d.positionId || !wanted.has(String(d.positionId))) continue;
      if (d.type === 'DEAL_TYPE_BALANCE' || d.type === 'DEAL_TYPE_CREDIT') continue;
      (byPos[String(d.positionId)] = byPos[String(d.positionId)] || []).push(d);
    }
    return byPos;
  } catch (e) {
    clearTimeout(timer);
    throw e;
  }
}

async function backfillOrphanedPositions(positionIds) {
  const r = getRedis();
  if (!r) throw new Error('no-redis');
  const dealsByPos = await fetchOrphanedDeals(positionIds);
  const results    = [];

  for (const positionId of positionIds) {
    const deals = dealsByPos[String(positionId)];
    if (!deals || deals.length === 0) {
      results.push({ positionId, status: 'no-deals-in-30d' });
      continue;
    }
    // Guard: require at least one exit deal. Without one the position is still
    // open and pnl would be 0 — writing a close record would be premature.
    const hasExit = deals.some(d => d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT');
    if (!hasExit) {
      results.push({ positionId, status: 'position-still-open' });
      continue;
    }
    const stateRaw = await r.get(POSITION_STATE_KEY(positionId)).catch(() => null);
    const state    = safeParse(stateRaw);
    if (!state) {
      results.push({ positionId, status: 'no-position-state' });
      continue;
    }
    const tradeId    = `trade_${state.asset}_${positionId}`;
    const existLedger = await r.get(`v14:ledger:trade:${tradeId}`).catch(() => null);
    if (existLedger) {
      results.push({ positionId, status: 'already-in-ledger', tradeId });
      continue;
    }
    const totalPnL = deals.reduce((s, d) => s + (d.profit || 0) + (d.commission || 0) + (d.swap || 0), 0);
    const closed   = {
      id: tradeId, asset: state.asset, direction: state.direction,
      template: null, style: null, mode: null, session: null,
      tpsHit: state.tpsHit || [],
      maxTP: (state.tpsHit || []).reduce((m, n) => Math.max(m, parseInt(String(n).slice(2), 10) || 0), 0),
      pnl: totalPnL, riskDollars: null,
      openedAt: state.createdAt, closedAt: Date.now(),
      dedupeKey: state.dedupeKey || null,
      reconstructedClose: true, synthetic: false,
    };
    let recogOk = false;
    try { await storeClosedTrade(closed); recogOk = true; } catch (_) {}
    let ledgerResult;
    try {
      ledgerResult = await writeLedgerRecord({
        state, matchedPending: null, positionDeals: deals, positionId,
        extraFlags: { reconstructedClose: true },
      });
    } catch (e) {
      ledgerResult = { error: e.message };
    }
    try { await addDailyPnL(totalPnL); } catch (_) {}
    try { await addGoalPnL(r, totalPnL); } catch (_) {}
    results.push({
      positionId, status: 'backfilled', tradeId,
      asset: state.asset, pnl: Math.round(totalPnL * 100) / 100,
      tpsHit: state.tpsHit || [], recogOk, ledger: ledgerResult,
    });
  }
  return results;
}

// ── Force-record from MetaAPI deal history ────────────────────────────────────
// Recovery path for trades that were never stored in recognition memory because
// position state was never created (e.g. BTC slippage pushed fill past TP1 →
// managePosition rejected the pending setup → no state → detectAndProcessClosed
// silently dropped it). Works without position state — reconstructs from deals only.

async function forceRecordFromHistory(positionIds, overrides = {}) {
  const r = getRedis();
  if (!r) throw new Error('no-redis');
  const dealsByPos = await fetchOrphanedDeals(positionIds);
  const results    = [];

  for (const positionId of positionIds) {
    const deals = dealsByPos[String(positionId)];
    if (!deals || deals.length === 0) {
      results.push({ positionId, status: 'no-deals-in-30d' });
      continue;
    }

    const entryDeal = deals.find(d => d.entryType === 'DEAL_ENTRY_IN');
    const exitDeal  = deals.find(d => d.entryType === 'DEAL_ENTRY_OUT' || d.entryType === 'DEAL_ENTRY_INOUT');
    if (!exitDeal) {
      results.push({ positionId, status: 'no-exit-deal' });
      continue;
    }

    const totalPnL = deals.reduce((s, d) => s + (d.profit || 0) + (d.commission || 0) + (d.swap || 0), 0);

    const symb  = ((entryDeal || deals[0]) || {}).symbol || '';
    const asset = symb ? await resolveAsset(symb).catch(() => null) : null;
    if (!asset) {
      results.push({ positionId, status: 'cannot-resolve-asset', symbol: symb });
      continue;
    }

    // BUY deal at entry = LONG position
    const direction = (!entryDeal || entryDeal.type === 'DEAL_TYPE_BUY') ? 'LONG' : 'SHORT';

    const openedAt = entryDeal?.time ? new Date(entryDeal.time).getTime() : null;
    const closedAt = exitDeal.time   ? new Date(exitDeal.time).getTime()  : Date.now();

    const tradeId = `trade_${asset}_${positionId}`;
    const closed  = {
      id: tradeId, asset, direction,
      template: null, style: null, mode: null, session: null,
      tpsHit: [], maxTP: 0,
      pnl: totalPnL, riskDollars: null,
      openedAt: openedAt || closedAt, closedAt,
      dedupeKey: null,
      reconstructedClose: true, synthetic: false,
    };

    // Apply caller-supplied overrides first (e.g. template passed via ?template= query param).
    if (overrides.template)  closed.template  = overrides.template;
    if (overrides.dedupeKey) closed.dedupeKey = overrides.dedupeKey;

    // Enrich with SQ record to get dedupeKey (and template if not overridden).
    // Uses provided template for a tighter join; falls back to asset+time only.
    try {
      const { lookupQualityForTrade } = require('./signal-quality');
      const sq = await lookupQualityForTrade(asset, closed.template || null, closed.openedAt, closed.dedupeKey || null);
      if (sq) {
        if (sq._template  && !closed.template)  closed.template  = sq._template;
        if (sq._dedupeKey && !closed.dedupeKey) closed.dedupeKey = sq._dedupeKey;
      }
    } catch (_) {}

    let recogOk = false;
    try { await storeClosedTrade(closed); recogOk = true; } catch (e) {
      results.push({ positionId, status: 'store-failed', error: e.message });
      continue;
    }

    results.push({
      positionId, status: 'recorded', tradeId,
      asset, direction,
      pnl:      Math.round(totalPnL * 100) / 100,
      openedAt, closedAt, recogOk,
    });
  }
  return results;
}

// ─── THE FAST SWEEP, 2026-12-17 ─────────────────────────────────────────────
// HIS REQUIREMENT: "now we have to work on the signal speed because any delay
// will cost us money because i did happen before twice and we lost so now the
// trade management has to have no delays or we will be fucked."
//
// Vercel cron fires at most ONCE A MINUTE — the `* * * * *` in vercel.json is
// already the platform floor — and a single pass per invocation takes a few
// seconds, so the position is UNWATCHED for the remaining ~55. That window is
// not cosmetic. Until a rung clears, the trade still sits on its ORIGINAL
// stop, so a spike that reaches the rung and gives it back inside the same
// minute banks NOTHING. Once a stop or target IS placed the broker enforces it
// with zero delay, so the whole of the delay is in how late we notice.
// Sweeping inside the invocation is the only lever that does not need a cron
// the platform will not give.
//
// ★ IT COSTS COMPUTE, SO IT RUNS ONLY WHEN THERE IS SOMETHING TO WATCH. The
// first pass always runs; if it reports openCount 0 the function returns
// immediately, exactly as before. That is the overwhelming majority of
// minutes. Compute is spent only while a real position is live — which is
// precisely when the delay is what costs him money.
// MANAGE_SWEEP_MS=0 disables the sweep with an env var, no deploy needed.
const MANAGE_SWEEP_MS        = Number(process.env.MANAGE_SWEEP_MS || 5000);
// Below vercel.json's maxDuration of 60s for this function on purpose: the
// platform KILLS the invocation at 60, and being killed mid-modify is worse
// than one missed pass.
// ★ THE BUDGET IS DERIVED, NOT CHOSEN. The platform kills this function at
// vercel.json's maxDuration and the kill lands mid-flight, so the sweep has
// to be able to start one more pass, sleep, then absorb one WORST-CASE broker
// timeout and still finish inside the limit. Picking 45s by hand failed
// exactly that arithmetic (45 + 5 + 14 = 64 > 60) and the audit caught it.
// Both mirrors below are asserted against their real sources in audit §15, so
// changing vercel.json or broker.js without changing this is a FAIL, not a
// silent overrun.
const MANAGE_MAX_DURATION_MS = 60000;   // mirrors vercel.json functions entry
const MANAGE_WORST_BROKER_MS = 14000;   // mirrors broker.js BROKER_TIMEOUT_MS
const MANAGE_SWEEP_BUDGET_MS = Number(process.env.MANAGE_SWEEP_BUDGET_MS
  || (MANAGE_MAX_DURATION_MS - MANAGE_SWEEP_MS - MANAGE_WORST_BROKER_MS));
// ⚠ RESIDUAL, AND IT IS NOT ZERO. A 41s budget against a 60s cron leaves the
// last ~19s of each minute covered only by the next invocation's first pass,
// so the worst-case blind window is ~5s for most of the minute and ~20s once
// per minute - against ~57s before. Closing it completely means raising
// maxDuration for this function in vercel.json (120s would cover the whole
// minute with overlap), which is a billing and plan-tier decision, not a code
// one: Vercel caps Node functions at 60s on Hobby and 300s on Pro.

module.exports = async (req, res) => {
  if (applyCors(req, res)) return;
  try {
    const action = (req.query && req.query.action) || '';

    // ── Manual position actions from the dashboard ──────────────────────────
    // The BE / 50% / ✕ buttons in the positions table were wired in the UI but
    // POSTed to /api/manage — a route that does not exist, so every click 404'd
    // silently. These three actions are that missing backend.
    //
    // Live money: each requires POST + an explicit positionId, and operates only
    // on a position the broker currently reports. Nothing is inferred.
    if (action === 'be' || action === 'partial' || action === 'close') {
      if (req.method !== 'POST') {
        return res.status(405).json({ ok: false, error: `${action} requires POST` });
      }
      const positionId = String((req.query && req.query.positionId) || (req.body && req.body.positionId) || '');
      if (!positionId) return res.status(400).json({ ok: false, error: 'missing positionId' });

      const positions = await fetchPositions();
      const pos = (positions || []).find(p => String(p.id) === positionId);
      if (!pos) return res.status(404).json({ ok: false, error: 'position not found', positionId });

      if (action === 'close') {
        const r = await partialClose(positionId, pos.volume);
        return res.status(r.ok ? 200 : 500).json({ ...r, action, positionId, closedLot: pos.volume });
      }

      if (action === 'partial') {
        // Round DOWN to the 0.01 lot step so we can never try to close more
        // than is open; floor at the broker minimum.
        const half = Math.max(0.01, Math.floor((pos.volume / 2) * 100) / 100);
        if (half >= pos.volume) {
          return res.status(400).json({ ok: false, error: 'position too small to halve', volume: pos.volume });
        }
        const r = await partialClose(positionId, half);
        return res.status(r.ok ? 200 : 500).json({ ...r, action, positionId, closedLot: half });
      }

      // be — move SL to entry, leave TP untouched
      const asset = pos.assetId || await resolveAsset(pos.symbol);
      if (!asset) return res.status(400).json({ ok: false, error: 'cannot resolve asset', symbol: pos.symbol });
      const entry = pos.openPrice;
      if (!(entry > 0)) return res.status(400).json({ ok: false, error: 'no open price on position' });
      const r = await modifyPosition(positionId, entry, pos.takeProfit || null, asset);
      return res.status(r.ok ? 200 : 500).json({ ...r, action, positionId, newSL: entry });
    }

    if (action === 'today-pnl') {
      return res.status(200).json(await getTodayRealized());
    }
    if (action === 'backfill-orphaned') {
      const key = String((req.query && req.query.key) || '');
      if (!process.env.WEBHOOK_API_KEY || key !== process.env.WEBHOOK_API_KEY) {
        return res.status(401).json({ ok: false, error: 'unauthorized -- pass ?key=WEBHOOK_API_KEY' });
      }
      const rawIds = req.query.ids
        ? String(req.query.ids).split(',').map(s => s.trim()).filter(Boolean)
        : ['307572483', '300390977'];
      return res.status(200).json({ ok: true, results: await backfillOrphanedPositions(rawIds) });
    }
    if (action === 'force-record') {
      const key = String((req.query && req.query.key) || '');
      if (!process.env.WEBHOOK_API_KEY || key !== process.env.WEBHOOK_API_KEY) {
        return res.status(401).json({ ok: false, error: 'unauthorized -- pass ?key=WEBHOOK_API_KEY' });
      }
      const rawIds = req.query.ids
        ? String(req.query.ids).split(',').map(s => s.trim()).filter(Boolean)
        : [];
      if (!rawIds.length) return res.status(400).json({ ok: false, error: 'ids required' });
      const overrides = {};
      if (req.query.template) overrides.template  = String(req.query.template).trim();
      if (req.query.dedupeKey) overrides.dedupeKey = String(req.query.dedupeKey).trim();
      return res.status(200).json({ ok: true, results: await forceRecordFromHistory(rawIds, overrides) });
    }
    // ── THE FAST SWEEP. See the note above the constants. ──────────────
    const _sweepT0 = Date.now();
    let result = await runManageTick();
    let _sweeps = 1;
    // ★ THE WORST PASS SEEN, NOT THE LAST ONE. Using the last pass is a real
    // overrun: a 2s pass sets the estimate to 2s, the check lets another pass
    // start at t=40s, and if THAT one hits a 14s broker timeout the
    // invocation crosses 60s and the platform kills it mid-flight. The worst
    // observed duration is the only estimate that cannot be talked down by a
    // lucky pass.
    let _worstPassMs = Date.now() - _sweepT0;
    if (MANAGE_SWEEP_MS > 0 && result && result.openCount > 0) {
      while (Date.now() - _sweepT0 + MANAGE_SWEEP_MS + _worstPassMs
             < MANAGE_SWEEP_BUDGET_MS) {
        await new Promise((r) => setTimeout(r, MANAGE_SWEEP_MS));
        const _p0 = Date.now();
        // runManageTick is already required to be safe to repeat — the cron
        // has always called it on a fixed interval, every TP is guarded by
        // state.tpsHit, every stop move by an improves-only check, and every
        // notification by sendOnce. Sweeping changes the RATE, not the
        // contract.
        const _r = await runManageTick();
        _worstPassMs = Math.max(_worstPassMs, Date.now() - _p0);
        _sweeps += 1;
        // The LAST pass is the current truth, so it is what gets returned.
        if (_r) result = _r;
        // Nothing left to watch — stop paying for passes.
        if (!_r || !(_r.openCount > 0)) break;
      }
    }
    return res.status(200).json({
      ...result, sweeps: _sweeps, sweptMs: Date.now() - _sweepT0,
      sweepEveryMs: MANAGE_SWEEP_MS, worstPassMs: _worstPassMs,
    });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};

module.exports.runManageTick             = runManageTick;
module.exports.getTodayRealized          = getTodayRealized;
module.exports.managePosition            = managePosition;
module.exports.backfillOrphanedPositions = backfillOrphanedPositions;