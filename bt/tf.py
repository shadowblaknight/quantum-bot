#!/usr/bin/env python3
"""Turn ONE 5m pull into 15m / 1h / 4h, plus the day and session levels.

WHY THIS EXISTS
  The TradingView MCP charges one quota unit per CALL, not per bar. On
  2 Dec 2026 the hourly desk pulled 1D + 15m + 5m + calendar every run,
  drained the daily cap by about 21:00, and then ran BLIND at 21:14 and
  23:15 - refused on all three timeframes, no price at all, two forced
  stand-asides that had nothing to do with the market.

  15m, 1h and 4h are EXACT multiples of 5m. Pulling them separately buys
  nothing but quota burn. One 5m pull plus arithmetic gives all of them,
  and that is the difference between ~5 calls a run and 1.

  That matters more now that the tripwire is live: the scheduled runs and
  the tripwire wakes spend the SAME budget, so every call wasted on a
  quiet hour is a call missing when the doorbell actually rings.

USAGE
  python3 bt/tf.py bars5m.json --to 15m 1h 4h
  python3 bt/tf.py bars5m.json --levels
  python3 bt/tf.py bars5m.json --to 15m --levels --json

  bars5m.json is the raw tool result from
  mcp-tv-get-ohlcv(symbol=OANDA:XAUUSD, interval=5m, format=columns, count=N)
  saved to a file - either the whole {"bars": {...}} envelope or the inner
  object. Timestamps are epoch SECONDS.

WHAT IT DOES NOT DO
  It cannot invent what 5m never saw. ADR(14) needs 14 daily bars and the
  prior week needs a weekly bar, so those still come from a 1D pull - but
  they move slowly, so the routine caches them once per FTMO day instead
  of re-pulling them every hour.
"""

import argparse
import json
import sys
from datetime import datetime, timedelta, timezone

# the broker/FTMO trading day rolls at 23:00 UTC (midnight CET), NOT at
# 00:00 UTC and NOT at TwelveData's 20:00. Getting this wrong shifts every
# "prior day high" by one session.
DAY_ROLL_HOUR = 23

ADR_DAYS = 14

# UTC, December. Re-check after a DST change.
SESSIONS = [
    ("Asia", 23, 7),
    ("Frankfurt", 7, 8),
    ("London", 8, 14),
    ("NewYork", 14, 22),
]


def load(path):
    """Accept the whole tool result or just the inner bars object."""
    with open(path, "r", encoding="utf-8") as fh:
        raw = json.load(fh)
    b = raw.get("bars", raw) if isinstance(raw, dict) else raw
    if not isinstance(b, dict):
        sys.exit("tf: expected an object with o/h/l/c/t arrays")
    missing = [k for k in ("o", "h", "l", "c", "t") if k not in b]
    if missing:
        sys.exit("tf: the pull is missing %s - re-pull with format=columns"
                 % ", ".join(missing))
    n = min(len(b[k]) for k in ("o", "h", "l", "c", "t"))
    if n == 0:
        sys.exit("tf: the pull returned zero bars")
    # Column arrays can disagree in length if a pull was truncated. Trim to
    # the shortest rather than zipping past the end and inventing a bar.
    return [
        {"t": int(b["t"][i]), "o": float(b["o"][i]), "h": float(b["h"][i]),
         "l": float(b["l"][i]), "c": float(b["c"][i])}
        for i in range(n)
    ]


def step_seconds(bars):
    """Infer the bar interval as the most common gap, not bars[1]-bars[0].

    A single missing bar at the front would otherwise double the inferred
    interval and silently mislabel every aggregate that follows.
    """
    if len(bars) < 2:
        return 300
    gaps = {}
    for i in range(1, len(bars)):
        g = bars[i]["t"] - bars[i - 1]["t"]
        if g > 0:
            gaps[g] = gaps.get(g, 0) + 1
    return min(gaps, key=lambda g: (-gaps[g], g)) if gaps else 300


