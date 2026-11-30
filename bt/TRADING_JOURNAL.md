# GOLD DESK — live, forward-only, 24h

**Opened 2026-11-30. Account $103,054.18 (+$3,054). Phase 1 needs +$6,946.**

---

## ⬛ STATE — READ THIS FIRST, UPDATE IT LAST

Every scheduled run starts with **no memory of any previous run**. This block
is the only continuity. If it is stale or contradicts the log, trust the log
and fix this block.

```
LAST_RUN_UTC:     2026-11-30 17:32 (London close, stand aside)
SPOT_AT_LAST_RUN: 3633
MARKET:           open
OPEN_POSITION:    none
RESTING_ORDERS:   CALL-1, CALL-2, CALL-3  (all unfilled, see OPEN CALLS)
TRADES_TODAY:     0
LOSERS_TODAY:     0
WEEK_PNL:         $0
DESK_HALTED:      no
NEXT_RISK_EVENT:  Tue 1 Dec 15:00 UTC ISM Mfg + JOLTS (high) - no opens 14:30-15:30
```

**Hard gates, checked against the block above before anything else:**

| if | then |
|---|---|
| `MARKET` is closed or halted | log one line, exit. No analysis. |
| `OPEN_POSITION` is not none | manage only. **Never open a second position.** |
| `LOSERS_TODAY` >= 2 | **desk is shut for the day.** Log and exit. |
| `WEEK_PNL` <= -$4,120 | **desk is shut for the week.** Log and exit. |
| `TRADES_TODAY` >= 2 | no new calls today unless one closed in profit. |
| a call is already in `RESTING_ORDERS` | **do not re-post it.** It is live. |

**Market hours (UTC):** opens Sun 22:00, closes Fri 21:00. Daily halt
22:00–23:00. Inside the halt, or at a weekend: log and exit.

---

## ⏰ THE SESSION CLOCK — why this is not an hourly job

The desk runs **when new information arrives**, not on a clock. An hourly
cron is an arbitrary rhythm that matches nothing the market does, and since
every call rests as a limit order, **checking more often buys nothing on
execution and costs discipline** — 24 looks a day is 24 chances to invent a
trade that is not there.

| UTC | what changed since the last look |
|---|---|
| **22:00** | week open / Sydney / the COMEX halt boundary |
| **00:00** | Tokyo proper — Asia's range starts to form |
| **07:00** | Frankfurt — Europe's first print, Asia's range is now history |
| **08:00** | London — the deepest liquidity of the day arrives |
| **12:00** | London afternoon, pre-US positioning |
| **13:25** | **before** the US data window, not after |
| **14:00** | New York — equities open, COMEX at full tilt |
| **17:00** | London close — the day's real range is set |
| **20:00** | NY close, position squaring |

Each run arrives knowing what the previous session did. That context is what
produces a trade; a look at 03:00 with nothing changed produces noise.

## 📰 NEWS — for RISK, never for DIRECTION

