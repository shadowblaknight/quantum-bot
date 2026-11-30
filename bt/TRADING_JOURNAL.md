# GOLD DESK — CLAUDE vs THE BOT · live paper, one week

**Opened 2026-11-30. Notional $103,054. Phase 1 target +$6,946.**
**Both sides trade the same market, same week. Scored on dollars and drawdown.**

---

## ⬛ STATE — READ FIRST, UPDATE LAST

Every scheduled run starts with **no memory of any previous run**. This block
is the only continuity. If it is stale or contradicts the LOG, trust the LOG
and fix this block.

```
LAST_RUN_UTC:     2026-11-30 18:00
SPOT_AT_LAST_RUN: 3636
MARKET:           open
OPEN_POSITION:    none
RESTING_ORDERS:   CALL-A, CALL-B, CALL-C, CALL-D  (all unfilled)
TRADES_TODAY:     0
LOSERS_TODAY:     0
WEEK_PNL:         $0
DESK_HALTED:      no
```

| if | then |
|---|---|
| `MARKET` closed/halted | log one line, exit |
| `OPEN_POSITION` not none | **manage only. Never a second position.** |
| `LOSERS_TODAY` >= 2 | **shut for the day** |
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
5. **Max ONE position. 1% risk ($1,030). Two losers = day over.
   −4% = week over.** Never widen a stop, never average down, never size up
   after a loss.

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

**Two clean 4R trades at 1% = +$8,240.** That clears Phase 1. I don't need to
be right often; the geometry has to be right twice.

---

## OPEN CALLS — resting, posted 2026-11-30 18:00 UTC

### CALL A — SHORT the twice-rejected shelf *(primary, nearest)*
- Zone **3656–3666**. Trigger: tag 3656+, then a **15m close back below 3652**.
- **Stop 3670** · T1 **3609** · T2 **3567**
- Risk ~18 pts → **T1 2.4R, T2 4.7R**. 1% = 0.57 lot. T1 ≈ **+$2,450**

### CALL B — SHORT the third rejection *(the big fade, if it gets there)*
- Zone **3688–3704**. Trigger: tag 3690+, then a **15m close below 3688**.
- **Stop 3712** · T1 **3654** · T2 **3609** · T3 **3560**
- Risk ~20 pts → T2 **4.0R**. 1% = 0.51 lot. T2 ≈ **+$4,120**

### CALL C — SHORT the breakdown *(continuation only)*
- Trigger: a **15m close below 3609** — now a *defended* level, so a close
  through it means more than it did yesterday. Then short the retest
  **3612–3618**.
- **Stop 3632** · T1 **3567** · T2 **3546**
- Risk ~18 pts → T2 3.8R. 1% = 0.57 lot. T2 ≈ **+$3,900**

### CALL D — LONG the shelf *(the only long)*
- Zone **3550–3567**. Trigger: a 15m **close back above 3560** after tagging it.
- **Stop 3534** · T1 **3609** · T2 **3654**
- Risk ~26 pts → T2 3.6R. 1% = 0.40 lot. T2 ≈ **+$3,700**

### STAND ASIDE
**3620–3680 with no level in play.** Most of this week will be here and the
correct action is nothing.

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
- **30 Nov 18:00** — ★ CHALLENGE ACCEPTED. One week, paper, live charts,
  head to head. Levels revised on his own OANDA feed: added the twice-
  rejected **3656–3666** shelf as the primary short (20 pts away, not 52),
  and marked **3609** as defended rather than untested. Honesty rules above
  are binding. **Flat, 4 orders resting, nothing triggered. Spot 3636.**
