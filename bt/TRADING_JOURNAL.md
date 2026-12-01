# GOLD DESK — CLAUDE vs THE BOT · live paper, one week

**Opened 2026-11-30. Notional $103,054. Phase 1 target +$6,946.**
**Both sides trade the same market, same week. Scored on dollars and drawdown.**

---

## ⬛ STATE — READ FIRST, UPDATE LAST

Every scheduled run starts with **no memory of any previous run**. This block
is the only continuity. If it is stale or contradicts the LOG, trust the LOG
and fix this block.

```
LAST_RUN_UTC:     2026-12-01 00:15
SPOT_AT_LAST_RUN: 3612
MARKET:           open (Tokyo). Tue 1 Dec: no entries 14:30-15:30 (ISM Mfg + JOLTS 15:00)
OPEN_POSITION:    none
RESTING_ORDERS:   CALL-A, CALL-B, CALL-C, CALL-D  (all unfilled)
TRADES_TODAY:     0
LOSERS_TODAY:     0
WEEK_PNL:         $0
DESK_HALTED:      no
RISK_PER_TRADE:   2% = $2,061   <-- size ONLY from "THE LOT TABLE AT 2%"
```

| if | then |
|---|---|
| `MARKET` closed/halted | log one line, exit |
| `OPEN_POSITION` not none | **manage only. Never a second position.** |
| `LOSERS_TODAY` >= 2 | **shut for the WEEK** - at 2% two losers IS −4% |
| `WEEK_PNL` <= -$4,120 | **shut for the week** |
| a call is in `RESTING_ORDERS` | it is LIVE — **do not re-post it** |

Hours (UTC): opens Sun 22:00, closes Fri 21:00, daily halt 22:00–23:00.

---

## 🔒 THE HONESTY RULES — this is the whole point

He said: *"it has to be honest no cheating, when you enter a trade let me
know and when you get out as well."* So:

1. **Every entry and every exit is a git commit, pushed to GitHub, BEFORE
   the outcome is known.** GitHub timestamps it on its own servers. That is
   the anti-cheating mechanism: a backdated or edited call would show in the
   commit history. **Nothing in this file is ever rewritten after the fact** —
   a mistake gets a new line admitting it, never a quiet edit.
2. **He is told on entry and on exit, by push notification, at the time.**
3. **Fills must be payable in the real world:**
   - A limit fills only if price **trades through it by 0.5 pt**, not on a
     touch. A wick that merely tags the price is not a fill.
   - **Costs: 0.5 pt on entry and 0.5 pt on exit.** The real gold spread on
     this account is ~0.43; rounding up is deliberate. Every P&L in this
     file is NET of that.
   - A stop fills at the stop price, or **worse on a gap** — never better.
   - Triggers read **CLOSED 15m bars**. A wick through a level is not a
     trigger. (This already saved a bad CALL-C entry on 30 Nov: price wicked
     0.6 pt under 3609 at 14:30, the lowest close was 3614.78, no trade.)
4. **No position is opened inside 30 minutes of a high-importance US
   release.** Not a view on direction — a 20-pt stop is noise against a print.
5. **Max ONE position. Risk is 2% = $2,061.** Size ONLY from
   **THE LOT TABLE AT 2%** below - it is the single authority on lot size.
   **TWO LOSERS ENDS THE WEEK** (−$4,122 = −4%). Never widen a stop,
   never average down, never size up after a loss.
   ⚠ **Every "1%" figure earlier in this file is SUPERSEDED.**

---

## 📅 THE WEEK (corrected 17:32 by the desk, which caught my error)

I wrote "no high-impact US data Mon–Thu". **Wrong** — the TradingView
calendar says:

| when (UTC) | event |
|---|---|
| **Tue 1 Dec 15:00** | **ISM Manufacturing PMI + JOLTS** |
| **Thu 3 Dec 15:00** | **ISM Services** |
| **Fri 4 Dec 13:30** | **Non-Farm Payrolls** |

