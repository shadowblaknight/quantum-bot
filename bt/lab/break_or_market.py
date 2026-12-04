#!/usr/bin/env python3
r"""REQUIRE THE BREAK, OR ENTER NOW?

Six blind reps on 2026-12-04 said the same thing four times:

  s011  wanted a break of PDH 2002.62. Price went to 1993.59 FIRST.
  s013  wanted a break of 2006.29. Price dipped to 1995.36 FIRST, then filled
        and paid.
  s016  wanted a break DOWN out of a coil. It broke up.
  s018  wanted a break DOWN out of a triangle. It broke up.

In every one of those four, a MARKET entry at the moment I formed the view
would have been stopped out, and the resting order cost nothing. That is a
hypothesis, not a finding - four reps is an anecdote, and the one rep that
DID fill (s013) also paid, which is exactly the shape survivorship bias
takes.

So: same thesis, same structural stop, two entry mechanics.

  MARKET  enter at the close of the bar where the view forms
  BREAK   rest an order at the level; fill only if price trades through it
          inside the window, otherwise NO TRADE AT ZERO

The stop PRICE is identical in both - it is structural, 1.5 x ATR15 under
the decision bar. The entries differ, so the risk differs, so each is
scored in its own R. That is how it really works: my stop goes under the
swing and my entry is wherever I get in.

Judged on the futuretest, per his rule, never on R/trade alone.
"""
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L

STOP_ATR = 1.5
NEAR_ATR = 0.5      # the view forms when price closes within 0.5 ATR of the level
HORIZON_BARS = 288  # 24h


def run(bars5, sigs, target_R, mode, expire_bars):
    """mode 'market' or 'break'. Returns (rows, unfilled_count)."""
    rows, unfilled = [], 0
    for s in sigs:
        side, stop = s['side'], s['stop']
        if mode == 'market':
            i5, entry = s['i5'], s['close']
        else:
            # walk forward to the first bar that trades through the level
            i5 = None
            lv = s['trigger']
            for j in range(s['i5'] + 1, min(s['i5'] + 1 + expire_bars,
                                            len(bars5))):
                if (bars5[j]['h'] >= lv) if side > 0 else (bars5[j]['l'] <= lv):
                    i5, entry = j, lv
                    break
                # the structural stop can be hit BEFORE the order ever fills.
                # That is a no-trade, not a loss - the whole point.
                if (bars5[j]['l'] <= stop) if side > 0 else (bars5[j]['h'] >= stop):
                    break
            if i5 is None:
                unfilled += 1
                rows.append({'R': 0.0, 'stop': abs(s['close'] - stop),
                             't': s['t'], 'side': side, 'fill': 0})
                continue
        risk = abs(entry - stop)
        if risk <= 0:
            continue
        got = L.resolve(bars5, i5, side, entry, stop, target_R, HORIZON_BARS)
        if got is None:
            continue
        rows.append({'R': got[0], 'stop': risk, 't': s['t'], 'side': side,
                     'fill': 1})
    return rows, unfilled


