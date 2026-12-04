#!/usr/bin/env python3
r"""RSI AS CONFIRMATION, not as a trigger - which is how it is actually used.

Standalone RSI entries were measured in rsi_family.py and only one survived:
Cardwell's RANGE RULES on 4h, +0.261 R/trade, t=2.19, edge +0.291 over a
12-seed null (2.5 sd) - and it is too rare to carry an account alone.

So test the professional use: bolt RSI onto the one strategy that already
works (swing_trend_4h, +0.533 R/tr, t=5.78) and see whether it ADDS.

★ THE DECISIVE TEST IS THE OVERBOUGHT ONE. Retail instinct: "do not buy
when RSI is above 70." Cardwell: in a bull range, RSI above 70 is
CONFIRMATION, not a warning. Those predict opposite signs, so running both
on the same signals settles it for gold rather than for a textbook.

⚠ AND THE FILTER TRAP, learned the hard way on 4 Dec: a filter that
improves R/trade can still LOWER P(pass) by cutting frequency - the 15m
acceptance veto doubled R/trade and cost 7-8 points of P(pass). So every
row reports BOTH, and the ranking is the futuretest.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import strategies as S


def main(argv):
    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    b4 = L.resample(bars5, 240)
    days = len(set(b['t'].date() for b in bars5 if b['t'].weekday() < 5))

    a4 = L.atr(b4, 14)
    r4 = L.rsi(b4, 14)
    e100 = L.ema([x['c'] for x in b4], 100)

    # the base signal: swing_trend_4h, LONG only, exactly as shipped
    base = []
    for i in range(210, len(b4)):
        if a4[i] <= 0 or r4[i] is None:
            continue
        hi = max(x['h'] for x in b4[i - 6:i])
        c = b4[i]['c']
        if c > hi and c > e100[i]:
            base.append({'i': i, 'i5': b4[i]['i5'], 'side': 1, 'entry': c,
                         'stop': c - 1.5 * a4[i], 'tag': 'swing'})

    def bull_range(i):
        """Cardwell: the regime is bull if RSI has tagged 70+ in the last 30
        bars and has not broken 35 since."""
        win = [x for x in r4[max(0, i - 30):i + 1] if x is not None]
        return len(win) >= 25 and max(win) >= 70 and min(win) >= 35

    tests = [
        ('swing alone (baseline)', lambda s: True),
        ('+ RSI > 50', lambda s: r4[s['i']] > 50),
        ('+ RSI > 60', lambda s: r4[s['i']] > 60),
        ('+ CARDWELL bull range', lambda s: bull_range(s['i'])),
        ('+ RSI > 70  (pro: confirm)', lambda s: r4[s['i']] > 70),
        ('- RSI > 70 BLOCKED (retail)', lambda s: r4[s['i']] <= 70),
        ('- RSI > 60 BLOCKED (retail)', lambda s: r4[s['i']] <= 60),
    ]

    print()
    print('RSI AS CONFIRMATION on swing_trend_4h (LONG only), %d weekdays'
          % days)
    print('stop before target, %.1f pt costs, 3R target, 12-seed nulls, '
          'forward sim %.1f days' % (L.COST_PTS, L.DAYS_LEFT))
    print()
    print('%-30s %5s %6s %8s %6s | %6s %6s %7s %9s | %7s'
          % ('filter', 'n', '/day', 'R/trade', 't', 'PASS', 'BLOWN',
             'no trd', 'mean eq', 'vs null'))
    print('-' * 112)
    rows = []
    for name, f in tests:
        sel = [s for s in base if f(s)]
        if len(sel) < 25:
            print('%-30s only %d signals' % (name, len(sel)))
            continue
        pl = [S.placebo_for(sel, bars5, seed=k) for k in range(12)]
        r = L.evaluate(name, sel, bars5, 3.0, 96 * 12, days,
                       placebo_signals=pl)
        a, fw, p = r['all'], r['fwd'], r['placebo']
        edge = a['mean'] - p['mean'] if p and p['n'] else 0.0
        print('%-30s %5d %6.2f %8.4f %6.2f | %5.1f%% %5.1f%% %6.1f%% %9s | '
              '%+7.3f' % (name, a['n'], r['per_day'], a['mean'], a['t'],
                          fw['pass'], fw['blown'], fw['notrade'],
                          format(int(fw['mean']), ','), edge))
        rows.append((fw['pass'] - fw['blown'], name, a, fw, edge, r))
    print('-' * 112)
    print()
    base_row = [x for x in rows if 'baseline' in x[1]]
    if base_row:
        bp = base_row[0][3]['pass'] - base_row[0][3]['blown']
        bm = base_row[0][2]['mean']
        print('CHANGE vs the unfiltered baseline (PASS-BLOWN %+.1f, '
              'R/trade %+.4f):' % (bp, bm))
        for sc, name, a, fw, edge, r in sorted(rows, reverse=True):
            if 'baseline' in name:
                continue
            verdict = 'HELPS' if sc > bp + 1 else (
                'HURTS' if sc < bp - 1 else 'no change')
            print('  %-30s futuretest %+6.1f (%+5.1f)   R/trade %+.4f '
                  '(%+.4f)   -> %s'
                  % (name, sc, sc - bp, a['mean'], a['mean'] - bm, verdict))
        print()
        print('>>> the two rows that matter are "+ RSI > 70 (pro: confirm)"')
        print('    and "- RSI > 70 BLOCKED (retail)". They are the same')
        print('    signals split by the same line, read opposite ways.')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