No entries 14:30–15:30 Tue/Thu, or 13:00–14:00 Friday.

## ⚠ TWO THINGS THE DESK FOUND THAT I HAD MISSED

**1. Why his paste did nothing.** A TradingView alert stays bound to the
**script version it was created on**. Editing the Pine source does not
update a live alert — it keeps running the old code. "QB GOLD . XAUUSD"
(id 5343008269) was created **2026-08-11**, so the fix in commit `cb89f94`
is NOT live. **The alert has to be deleted and re-created** for a pasted
change to take effect. That is the operational answer to "I pasted it and
nothing happened", and it sits alongside the gate reading (30 Nov's FRB
short missed its Asian-low confirmation by 2.82 pts) — both are true.

**2. ⚠ The webhook API key is in clear text in the alert payloads.** The
alert message body carries it, so it is visible to anything that can read
the alert log. Rotate `WEBHOOK_API_KEY`, and on the same pass the other
credentials in the tracked `.env.fresh`.

## THE MARKET

Gold fell **4149 → 3426** in three weeks and has been basing since 23 Nov.
**A range, not a trend.** Price is above SMA10 (3599), below SMA20 (3706)
and SMA50 (3916). ADR 86.

| level | why |
|---|---|
| **3703.98** | Mon 30 Nov high — the Sunday-open sweep, 3rd rejection of 3684–3704 |
| 3689 / 3685 | Nov 23 and Nov 27 highs — the other two |
| **3656–3666** | ★ NEW. Rejected **twice on 30 Nov**: NY spike died 3656.71, London failed 3665.85 |
| **3636** | spot |
| **3609** | ★ Mon low — **tested and HELD** 30 Nov (wick 3608.63, closed above). Defended. |
| 3546–3567 | Nov 25/26 shelf |
| **3426** | cycle low |

**Fade the edges. Never trade 3620–3680 without a level in play** — that box
is where Monday's four dead hours lived, and it is exactly where the bot
operates.

## THE CLAIM BEING TESTED — it is not prediction

Nobody knows where gold goes. The difference from the bot is **where the stop
sits**. The bot's is ~50 pts (an opening range's width) and its ladder caps
at **+$3,000 = 0.73R** at 4% risk: it risks $4,122 to make $3,000 and lives
on win rate. Mine is ~18–20 pts, anchored to a level price has just visibly
rejected, so the same move pays **2.5–4R**.

**At the live 2%, ONE clean 4R trade = +$8,768.** That clears Phase 1 on its
own. I don't need to be right often — the geometry has to be right **once**.
That is the whole asymmetry against the bot: its ladder caps each trade at
$3,000, so it needs **three** maximum-target wins at ~1.68 trades a week.

---

## OPEN CALLS — resting, posted 2026-11-30 18:00 UTC

### CALL A — SHORT the twice-rejected shelf *(primary, nearest)*
- Zone **3656–3666**. Trigger: tag 3656+, then a **15m close back below 3652**.
- **Stop 3670** · T1 **3609** · T2 **3567**
- Risk ~18 pts → **T1 2.4R, T2 4.7R**. **LOT 1.05** (2% table). T1 **+$4,358**, T2 **+$8,768**

### CALL B — SHORT the third rejection *(the big fade, if it gets there)*
- Zone **3688–3704**. Trigger: tag 3690+, then a **15m close below 3688**.
- **Stop 3712** · T1 **3654** · T2 **3609** · T3 **3560**
- Risk ~20 pts → T2 **4.0R**. **LOT 0.77** (2% table). T1 **+$5,891**, T2 **+$9,664**

### CALL C — SHORT the breakdown *(continuation only)*
- Trigger: a **15m close below 3609** — now a *defended* level, so a close
  through it means more than it did yesterday. Then short the retest
  **3612–3618**.
- **Stop 3632** · T1 **3567** · T2 **3546**
- Risk ~18 pts → T2 3.8R. **LOT 1.17** (2% table). T1 **+$5,558**, T2 **+$8,014**

