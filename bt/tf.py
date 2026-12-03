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


def aggregate(bars, minutes, src_step):
    """Bucket by floored epoch time, so buckets align to the UTC clock."""
    width = minutes * 60
    if width % src_step:
        sys.exit("tf: %dm is not a whole multiple of the %ds source bar"
                 % (minutes, src_step))
    out = []
    for b in bars:
        start = b["t"] - (b["t"] % width)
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


def main(argv=None):
    ap = argparse.ArgumentParser(
        description="Aggregate one 5m pull into higher timeframes (saves TV quota).")
    ap.add_argument("path", help="JSON file holding the 5m tool result")
    ap.add_argument("--to", nargs="*", default=[],
                    help="target timeframes, e.g. 15m 1h 4h")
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

    for spec in a.to:
        s = spec.strip().lower()
        mins = int(s[:-1]) * 60 if s.endswith("h") else int(s.rstrip("m"))
        agg = aggregate(bars, mins, step)
        result[spec] = agg[-a.bars:]
        if a.json:
            continue
        print("\n%s  (%d bars, newest %d shown)" % (spec, len(agg), min(a.bars, len(agg))))
        for k in agg[-a.bars:]:
            print("  %s  O %.2f  H %.2f  L %.2f  C %.2f%s"
                  % (fmt(k["t"]), k["o"], k["h"], k["l"], k["c"],
                     "" if k["complete"] else "   <-- FORMING/partial"))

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