def default_anchor(minutes):
    """Where the first bucket starts, in seconds past UTC midnight.

    UTC MIDNIGHT, for every timeframe. Verified against native pulls with
    timestamps FORCED to UTC: 15m 150/150, 1h 50/50, 4h 12/12, zero
    mismatches.

    ⚠ READ THIS BEFORE "FIXING" IT AGAIN. On 3 Dec I changed this to the
    23:00 broker roll, because native 4h bars appeared to open 23:00, 03:00,
    07:00... That was wrong, and it was wrong for a stupid reason: the data
    feed returns timestamps in the SYMBOL'S OWN timezone unless you pass
    timezone=UTC, and for XAU/USD that is ELEVEN HOURS AHEAD. I verified an
    anchor against clock labels I had not checked, and shipped a regression
    that matched ZERO real 4h candles.

    The lesson is not about anchors. It is that a timestamp is a claim about
    a timezone, and an unverified claim is not evidence. ALWAYS pass
    timezone=UTC, and re-measure before trusting any boundary.

    The anchor stays a parameter because a venue really can anchor its own
    sessions elsewhere - but the DEFAULT is the measured one.
    """
    return 0


def aggregate(bars, minutes, src_step, anchor_s=None):
    """Bucket by floored epoch time, offset to the series' real anchor."""
    width = minutes * 60
    if width % src_step:
        sys.exit("tf: %dm is not a whole multiple of the %ds source bar"
                 % (minutes, src_step))
    if anchor_s is None:
        anchor_s = default_anchor(minutes)
    anchor_s %= width
    out = []
    for b in bars:
        start = b["t"] - ((b["t"] - anchor_s) % width)
        if out and out[-1]["t"] == start:
            k = out[-1]
            k["h"] = max(k["h"], b["h"])
            k["l"] = min(k["l"], b["l"])
            k["c"] = b["c"]
            k["n"] += 1
        else:
            out.append({"t": start, "o": b["o"], "h": b["h"], "l": b["l"],
                        "c": b["c"], "n": 1})
    expected = width // src_step
    for k in out:
        # A bucket short of its full complement is either still forming (the
        # last one) or has a gap in it. Either way: do not treat it as closed.
        k["complete"] = k["n"] >= expected
    return out


def utc(ts):
    return datetime.fromtimestamp(ts, tz=timezone.utc)


def trading_day(ts):
    """The FTMO/broker day a bar belongs to, rolling at 23:00 UTC."""
    d = utc(ts)
    if d.hour >= DAY_ROLL_HOUR:
        d += timedelta(days=1)
    return d.strftime("%Y-%m-%d")


def session_of(ts):
    h = utc(ts).hour
    for name, a, b in SESSIONS:
        if a > b:                       # wraps midnight (Asia)
            if h >= a or h < b:
                return name
        elif a <= h < b:
            return name
    return "Off"


def weekly(dbars):
    """Group daily bars into Monday-anchored ISO weeks."""
    out, seen = [], {}
    for b in dbars:
        key = utc(b["t"]).isocalendar()[:2]
        if key in seen:
            k = seen[key]
            k["h"] = max(k["h"], b["h"])
            k["l"] = min(k["l"], b["l"])
            k["c"] = b["c"]
            k["n"] += 1
        else:
            d = utc(b["t"])
            monday = d - timedelta(days=d.weekday())
            k = {"t": int(monday.replace(hour=0, minute=0, second=0,
                                         microsecond=0).timestamp()),
                 "o": b["o"], "h": b["h"], "l": b["l"], "c": b["c"], "n": 1}
            seen[key] = k
            out.append(k)
    for k in out:
        # XAU trades Mon-Fri, so a finished week holds 5 daily bars. Fewer
        # means the week is still running (or the feed has a hole) - either
        # way its high and low are not final.
        k["complete"] = k["n"] >= 5
    return out


