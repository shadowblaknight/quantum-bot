#!/usr/bin/env python3
"""HEIKIN ASHI, FROM THE VIDEO - THE THREE THINGS THAT DECIDE IT

"How to Trade Gold - Ride Massive Trends Using this Method", The Moving
Average, 9 May 2025, 719k views. XAU/USD, 1D for trend, 1H entry "with no
bottom wick", HA to stay in the move longer. No stop, no target, no
backtest, and its own disclaimer says entertainment.

run.py already scored the rule: LONG n=1977, +0.2569 R/trade, t=6.08,
P(pass) 47.9%, placebo +0.130, edge +0.127 (3.1 sd) -> survives. SHORT is
dead (-0.0377, t -0.76).

Three things have to be settled before that means anything:

  1. ★ IS AN HA BACKTEST EVEN HONEST? ha_open is a recursion on past bars
     and can sit where price never traded. Put a chart in Heikin Ashi mode
     and a TradingView strategy FILLS AT HA PRICES. Measured here: how
     often ha_open is outside the real bar, and what the same rule prints
     when filled on HA instead of the real close.

  2. ⚠ OVERLAP. 1,977 trades on 563 weekdays with a 96h horizon means most
     of them are the SAME move counted many times. t=6.08 is inflated by
     correlated samples. One-position-at-a-time is what a human trades.

  3. THE VIDEO'S OWN CLAIM: does riding to the HA flip beat a fixed 3R?
     Tested armed and unarmed, because [[exit-arm-15r]] says an unarmed
     premise exit halves P(pass).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import strategies as S

TARGET = 3.0
HORIZON = 96 * 12


def main(argv):
    sys.stderr.write('loading...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    ctx = {'5m': bars5, '15m': L.resample(bars5, 15),
           '1h': L.resample(bars5, 60), '4h': L.resample(bars5, 240),
           '1d': L.resample(bars5, 1440)}
    b1 = ctx['1h']
    h1 = S.heikin(b1)
    weekdays = len({b['t'].date() for b in bars5 if b['t'].weekday() < 5})

    # ══════════════════════════════════════════════════════════════════ 1
    print()
    print('=' * 100)
    print('1. IS AN HA BACKTEST HONEST?  ha_open is built from PAST bars, '
          'so it can sit where price never traded')
    print('=' * 100)
    out_hi = out_lo = 0
    dcl, dop, worst = [], [], 0.0
    for j, b in enumerate(b1):
        ha = h1[j]
        if ha['ho'] > b['h']:
            out_hi += 1
        elif ha['ho'] < b['l']:
            out_lo += 1
        dcl.append(abs(ha['hc'] - b['c']))
        dop.append(abs(ha['ho'] - b['o']))
        worst = max(worst, abs(ha['hc'] - b['c']))
    n = len(b1)
    print('  1h bars                                    %d' % n)
    print('  ha_open ABOVE the bar high                 %d  (%.2f%%)'
          % (out_hi, 100.0 * out_hi / n))
    print('  ha_open BELOW the bar low                  %d  (%.2f%%)'
          % (out_lo, 100.0 * out_lo / n))
    print('  -> ha_open is an UNTRADEABLE price         %.2f%% of bars'
          % (100.0 * (out_hi + out_lo) / n))
    print('  mean |ha_close - real close|               $%.2f   (worst $%.2f)'
          % (sum(dcl) / n, worst))
    print('  mean |ha_open  - real open|                $%.2f'
          % (sum(dop) / n))
    print()

    sigs = S.ha_trend_1h(bars5, ctx)
    i5map = {b['i5']: j for j, b in enumerate(b1)}

    def book(entry_mode, src=None, one_at_a_time=False, per_day=False):
        rows, busy_until, seen = [], -1, set()
        for s in (src if src is not None else sigs):
            j = i5map.get(s['i5'])
            if j is None:
                continue
            if one_at_a_time and s['i5'] <= busy_until:
                continue
            d = bars5[s['i5']]['t'].date()
            if per_day and d in seen:
                continue
            entry = s['entry'] if entry_mode == 'real' else h1[j]['hc']
            stop = entry - abs(s['entry'] - s['stop'])
            risk = abs(entry - stop)
            if risk <= 0:
                continue
            got = L.resolve(bars5, s['i5'], 1, entry, stop, TARGET, HORIZON)
            if got is None:
                continue
            rows.append((got[0], risk))
            seen.add(d)
            busy_until = s['i5'] + got[2]
        return rows

    print('%-46s %5s %9s %7s %6s | %6s %6s' % ('the same rule, filled two '
          'ways', 'n', 'R/trade', 't', 'win%', 'PASS', 'BLOWN'))
    print('-' * 100)
    for mode, nm in (('ha', 'FILLED AT THE HA CLOSE (what TV shows you)'),
                     ('real', 'FILLED AT THE REAL CLOSE (what you get)')):
        rows = book(mode)
        st = L.stats([r for r, _ in rows])
        fw = L.forward(rows, len(rows) / float(weekdays))
        print('%-46s %5d %+9.4f %7.2f %6.1f | %5.1f%% %5.1f%%'
              % (nm, st['n'], st['mean'], st['t'], st['wr'], fw['pass'],
                 fw['blown']))
    print('-' * 100)

    # ══════════════════════════════════════════════════════════════════ 2
    print()
    print('=' * 100)
    print('2. OVERLAP - the same move counted many times')
    print('=' * 100)
    print('%-46s %5s %9s %7s %6s | %6s %6s' % ('de-overlapping', 'n',
          'R/trade', 't', 'win%', 'PASS', 'BLOWN'))
    print('-' * 100)
    for kw, nm in (({}, 'every signal (what run.py scored)'),
                   ({'per_day': True}, 'FIRST signal of each day only'),
                   ({'one_at_a_time': True},
                    'ONE POSITION AT A TIME (honest)'),
                   ({'one_at_a_time': True, 'per_day': True},
                    'one at a time AND one per day')):
        rows = book('real', **kw)
        if len(rows) < 20:
            continue
        st = L.stats([r for r, _ in rows])
        fw = L.forward(rows, len(rows) / float(weekdays))
        print('%-46s %5d %+9.4f %7.2f %6.1f | %5.1f%% %5.1f%%'
              % (nm, st['n'], st['mean'], st['t'], st['wr'], fw['pass'],
                 fw['blown']))
    print('-' * 100)

    # the null, on the de-overlapped book - the only comparison that counts
    print()
    import random as _rnd
    nulls = []
    base = book('real', one_at_a_time=True)
    dists = [abs(s['entry'] - s['stop']) for s in sigs]
    for seed in range(20):
        r = _rnd.Random(1000 + seed)
        # same count, same stop distances, same one-at-a-time discipline,
        # entries at random bars - SORTED, so 'one at a time' means the
        # same thing in both arms.
        picks = sorted(r.randrange(200, len(bars5) - HORIZON - 10)
                       for _ in sigs)
        rows, busy = [], -1
        for i, dist in zip(picks, dists):
            if i <= busy or dist <= 0:
                continue
            e = bars5[i]['c']
            got = L.resolve(bars5, i, 1, e, e - dist, TARGET, HORIZON)
            if got is None:
                continue
            rows.append(got[0])
            busy = i + got[2]
        if len(rows) >= 20:
            nulls.append(L.stats(rows)['mean'])
    assert nulls, 'the null produced nothing - a harness that cannot fire '                  'must say so, not return a number'
    m = sum(nulls) / len(nulls)
    sd = (sum((x - m) ** 2 for x in nulls) / max(1, len(nulls) - 1)) ** 0.5
    st = L.stats([r for r, _ in base])
    print('ONE-AT-A-TIME vs 20 nulls:  real %+0.4f (n %d, t %.2f)   null '
          '%+0.4f sd %.4f   EDGE %+0.4f  (%.2f sd)'
          % (st['mean'], st['n'], st['t'], m, sd, st['mean'] - m,
             (st['mean'] - m) / sd if sd > 0 else 0.0))

    # era split
    print()
    for lab_, lo, hi in (('2024-25', 2000, 2025), ('2026', 2026, 2100)):
        rows, busy = [], -1
        for s in sigs:
            if s['i5'] <= busy:
                continue
            t = bars5[s['i5']]['t']
            got = L.resolve(bars5, s['i5'], 1, s['entry'], s['stop'], TARGET,
                            HORIZON)
            if got is None:
                continue
            busy = s['i5'] + got[2]
            if lo <= t.year <= hi:
                rows.append(got[0])
        if len(rows) >= 20:
            st = L.stats(rows)
            print('  era %-9s n %4d  R/trade %+0.4f  t %5.2f  win %.1f%%'
                  % (lab_, st['n'], st['mean'], st['t'], st['wr']))

    # ══════════════════════════════════════════════════════════════════ 3
    print()
    print('=' * 100)
    print('3. THE VIDEO\'S OWN CLAIM: ride to the HA FLIP instead of a '
          'fixed 3R target')
    print('=' * 100)
    print('%-46s %5s %9s %7s %6s | %6s %6s' % ('exit rule', 'n', 'R/trade',
          't', 'win%', 'PASS', 'BLOWN'))
    print('-' * 100)

    def flip_book(arm):
        """Stop and target first, then the HA flip - and only once the
        trade has shown `arm` R of open profit."""
        rows, busy = [], -1
        for s in sigs:
            if s['i5'] <= busy:
                continue
            entry, stop = s['entry'], s['stop']
            risk = entry - stop
            if risk <= 0:
                continue
            tgt = entry + TARGET * risk
            mfe, R, held = 0.0, None, 0
            for k in range(s['i5'] + 1, min(s['i5'] + 1 + HORIZON,
                                            len(bars5))):
                b = bars5[k]
                held = k - s['i5']
                if b['l'] <= stop:
                    R = -1.0 - L.COST_PTS / risk
                    break
                if b['h'] >= tgt:
                    R = TARGET - L.COST_PTS / risk
                    break
                mfe = max(mfe, (b['h'] - entry) / risk)
                j = i5map.get(k)
                if j is not None and mfe >= arm and h1[j]['hc'] < h1[j]['ho']:
                    R = (b['c'] - entry) / risk - L.COST_PTS / risk
                    break
            if R is None:
                continue
            rows.append((R, risk))
            busy = s['i5'] + held
        return rows

    for nm, rows in (('3R target only (no flip exit)',
                      book('real', one_at_a_time=True)),
                     ('HA flip exit, UNARMED (the video)', flip_book(0.0)),
                     ('HA flip exit, armed +1.0R', flip_book(1.0)),
                     ('HA flip exit, armed +1.5R (my rule)',
                      flip_book(1.5))):
        if len(rows) < 20:
            continue
        st = L.stats([r for r, _ in rows])
        fw = L.forward(rows, len(rows) / float(weekdays))
        print('%-46s %5d %+9.4f %7.2f %6.1f | %5.1f%% %5.1f%%'
              % (nm, st['n'], st['mean'], st['t'], st['wr'], fw['pass'],
                 fw['blown']))
    print('-' * 100)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