Source (keyless, already used by this repo's `news-filter.js`):
`https://nfs.faireconomy.media/ff_calendar_thisweek.json`

**This project has already measured the honest use.** News predicts
**magnitude, not direction**, and the live ±1h directional block cost
**−20.77 R over 13 months**. So the calendar is not an edge and must never
be traded as one. Its only jobs:

1. **Do not open** inside 30 minutes of a High-impact USD release. A 20-pt
   stop is noise against an NFP print.
2. **If a position is open** into one, say so explicitly and size the warning
   to the stop distance. The decision to hold is the owner's, not the desk's.
3. **Know when the quiet is** — a week with no releases is a range week, and
   a range week is when fading the edges works.

**This week:** ~~Mon–Thu carry no high-impact USD events~~ — WRONG, the
TradingView calendar shows **ISM Manufacturing + JOLTS, Tue 1 Dec 15:00 UTC,
high importance**. Check the calendar each run; do not trust this line. **NFP lands
Friday 4 Dec 13:30 UTC**, on the last of the four trading days. So the plan
is a range week into one violent Friday.

---

## THE RULES OF THIS TEST

1. **Forward only.** Every call is written here, timestamped, **before** the
   bars that resolve it exist. I have read gold's entire history, so a call
   made on a chart that already exists is unfalsifiable — the same defect
   that killed the learned exit policy. This is the only version where the
   answer means anything.
2. **Entry, stop, target and size stated up front.** No "I would have". If a
   level is not hit, the trade does not count — in either direction.
3. **Calls are placed as RESTING LIMIT ORDERS with the stop attached.** This
   is what makes a 24h desk real: the order sits at its price and fills at
   3am whether anyone is watching or not. The schedule exists to *see* and to
   *revise*, not to execute. A desk that must be awake to earn is not a desk.
4. **The bot trades the same week, same instrument.** Head to head.
5. Scored on dollars, max drawdown, and whether Phase 1 clears without a
   breach. Not on win rate.

**FTMO reality:** 2-step needs a **minimum 4 trading days per phase**. Both
phases in one week is impossible — 8 days minimum, 4 available. The accepted
bar is **Phase 1, +$6,946, in four trading days.**

---

## THE MARKET (as read 2026-11-30, revise when structure changes)

Gold crashed **4149 → 3426** in three weeks, then began basing. This is a
**range, not a trend**.

| level | why it matters |
|---|---|
| **3703.98** | Mon 30 Nov high — **3rd** rejection of 3684–3704 |
| 3689.08 / 3684.87 | Nov 23 and Nov 27 highs — the other two |
| **3654** | the magnet: weekend pin, Fri close, keeps pulling price back |
| **3609.20** | Mon 30 Nov low |
| 3546–3567 | Nov 25/26 shelf |
| **3426.48** | cycle low |

Above SMA10 (3599), below SMA20 (3706) and SMA50 (3916). ADR 86.
**Three failed pushes into 3684–3704 is distribution.** But Nov 23 and 27
both ripped off the lows, so short is not free either.

**Fade the edges. Never trade the middle.** 3620–3680 is where Monday's
four-hour box lived and it paid nothing — and it is exactly where the bot
operates.

## WHERE THE EDGE IS — AND IT IS NOT PREDICTION

Nobody knows where gold goes. The difference from the bot is **where the stop
sits**: the bot's is ~50 pts (the width of an opening range) and its ladder
caps at **+$3,000 = 0.73R** at 4% risk — it risks $4,122 to make $3,000 and
survives on win rate. Mine is ~20 pts, anchored to a level price has just
visibly rejected, so the same move pays **4R**.

**Two clean 4R trades at 1% risk = +$8,240.** That clears Phase 1. The
geometry has to be right twice; I do not have to be right often.

---

## OPEN CALLS — resting, posted 2026-11-30 15:30 UTC

### CALL 1 — SHORT the third rejection *(primary)*
- Zone **3688–3704**. Trigger: a 15m **rejection close** back below 3688
  after tagging 3690+. Never short strength without the rejection close.
- **Stop 3712** · T1 **3654** · T2 **3609** · T3 **3560**
- Risk ~20 pts → **T2 = 4.0R, T3 = 6.5R**. Size 1% = 0.51 lot. T2 ≈ **+$4,120**

### CALL 2 — LONG the shelf *(secondary)*
- Zone **3550–3567**. Trigger: a 15m rejection close back above 3560.
- **Stop 3534** · T1 **3609** · T2 **3654**
- Risk ~26 pts → T2 = 3.6R. Size 1% = 0.40 lot. T2 ≈ **+$3,700**

### CALL 3 — SHORT the breakdown *(continuation only)*
- Trigger: a 15m **close below 3609**, then short the retest **3612–3618**.
- **Stop 3632** · T1 **3567** · T2 **3546**
- Risk ~18 pts → T2 = 3.8R. Size 1% = 0.57 lot. T2 ≈ **+$3,900**

### STAND ASIDE
**3620–3680 with no level in play.** Most of the week will be here and the
correct action is nothing.

### HARD RISK RULES
- **1% per trade** ($1,030). Two losers in a day → **stop for the day**.
- **Max 1 open position.** No pyramiding into a loser, ever.
- **−4% on the week → stop.** That is 40% of the 10% floor spent.
- No new entry within 10 minutes of a scheduled US release.
- **Never widen a stop. Never raise size after a loss.**

---

## SCOREBOARD

| | trades | $ | max DD | Phase 1 |
|---|---|---|---|---|
| **Claude** | 0 | $0 | — | needs +$6,946 |
| **The bot** | 0 | $0 | — | needs +$6,946 |

## LOG

- **2026-11-30 15:30 UTC** — journal opened, 3 calls posted, all unfilled.
  Bot: 0 trades since 27 Nov. Its FRB short was blocked because the
  Asian-low confirmation it requires arrived at 12:00, one hour after its
  11:00 window shut — it missed a −95pt day by 2.82 points.
- **2026-11-30 17:05 UTC** — spot 3628, drifting down from 3640. Nothing
  triggered: CALL 3 needs a 15m close below 3609 and we are 19 points above
  it. Stand aside.
- **2026-11-30 17:15 UTC** — desk re-cut from hourly to **session-based**,
  his call and it is the right one: with the calls resting as limit orders,
  latency is irrelevant and extra looks only invite overtrading. Nine runs a
  day at the moments information actually changes, plus the Sunday open.
  Calendar wired for RISK only. Noted: **no high-impact USD data Mon–Thu,
  NFP Friday 13:30 UTC** — a range week into one violent Friday, which is
  the regime fading the edges is built for.
- **2026-11-30 17:08 UTC** — London-close run **ABORTED: no data**.
  `.env` has no `TWELVEDATA_API_KEY`, so no prices were fetched and no
  decision was made. STATE left unchanged; CALL-1/2/3 still resting as
  posted. Fix the key before the 20:00 run.
- **2026-11-30 17:12 UTC** — London-close run **ABORTED: no data**. Key now
  found in `.env.fresh`, but the environment's network policy **refuses
  `api.twelvedata.com`** (proxy 403), and `nfs.faireconomy.media` too. No
  prices, no calendar, no decision. STATE unchanged; CALL-1/2/3 still resting
  as posted. Fix: add both hosts to the cloud environment's Allowed domains
  before the 20:00 run.
- **2026-11-30 diag** — TradingView MCP probe (read-only). Gold alert
  "QB GOLD . XAUUSD" (id 5343008269, OANDA:XAUUSD 15m, Pine alert) is
  **ACTIVE, no expiry**; last fired 27 Nov 08:15 UTC (BUY, webhook 202) — it
  has simply not triggered since. Existing alerts run the script version they
  were created with, so the pasted fix is NOT live until the alert is
  recreated on the new version. `mcp-tv-get-ohlcv` serves XAUUSD bars (replaces
  Twelve Data); `mcp-tv-get-economic-calendar` confirms NFP Fri 4 Dec 13:30 UTC.
  Alert payloads carry the webhook apiKey in clear text: rotate it.
- **2026-11-30 17:32 UTC** — London close. Spot **3633** (OANDA:XAUUSD via
  TradingView MCP, data restored). Handover: London ranged **3608.63–3665.85**;
  at 14:30 it swept Monday's low 3609.20 by 0.6 pts on a wick (15m close
  3615.81), ripped 50 pts to 3661 by 15:15, failed there and has sat
  mid-range 3625–3646 since — closed in the middle, no conviction. Decision:
  **STAND ASIDE.** No closed 15m bar below 3609 (lowest close 3614.78), so
  CALL-3 never armed; nothing since posting came near 3688 (CALL-1) or 3567
  (CALL-2). Price is in the 3620–3680 no-trade box. Levels unchanged — the
  0.6-pt undercut does not move an edge. Calendar correction: ISM + JOLTS Tue
  15:00 UTC are high-importance.
- **2026-11-30 18:00 UTC** — TradingView MCP probe (read-only). Gold alert
  "QB GOLD . XAUUSD" (id 5343008269, 15m, OANDA:XAUUSD) is **ACTIVE, no
  expiry**; last fired 27 Nov 08:15 UTC (LONG, webhook 202) — matches the
  backend. Not paused/expired/deleted: the alert simply hasn't triggered.
  Likely cause of "no label": a TV alert stays bound to the script version it
  was created on, so a pasted fix needs the alert re-created. MCP get_ohlcv
  serves XAUUSD candles (replaces twelvedata); economic calendar confirms NFP
  Fri 4 Dec 13:30 UTC, plus ISM/JOLTS Tue 15:00, ISM Svcs Thu 15:00.