def levels(bars):
    days, sess = {}, {}
    for b in bars:
        for key, bag in ((trading_day(b["t"]), days),
                         (trading_day(b["t"]) + " " + session_of(b["t"]), sess)):
            r = bag.get(key)
            if r is None:
                bag[key] = {"h": b["h"], "l": b["l"], "o": b["o"],
                            "c": b["c"], "n": 1, "hi_t": b["t"], "lo_t": b["t"]}
            else:
                if b["h"] > r["h"]:
                    r["h"], r["hi_t"] = b["h"], b["t"]
                if b["l"] < r["l"]:
                    r["l"], r["lo_t"] = b["l"], b["t"]
                r["c"] = b["c"]
                r["n"] += 1
    return days, sess


def fmt(ts):
    return utc(ts).strftime("%m-%d %H:%M")


def selftest():
    """Guard the two boundary bugs found on 3 Dec. No network needed.

    Both were silent: the output still looked like candles. Only comparing
    the OPEN TIMES against a native series exposed them, so that comparison
    is what gets pinned here.
    """
    base = int(datetime(2026, 12, 1, 0, 0, tzinfo=timezone.utc).timestamp())
    bars = [{"t": base + i * 300, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5}
            for i in range(600)]

    got = sorted({utc(k["t"]).hour for k in aggregate(bars, 240, 300)})
    want = [0, 4, 8, 12, 16, 20]
    assert got == want, "4h anchor drifted: opens at %s, must be %s" % (got, want)

    assert sorted({utc(k["t"]).hour for k in aggregate(bars, 60, 300)}) == list(range(24))

    days = [{"t": int(datetime(2026, 11, 9, tzinfo=timezone.utc).timestamp())
             + i * 86400, "o": 1.0, "h": 2.0, "l": 0.5, "c": 1.5}
            for i in range(28)]
    wd = {utc(k["t"]).weekday() for k in weekly(days)}
    assert wd == {0}, "weekly must anchor on Monday, got weekdays %s" % wd

    print("selftest OK: 4h opens %s UTC; weeks start Monday" % want)
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Aggregate one 5m pull into higher timeframes (saves TV quota).")
    if argv is None:
        argv = sys.argv[1:]
    if "--selftest" in argv:
        return selftest()
    ap.add_argument("path", help="JSON file holding the 5m tool result")
    ap.add_argument("--to", nargs="*", default=[],
                    help="target timeframes, e.g. 15m 1h 4h")
    ap.add_argument("--anchor", default=None,
                    help="bucket anchor as HH or HH:MM UTC. Default: 00:00 for "
                         "<=60m, %02d:00 (the broker day roll) above that."
                         % DAY_ROLL_HOUR)
    ap.add_argument("--daily", metavar="FILE",
                    help="a 1D pull; prints the daily frame and the WEEKLY "
                         "aggregate built from it (whole days, so exact)")
    ap.add_argument("--bars", type=int, default=8,
                    help="how many of the newest aggregated bars to print")
    ap.add_argument("--levels", action="store_true",
                    help="per trading-day and per-session high/low")
    ap.add_argument("--json", action="store_true", help="machine-readable")
    a = ap.parse_args(argv)

    bars = load(a.path)
    step = step_seconds(bars)
    span = (bars[-1]["t"] - bars[0]["t"]) / 3600.0
    result = {"source": {"bars": len(bars), "step_s": step,
                         "from": fmt(bars[0]["t"]), "to": fmt(bars[-1]["t"]),
                         "span_h": round(span, 1)}}

    if not a.json:
        print("source: %d x %ds bars, %s -> %s (%.1fh)"
              % (len(bars), step, fmt(bars[0]["t"]), fmt(bars[-1]["t"]), span))

    anchor_s = None
    if a.anchor:
        p = a.anchor.split(":")
        anchor_s = int(p[0]) * 3600 + (int(p[1]) * 60 if len(p) > 1 else 0)

    for spec in a.to:
        s = spec.strip().lower()
        mins = int(s[:-1]) * 60 if s.endswith("h") else int(s.rstrip("m"))
        use = anchor_s if anchor_s is not None else default_anchor(mins)
        agg = aggregate(bars, mins, step, use)
        result[spec] = agg[-a.bars:]
        if a.json:
            continue
        # Say the anchor out loud for anything above an hour. A silently
        # wrong boundary is the one error that still LOOKS like a candle.
        note = "" if mins <= 60 else "  [anchor %02d:00 UTC]" % (use // 3600)
        print("\n%s  (%d bars, newest %d shown)%s"
              % (spec, len(agg), min(a.bars, len(agg)), note))
        if mins > 60 and len(agg) < 20:
            print("  !! only %d bars of %s here - too few to read structure from."
                  % (len(agg), spec))
            print("     Higher-timeframe context belongs to the cached 1D pull,")
            print("     not to a 5m series. Use --daily.")
        for k in agg[-a.bars:]:
            print("  %s  O %.2f  H %.2f  L %.2f  C %.2f%s"
                  % (fmt(k["t"]), k["o"], k["h"], k["l"], k["c"],
                     "" if k["complete"] else "   <-- FORMING/partial"))

    if a.daily:
        dbars = load(a.daily)
        dstep = step_seconds(dbars)
        print("\n1D  (%d bars from %s)" % (len(dbars), a.daily))
        for b in dbars[-6:]:
            print("  %s  O %.2f  H %.2f  L %.2f  C %.2f"
                  % (fmt(b["t"]), b["o"], b["h"], b["l"], b["c"]))
        # ADR(14), WEEKDAYS ONLY - weekend XAU bars sit flat on the Friday
        # close and drag the mean down, which inflates every "% of ADR used".
        wd = [b for b in dbars[:-1] if utc(b["t"]).weekday() < 5]
        if len(wd) >= ADR_DAYS:
            win = wd[-ADR_DAYS:]
            adr = sum(b["h"] - b["l"] for b in win) / len(win)
            print("  ADR(%d) weekdays only: %.2f   max stop (25%%): %.2f"
                  % (ADR_DAYS, adr, adr * 0.25))
            result["adr14"] = round(adr, 2)
        # NOT aggregate(): a 7-day bucket counted from the epoch starts on a
        # THURSDAY, because 1 Jan 1970 was one. That printed "weekly" candles
        # running Thu-Wed - the same silent boundary bug as the 4h anchor.
        # ISO weeks always start Monday, so group by them and it cannot drift.
        wk = weekly(dbars)
        print("\n1W  (%d bars, Monday-anchored, built from whole days so exact)"
              % len(wk))
        for k in wk[-4:]:
            print("  %s  O %.2f  H %.2f  L %.2f  C %.2f%s"
                  % (fmt(k["t"]), k["o"], k["h"], k["l"], k["c"],
                     "" if k["complete"] else "   <-- FORMING"))
        result["1D"], result["1W"] = dbars[-6:], wk[-4:]

    if a.levels:
        days, sess = levels(bars)
        result["days"], result["sessions"] = days, sess
        if not a.json:
            print("\ntrading days (roll %02d:00 UTC)" % DAY_ROLL_HOUR)
            for d in sorted(days):
                r = days[d]
                print("  %s  H %.2f (%s)  L %.2f (%s)  range %.2f  bars %d%s"
                      % (d, r["h"], fmt(r["hi_t"]), r["l"], fmt(r["lo_t"]),
                         r["h"] - r["l"], r["n"],
                         "" if r["n"] >= 240 else "   <-- PARTIAL, not a full day"))
            print("\nsessions")
            for k in sorted(sess):
                r = sess[k]
                print("  %-22s H %.2f  L %.2f  range %.2f  bars %d"
                      % (k, r["h"], r["l"], r["h"] - r["l"], r["n"]))

    if a.json:
        print(json.dumps(result, indent=1))
    return 0


if __name__ == "__main__":
    sys.exit(main())
