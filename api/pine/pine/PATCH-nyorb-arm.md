# PATCH — arm the NY ORB at the box, not after the break

**His words, 4 Dec 2026:**
> "the alert is sent at 3730 the indicator draw the box from 3730 so i want to
>  enter the fucking trade at 3730 that's not complicated but you over
>  complicate stuf"

He is right. To be filled **at** 3731.38 the order has to be sitting there
*before* price arrives. That is the only mechanism there is. Today the Pine
stayed silent until a candle closed through the level, by which time the level
was 24 points away and the bot refused to chase it.

## What happened, in numbers

| | |
|---|---|
| NY ORB box, built 14:00–14:30 | **3706.355 – 3731.380** |
| Box locked (`nyorb_locked := true`) | **14:30** |
| C2 alert actually fired | **16:15** |
| Entry it quoted | 3737.6 (`nyorb_hi + range × 0.25`) |
| Market when the bot read it | **3755.69** |
| Result | `ran-past-target` — skipped. He took it by hand. |

**1h45m of silence while the trade left without him.**

## The change — ONE alert at the lock

In `qb-gold-specialist.pine`, find:

```pine
if not in_nyorb_window and in_nyorb_window[1] and not na(nyorb_hi)
    nyorb_locked := true
```

Replace with:

```pine
if not in_nyorb_window and in_nyorb_window[1] and not na(nyorb_hi)
    nyorb_locked := true
    // ARM THE BOX. Emitted the instant the 14:00-14:30 range closes, not
    // when a later candle breaks it. Entry IS the box edge, so a resting
    // stop order fills AT the level with zero drift and nothing to chase.
    if nyorbArm and (nyorb_hi - nyorb_lo) >= c2MinRangeNY and adr_hard_ok
        _armRng = nyorb_hi - nyorb_lo
        alert(f_buildAlert("gold-specialist", "LONG",
                           nyorb_hi,                      // entry = THE BOX
                           nyorb_hi - c2SLBuf,
                           nyorb_hi + _armRng * c2TpMult,
                           nyorb_hi + _armRng * c2TpMult * 2.0,
                           nyorb_hi + _armRng * c2TpMult * 3.0,
                           nyorb_hi, nyorb_lo, "NYORB-ARM",
                           sess_label, "A", "arm", "NYORB-ARM stop-entry", 0),
              alert.freq_once_per_bar)
```

And one input beside the other NY ORB toggles so it can be switched off
without re-pasting the script:

```pine
nyorbArm = input.bool(false, "H'') NY ORB ARM — emit a stop-entry at the box on lock", group=G_CORE)
```

**Default `false` on purpose.** Pasting the script does not change behaviour
until the box is ticked. Nothing about the existing C2 is touched — it still
fires exactly as it does today, so the two can run side by side while the arm
is proven.

## The bot side

`placeStopOrder()` is **built and exported** in `api/execute.js`
(`ORDER_TYPE_BUY_STOP` / `ORDER_TYPE_SELL_STOP`). It is not yet wired to
anything, so it cannot act until the routing is added. What remains:

1. route `zType === "NYORB-ARM"` to `placeStopOrder` instead of market/limit
2. cancel the resting order if the window closes unfilled
3. suppress the later C2 for the same session when an arm already filled

## ⚠ The cost, stated before it is discovered

A stop order fills on **any touch**, including a poke that closes straight back
under the level. Bar-close confirmation was buying protection from exactly
that. This trades a known loss — good trades skipped, as on 4 Dec — for a known
cost: some false breaks taken.

That trade-off is measurable on the 22-year vault (fill-at-level on touch vs
bar-close market entry, same stops, same costs, through the forward account
sim) and it has not been measured yet. **Tick the arm only after it is, or
accept the cost knowingly.**