### CALL D — LONG the shelf *(the only long)*
- Zone **3550–3567**. Trigger: a 15m **close back above 3560** after tagging it.
- **Stop 3534** · T1 **3609** · T2 **3654**
- Risk ~26 pts → T2 3.6R. **LOT 0.72** (2% table). T1 **+$3,348**, T2 **+$6,588**

### STAND ASIDE
**3620–3680 with no level in play.** Most of this week will be here and the
correct action is nothing.

---

## ⛔ INVALIDATION — when a resting call DIES
*(added 1 Dec 00:30 UTC, before the first full trading day)*

A resting order is a **thesis**, not a lottery ticket. Every call above is
short or long *because a specific level has visibly rejected price*. When the
market disproves that level, the order is **CANCELLED** — not left armed to
fire later into a market that has changed its mind.

| call | dies when | why |
|---|---|---|
| **A** short | **two consecutive 15m closes above 3670** | the twice-rejected shelf has become support; a short into it is wrong-way |
| **B** short | two consecutive 15m closes above **3712** | the 3684–3704 ceiling is gone |
| **C** short | price establishes above **3666** (two 15m closes) *before* 3609 is closed through | the breakdown thesis is dead while the range shifts up. **Re-arms** if price closes back below 3636 |
| **D** long | two consecutive 15m closes below **3534** | the 3546–3567 shelf has failed |
| **ALL** | **Fri 4 Dec 19:00 UTC** | nothing new is carried into the weekend gap |

**A cancelled call is logged with its reason and pushed, never silently
dropped.** A desk that quietly abandons its own plan is indistinguishable
from one that never had a plan.

⚠ **This is NOT the invalidation exit this project already measured and
killed.** That test (`bt/f120`, memory `invalidation-exit-dead`) closed an
**already-open position** on a structure break: paired t −2.48, and the
displaced-level null paid better. This cancels an **unfilled** order whose
premise is void. Different mechanism, different evidence — and it is
ordinary practice on a discretionary desk.

---

## 📐 THE LOT TABLE — exact, pre-computed, no arithmetic in the heat

`lot = riskDollars ÷ (stopPoints × 100)`. Gold is **$100 per point per lot**,
so at 0.52 lot one point is $52. Every figure is **net** of 0.5 pt in and
0.5 pt out.

⚠⚠ **THE TABLE IMMEDIATELY BELOW IS THE SUPERSEDED 1% VERSION**, kept only
to show the reasoning that led to 2%. **DO NOT SIZE FROM IT.** The live table
is **THE LOT TABLE AT 2%**, further down this section.

| call | entry | stop | risk | **LOT** | $/pt | T1 | T2 | T3 |
|---|---|---|---|---|---|---|---|---|
| **A** short | 3651 | 3670 | 19.5 pt | **0.52** | $52 | 3609 **+$2,158** | 3567 **+$4,342** | — |
| **B** short | 3686 | 3712 | 26.5 pt | **0.38** | $38 | 3654 +$1,197 | 3609 **+$2,907** | 3560 **+$4,769** |
| **C** short | 3615 | 3632 | 17.5 pt | **0.58** | $58 | 3567 **+$2,755** | 3546 **+$3,973** | — |
| **D** long | 3562 | 3534 | 28.5 pt | **0.36** | $36 | 3609 +$1,674 | 3654 **+$3,294** | — |

**Worst case on any single trade — at the superseded 1% — was −$1,030; at
the LIVE 2% it is −$2,061.** Either way the point is sizing off the stop
instead of off a fixed lot: the bot risks $4,122 a trade to aim at $3,000.

### Does 1% actually get there in four days?
Needed: **+$6,946**.

- **A → T2 and C → T2 = +$8,315.** Phase 1 cleared on **two trades**.
- A → T1 and C → T1 = +$4,913. Not enough — I would need a third.
- So: **two trades that run, or three that only half-run.** The range
  realistically offers 2–4 setups in four days. Tight, but real.

