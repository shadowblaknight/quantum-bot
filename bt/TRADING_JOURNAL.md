# CLAUDE vs THE BOT — live, forward-only, one week

**Opened 2026-11-30 15:30 UTC. Account $103,054.18 (+$3,054). Phase 1 needs +$6,946.**

---

## THE RULES OF THIS TEST (so the result means something)

1. **Forward only.** Every call is written in this file, with a timestamp,
   **before** the bars that resolve it exist. I have read gold's entire
   history, so any call I make on a past chart is unfalsifiable — that is
   the same defect that killed the learned exit policy. The only honest
   version of "am I a better trader" is one where I cannot see the answer.
2. **Entry, stop, target and size are stated up front.** No "I would have".
   If a level is not hit, the trade does not count — in either direction.
3. **The bot trades the same week on the same instrument.** Head to head.
4. **Scored on:** dollars, max drawdown, and whether Phase 1 clears without
   a breach. Not on win rate.

## WHAT CANNOT HAPPEN, AND IT IS THE RULEBOOK NOT MY OPINION

FTMO 2-step requires a **minimum of 4 trading days per phase**, each with at
least one position opened and closed. Four trading days remain this week
(Tue 1, Wed 2, Thu 3, Fri 4 Dec). So:

- **Phase 1 in 4 days: possible.** That is the test.
- **Phase 1 + Phase 2 in one week: impossible.** 8 trading days minimum, and
  Phase 2 only begins on a new account after Phase 1 is reviewed. Even a
  +$12,000 Tuesday cannot buy the calendar.

So the bar I am accepting: **+$6,946 in four trading days, no breach.**

---

## THE MARKET, AS I READ IT (2026-11-30)

Gold crashed from **4149** to **3426** in three weeks — 723 points. Since
23 Nov it has been building a base, and the shape is a **range, not a
trend**:

| | |
|---|---|
| **3703.98** | Mon 30 Nov high — 3rd rejection of 3684–3704 |
| 3684.87 | Fri 27 Nov high |
| 3689.08 | Mon 23 Nov high |
| **3654** | the magnet — weekend pin, Fri close, keeps pulling price back |
| **3609.20** | Mon 30 Nov low |
| 3546–3567 | Nov 25/26 shelf |
| **3426.48** | cycle low |

Price is **above SMA10 (3599)** but **below SMA20 (3706) and SMA50 (3916)**.
Short-term stabilising, medium-term broken. ADR 86.

**Three failed pushes into 3684–3704 is distribution.** Today was the third:
swept 3704 on Sunday-night liquidity, then sold 95 points. But 23 and 27 Nov
both ripped off the lows, so the downside is not free either.

**My bias: fade the edges, never trade the middle.** The 3640–3670 band is
where today's four-hour box lived and it paid nothing. That band is where the
bot operates, and it is the worst real estate on the chart.

---

## WHERE MY EDGE ACTUALLY IS — AND IT IS NOT PREDICTION

I am not claiming to know where gold goes. Nobody does. The difference
between me and the bot this week is **where the stop sits**:

- The bot's stop is **~50 points**, because it is anchored to the width of a
  30-minute opening range. At 4% risk its ladder caps at **+$3,000 = 0.73R**.
  It risks $4,122 to make $3,000. It survives on win rate.
- My stop is **~20 points**, because it is anchored to a level price has just
  visibly rejected from. Same market, same direction, **2.5x the payoff per
  unit of risk.**

That is the whole claim, and it is checkable: **two clean 4R trades at 1%
risk = +$8,240**, which clears Phase 1. I do not need to be right often. I
need the geometry to be right twice.

---

## OPEN CALLS — written 2026-11-30 15:30 UTC, before the fact

### CALL 1 — SHORT the third rejection *(primary)*
- **Zone 3688–3704.** Requires a 15m **rejection close** back below 3688
  after tagging 3690+. No rejection, no trade — I will not short strength.
- **Stop 3712** (above Monday's high).
- **T1 3654** (the magnet) · **T2 3609** (Monday's low) · **T3 3560**.
- Risk ~20 pts. **T2 = 4.0R. T3 = 6.5R.**
- Size **1%** ($1,030) → 0.51 lot. T2 = **+$4,120**.

### CALL 2 — LONG the shelf *(secondary)*
- **Zone 3550–3567**, requires a 15m rejection close back above 3560.
- **Stop 3534.** · **T1 3609** · **T2 3654**.
- Risk ~26 pts, T2 = 3.6R. Size **1%** → 0.40 lot. T2 = **+$3,700**.

### CALL 3 — SHORT the breakdown *(continuation only)*
- Only if a **15m close below 3609**. Then short the retest **3612–3618**.
- **Stop 3632.** · **T1 3567** · **T2 3546**.
- Risk ~18 pts, T2 = 3.8R. Size **1%**. T2 = **+$3,900**.

### STAND ASIDE
**3620–3680 with no level in play.** No trade. Most of this week will be
here and the correct action is nothing.

### HARD RISK RULES I AM BINDING MYSELF TO
- **1% per trade.** Two losers in a day = stop for the day (−2%).
- **Max 2 open risk units.** No pyramiding into a loser, ever.
- **−4% in a week = stop.** That is 40% of the 10% floor, used up.
- No trade in the 10 minutes around a scheduled US release.

---

## SCOREBOARD

| | trades | $ | max DD | Phase 1 |
|---|---|---|---|---|
| **Claude** | 0 | $0 | — | needs +$6,946 |
| **The bot** | 0 | $0 | — | needs +$6,946 |

### LOG
- **2026-11-30 15:30 UTC** — journal opened. 3 calls posted above, unfilled.
  Bot: 0 trades since 27 Nov (FRB blocked — its Asian-low confirmation came
  at 12:00, one hour after its 11:00 window shut; it missed a −95pt day).
