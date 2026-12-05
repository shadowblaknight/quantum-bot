#!/usr/bin/env python3
"""HIS QUESTION: "use them all to find the perfect orb to trade."

bot_orb_null.py answered it in aggregate and the answer was ugly - the ORB
break is 5 to 14 sd WORSE than a hash-chosen entry in the same session
window, at every stop width, both directions. A breakout buys after an
extension, so it pays a worse price than a bar drawn at random from the
same window. The wide stop helps, but it helps the null more.

This is the per-cell version, because "which ORB" deserves a per-ORB
answer and not an average: every session x direction, at the live stop and
the wide one, each against ITS OWN window-matched null.

A cell earns the right to be traded only if it beats its own null. Nothing
else counts - not R/trade, not t, not P(pass) (placebo-floor).
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import bot_orb as B
import bot_orb_null as N

TARGET = 2.5
SEEDS = 16


def main(argv):
    sys.stderr.write('loading...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    b15 = L.resample(bars5, 15)
    c15 = [b['i5'] for b in b15]
    assert len(c15) > 10000
    conf = set(c15)
    sigs = B.bot_signals(bars5, c15, 15)

    from collections import defaultdict
    byday = defaultdict(list)
    for i, b in enumerate(bars5):
        byday[b['t'].date()].append(i)

    def nulls_for(seed):
        out = []
        for s in sigs:
            d = s['t'].date()
            hh, mm = [(h, m) for t, h, m in B.SESSIONS if t == s['tag']][0]
            op = hh * 60 + mm
            win = [i for i in byday[d]
                   if op + B.ORB_MINS <= bars5[i]['t'].hour * 60
                   + bars5[i]['t'].minute
                   < op + B.ORB_MINS + B.WINDOW_MINS and i in conf]
            if len(win) < 2:
                continue
            j = win[N.seeded_pick('%s|%s' % (d, s['tag']), len(win), seed)]
            c = bars5[j]['c']
            brk = abs(s['entry'] - s['lvl'])
            lvl = c - brk if s['side'] > 0 else c + brk
            out.append({'i5': j, 'side': s['side'], 'entry': c, 'lvl': lvl,
                        'tag': s['tag'], 't': bars5[j]['t']})
        return out

    null_sets = [nulls_for(sd) for sd in range(SEEDS)]

    def cell(src, tag, side, buf):
        rs = []
        for s in src:
            if s['tag'] != tag or s['side'] != side:
                continue
            stop = s['lvl'] - buf if side > 0 else s['lvl'] + buf
            risk = abs(s['entry'] - stop)
            if risk <= 0:
                continue
            got = L.resolve(bars5, s['i5'], side, s['entry'], stop, TARGET,
                            B.HORIZON)
            if got is not None:
                rs.append(got[0])
        return rs

    for buf, nm in ((5.0, 'LIVE  c2SLBuf 50 ($5.00)'),
                    (20.0, 'WIDE  c2SLBuf 150 ($20.00)')):
        print()
        print('=' * 104)
        print('EVERY ORB AGAINST ITS OWN WINDOW-MATCHED NULL - %s, target '
              '%.1fR, %d null seeds' % (nm, TARGET, SEEDS))
        print('=' * 104)
        print('%-9s %-6s %5s %9s %7s | %9s %8s | %9s %8s  %s'
              % ('session', 'side', 'n', 'REAL', 't', 'NULL', 'sd', 'EDGE',
                 'sd away', 'verdict'))
        print('-' * 104)
        for tag, _, _ in B.SESSIONS:
            for side, sn in ((1, 'LONG'), (-1, 'SHORT')):
                rs = cell(sigs, tag, side, buf)
                if len(rs) < 25:
                    continue
                st = L.stats(rs)
                ns = []
                for ns_set in null_sets:
                    x = cell(ns_set, tag, side, buf)
                    if len(x) >= 25:
                        ns.append(L.stats(x)['mean'])
                m = sum(ns) / len(ns)
                var = sum((v - m) ** 2 for v in ns) / max(1, len(ns) - 1)
                sd = var ** 0.5
                z = (st['mean'] - m) / sd if sd > 0 else 0.0
                verdict = 'TRADE IT' if z > 2.0 else (
                    'below random' if z < -1.0 else 'no edge')
                print('%-9s %-6s %5d %+9.4f %7.2f | %+9.4f %8.4f | %+9.4f '
                      '%8.2f  %s'
                      % (tag, sn, st['n'], st['mean'], st['t'], m, sd,
                         st['mean'] - m, z, verdict))
        print('-' * 104)

    # ── and what the null itself is worth, because if the WINDOW pays and
    #    the break does not, that is the whole lesson in one line.
    print()
    print('=' * 104)
    print('WHAT IS THE SESSION WINDOW ALONE WORTH?  (the null, c2SLBuf 150 '
          '- no signal at all, just be long/short in the window)')
    print('=' * 104)
    print('%-9s %-6s %5s %9s %7s %6s' % ('session', 'side', 'n', 'R/trade',
                                         't', 'win%'))
    print('-' * 104)
    for tag, _, _ in B.SESSIONS:
        for side, sn in ((1, 'LONG'), (-1, 'SHORT')):
            pool = []
            for ns_set in null_sets[:4]:
                pool += cell(ns_set, tag, side, 20.0)
            if len(pool) < 40:
                continue
            st = L.stats(pool)
            print('%-9s %-6s %5d %+9.4f %7.2f %6.1f'
                  % (tag, sn, st['n'], st['mean'], st['t'], st['wr']))
    print('-' * 104)
    print('(n is 4 seeds pooled, so t is inflated ~2x - read the MEAN, not '
          'the t)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