### Why not just size up to 2% and do it in one trade?
Because a 19-point stop in a market that moved **50 points in fifteen
minutes** this afternoon is how accounts die. At 1%, three straight losers
is −$3,090 (−3%) and I am still trading. At 2% it is −$6,180 and the week is
over with nothing left to trade back with.

### ★ REVISED TO 2% — 30 Nov 18:30, and the reason is the SCORING, not greed

He changed the metric: **whoever passes Phase 1 FIRST wins**, and he will not
wait three weeks. Speed is now the objective, so the sizing has to answer the
objective. At 1% no single trade can clear +$6,946; at 2% two of them can:

| risk | A → T2 | C → T2 | clears in ONE trade? |
|---|---|---|---|
| 1.0% | +$4,342 | +$3,973 | no |
| 1.5% | +$6,596 | +$6,028 | marginal |
| **2.0%** | **+$8,768** | **+$8,014** | **yes, either one** |

**And 2% is still the conservative side of this race.** Two losers at 2% is
**−$4,122**. The bot risks **$4,122 on a single trade** at its 4%. So my
entire week's worst case equals one of its trades — while my targets are
4–8x its $3,000 cap.

**THE LOT TABLE AT 2% ($2,061):**

| call | entry | stop | risk | **LOT** | $/pt | T1 | T2 |
|---|---|---|---|---|---|---|---|
| **A** short | 3651 | 3670 | 19.5 | **1.05** | $105 | 3609 +$4,358 | 3567 **+$8,768 ✅** |
| **B** short | 3686 | 3712 | 26.5 | **0.77** | $77 | 3609 +$5,891 | 3560 **+$9,664 ✅** |
| **C** short | 3615 | 3632 | 17.5 | **1.17** | $117 | 3567 +$5,558 | 3546 **+$8,014 ✅** |
| **D** long | 3562 | 3534 | 28.5 | **0.72** | $72 | 3609 +$3,348 | 3654 +$6,588 |

**THE RULES THAT MAKE 2% SURVIVABLE, binding and written in advance:**
- **2% per trade. TWO LOSERS AND THE WEEK IS OVER** (−$4,122, −4%).
- **Never above 2%**, whatever the setup looks like.
- **Never size up after a loss.** Never two positions. Never widen a stop.
- **A-grade only.** At this size a mediocre setup is not worth taking: the
  trade has to be a level that has visibly rejected, with a closed 15m bar
  confirming, or I stand aside.

⚠ Stated plainly so it cannot be claimed as hindsight: **this doubles the
per-trade loss, and the week can end on two trades.** It is a deliberate
response to a changed objective, decided and committed BEFORE any entry —
which is the only thing separating a sizing decision from tilt.

---

## SCOREBOARD

| | trades | net $ | max DD | Phase 1 |
|---|---|---|---|---|
| **Claude** | 0 | $0 | — | needs +$6,946 |
| **The bot** | 0 | $0 | — | needs +$6,946 |

## LOG

- **30 Nov 15:30** — journal opened, 3 calls posted. Bot: 0 trades since
  27 Nov.
- **30 Nov 17:08 / 17:12** — two runs ABORTED, no price data (missing key,
  then the sandbox egress proxy refusing api.twelvedata.com). No decision
  made either time. Correct failure.
- **30 Nov 17:32** — ✅ first working run. TradingView MCP serves
  `OANDA:XAUUSD` bars, so the blocked hosts no longer matter. **Stood aside**
  at 3633. London 3608.63–3665.85; the 14:30 bar wicked 0.6 pt under 3609 but
  closed 3614.78, so CALL-3 correctly did NOT fire. **It also caught my
  calendar error** — ISM + JOLTS are Tue 15:00 UTC.
- **30 Nov 17:31** — TradingView alert audit: **"QB GOLD . XAUUSD"
  (id 5343008269) is ACTIVE, no expiry**, last fired 27 Nov 08:15 UTC, 10
  fires in 30 days. It is armed and simply has not triggered — which matches
  the Pine reading that 30 Nov's FRB short missed its Asian-low confirmation
  by 2.82 pts. Not a bug, from two directions.