def main(argv):
    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    b15 = L.resample(bars5, 15)
    a15 = L.atr(b15, 14)

    atr_at, cur, k = {}, 0.0, 0
    for j in range(len(bars5)):
        while k < len(b15) and b15[k]['i5'] <= j:
            if a15[k] > 0:
                cur = a15[k]
            k += 1
        atr_at[j] = cur

    byday = defaultdict(list)
    for j, b in enumerate(bars5):
        byday[b['t'].date()].append(j)
    days = sorted(d for d in byday
                  if not (d.weekday() == 6 and len(byday[d]) < 100))
    prior = {}
    for i in range(1, len(days)):
        p = byday[days[i - 1]]
        prior[days[i]] = (max(bars5[j]['h'] for j in p),
                          min(bars5[j]['l'] for j in p))
    weekdays = len([d for d in days if d.weekday() < 5])

    # THE VIEW FORMS when price closes within NEAR_ATR of the level, still on
    # the wrong side of it. One per day per side - the first time only.
    sigs, fired = [], set()
    for j, b in enumerate(bars5):
        d = b['t'].date()
        if d not in prior:
            continue
        pdh, pdl = prior[d]
        atr = atr_at[j]
        if atr <= 0:
            continue
        for side, lvl in ((1, pdh), (-1, pdl)):
            if (d, side) in fired:
                continue
            gap = (lvl - b['c']) if side > 0 else (b['c'] - lvl)
            if 0 < gap <= NEAR_ATR * atr:
                fired.add((d, side))
                sigs.append({'i5': j, 'side': side, 'close': b['c'],
                             'trigger': lvl + side * 0.10 * atr,
                             'stop': b['c'] - side * STOP_ATR * atr,
                             't': b['t']})
    sys.stderr.write('%d views formed on %d weekdays\n'
                     % (len(sigs), weekdays))

    for target_R in (2.5, 3.0):
        print()
        print('=' * 104)
        print('SAME THESIS, TWO ENTRY MECHANICS. target %.1fR, structural '
              'stop %.1f x ATR15 under the decision bar' % (target_R, STOP_ATR))
        print('view forms when price closes within %.1f ATR of the prior-day '
              'level, still short of it' % NEAR_ATR)
        print('=' * 104)
        print('%-30s %5s %6s %8s %7s %6s | %6s %6s %7s | %9s'
              % ('entry mechanic', 'n', 'fill%', 'R/trade', 't', 'win%',
                 'PASS', 'BLOWN', 'no trd', 'mean eq'))
        print('-' * 104)
        base = None
        for label, mode, exp in (('MARKET at the decision bar', 'market', 0),
                                 ('BREAK, 60 min to fill', 'break', 12),
                                 ('BREAK, 120 min to fill', 'break', 24),
                                 ('BREAK, 240 min to fill', 'break', 48),
                                 ('BREAK, all day to fill', 'break', 288)):
            rows, unf = run(bars5, sigs, target_R, mode, exp)
            if not rows:
                continue
            traded = [x for x in rows if x['fill']]
            st = L.stats([x['R'] for x in rows])
            fw = L.forward([(x['R'], x['stop']) for x in rows],
                           len(rows) / float(weekdays))
            fillpct = 100.0 * len(traded) / len(rows)
            mark = ''
            if base is None:
                base = fw['pass']
            elif fw['pass'] > base + 0.4:
                mark = '  <<<'
            print('%-30s %5d %5.1f%% %+8.4f %7.2f %6.1f | %5.1f%% %5.1f%% '
                  '%6.1f%% | %9s%s'
                  % (label, len(rows), fillpct, st['mean'], st['t'], st['wr'],
                     fw['pass'], fw['blown'], fw['notrade'],
                     format(int(fw['mean']), ','), mark))
        print('-' * 104)
        # the one number the reps claimed: how often is the structural stop
        # hit BEFORE the level is ever touched?
        rows_m, _ = run(bars5, sigs, target_R, 'market', 0)
        rows_b, unf = run(bars5, sigs, target_R, 'break', 288)
        km = {}
        for x, s in zip(rows_m, sigs):
            km[s['t']] = x['R']
        # ⚠ SPLIT THE UNFILLED, or this number lies. An order left unfilled
        # BECAUSE THE STOP WAS HIT FIRST is a market loss by construction -
        # counting those as "losses avoided" is a tautology, not evidence.
        # Only the EXPIRED ones (level never reached, stop never hit) carry
        # information, because those could have gone either way.
        stop_first = expired_only = 0
        s_save = e_save = e_miss = 0
        for x, s in zip(rows_b, sigs):
            if x['fill']:
                continue
            hit = False
            for j in range(s['i5'] + 1, min(s['i5'] + 1 + 288, len(bars5))):
                lv = s['trigger']
                if (bars5[j]['h'] >= lv) if s['side'] > 0 else (bars5[j]['l'] <= lv):
                    break
                if (bars5[j]['l'] <= s['stop']) if s['side'] > 0 else (bars5[j]['h'] >= s['stop']):
                    hit = True
                    break
            m = km.get(s['t'], 0.0)
            if hit:
                stop_first += 1
                s_save += 1 if m < -0.5 else 0
            else:
                expired_only += 1
                e_save += 1 if m < -0.5 else 0
                e_miss += 1 if m > 0.5 else 0
        print('WHAT THE WAITING BUYS (all-day window, %d unfilled of %d):'
              % (unf, len(sigs)))
        print('  stop hit BEFORE the level  : %d  (of these, %d were market '
              'losses - TAUTOLOGICAL, ignore)' % (stop_first, s_save))
        print('  level simply never reached : %d  -> market lost %d, market '
              'WON %d   <<< THE ONLY HONEST CELLS'
              % (expired_only, e_save, e_miss))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