- **30 Nov 18:30** — ★ RISK RAISED 1% -> 2%, before any entry. He changed the
  scoring to **first past the post**, so a size that cannot clear +$6,946 in
  one trade cannot win the race. At 2%, A->T2 (+$8,768) or C->T2 (+$8,014)
  each clear it alone. Two losers ends the week at -$4,122 — **exactly what
  the bot stakes on ONE trade.** Measured context: P(bot passes this week) is
  **1.6%**; its ladder caps at $3,000/trade so it needs 3 maximum-target wins
  from ~1.7 trades a week, which is arithmetically out. The race is therefore
  mine to win or draw, not his.
- **30 Nov 18:00** — ★ CHALLENGE ACCEPTED. One week, paper, live charts,
  head to head. Levels revised on his own OANDA feed: added the twice-
  rejected **3656–3666** shelf as the primary short (20 pts away, not 52),
  and marked **3609** as defended rather than untested. Honesty rules above
  are binding. **Flat, 4 orders resting, nothing triggered. Spot 3636.**
- **30 Nov 20:09** — NY-close handover. Spot **3626.45**. NY session
  (14:00–20:00) ran 3608.63–3661.11: swept Mon low by wick, spiked into the
  3656–3666 shelf and failed, then drifted. Since the 18:00 posting the closed
  15m bars held **3627.56–3644.66** — dead centre of the 3620–3680 box, no
  level in play. **STAND ASIDE.** A not tagged (needs 3656+), C not fired (no
  close <3609), B/D far. All four calls still resting, unchanged. Next risk:
  ISM Mfg + JOLTS Tue 15:00 — no entries 14:30–15:30.
- **30 Nov 22:15** — Sydney run landed inside the 22:00–23:00 daily halt. Gate: logged and exited, no data pulled, no decision. Flat, A–D still resting unchanged.
- **1 Dec 00:15** — Tokyo handover. Spot **3612.09**. Since the 23:00 reopen
  gold ran 3636.07 -> 3606.58, drifting off the box low; the 00:00 bar
  **wicked 2 pts under the 3609 Mon low (3606.58) but CLOSED 3612.67** — a
  second wick-sweep of 3609 that held on close. **STAND ASIDE.** CALL-C needs a
  closed 15m bar below 3609 (lowest close 3612.67), so no trigger; A/B/D far.
  No level moved — 3606.58 is a wick, not a new edge. All four calls resting,
  unchanged. Day risk: ISM Mfg + JOLTS 15:00 UTC, no entries 14:30–15:30.
- **1 Dec 00:30** — ★ **TWO FIXES, BEFORE THE FIRST FULL TRADING DAY.**
  Read this file top-down the way a cold 07:00 run reads it and found a
  defect that would have cost the race: the risk change to 2% was written
  **only in the lot-table section**, while honesty rule 5, the per-call lot
  lines and "THE CLAIM BEING TESTED" all still said **1%**. A cold desk
  obeys the rules block first, so CALL A would have filled at **0.52 lot
  instead of 1.05** — T2 paying **+$4,358 instead of +$8,768**, and Phase 1
  would NOT have cleared on one trade. Risk is now stated once in STATE as
  `RISK_PER_TRADE`, the 1% table is branded SUPERSEDED in place, and every
  call carries its 2% lot. Nothing was deleted; the old reasoning stays
  visible. **This is the same bug class that has bitten this project
  repeatedly** — a setting changed in one place and left stale in another
  (`settings-store` exitMode fallback, the two TP ladders, `nbVetoOn`).
  Second fix: added **⛔ INVALIDATION** — each resting call now has a
  written condition that KILLS it, plus a Fri 19:00 UTC expiry, so a stale
  order cannot fire into a market that changed its mind. No entry, no exit,
  no position. Still flat, A–D resting.

