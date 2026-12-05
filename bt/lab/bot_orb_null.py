#!/usr/bin/env python3
"""IS THE WIDE STOP A FINDING, OR JUST GOLD GOING UP?

bot_orb.py says the bot's ORB break is zero-edge at its live stop
(c2SLBuf 50 = $5.00, risk $10.20) and that the whole -0.1134 R/trade is the
$1.00 round trip. Widen to 150 pts ($20.20 risk) and it is +0.0963 R/trade,
P(pass) 16.1% -> 33.4%.

A wide-stop LONG on gold across 2024-2026 holds through noise until a bull
market bails it out. swing_trend_4h measured that drift at +0.249 R/trade.
So the number above is worthless until it is compared against a null that
SHARES THE MECHANISM (placebo-needs-different-mechanism):

  NULL  same session, same side, same stop width, same target, same
        horizon - but the entry bar is drawn by a HASH of the day from
        inside the same trade window. Everything the ORB break supplies
        is removed; everything else is identical.

Also split by era, because edge-is-2026-only says this tape has two halves.
"""
import hashlib
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import bot_orb as B

TARGET = 2.5


def seeded_pick(key, n, seed):
    h = hashlib.md5(('%s|%d' % (key, seed)).encode()).hexdigest()
    return int(h[:8], 16) % n


def score(bars5, sigs, buf, side_want=None):
    rows = []
    for s in sigs:
        if side_want is not None and s['side'] != side_want:
            continue
        stop = s['lvl'] - buf if s['side'] > 0 else s['lvl'] + buf
        risk = abs(s['entry'] - stop)
        if risk <= 0:
            continue
        got = L.resolve(bars5, s['i5'], s['side'], s['entry'], stop,
                        TARGET, B.HORIZON)
        if got is not None:
            rows.append((got[0], risk, s['t']))
    return rows


def main(argv):
    sys.stderr.write('loading...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    b15 = L.resample(bars5, 15)
    c15 = [b['i5'] for b in b15]
    assert len(c15) > 10000
    conf = set(c15)
    weekdays = len({b['t'].date() for b in bars5 if b['t'].weekday() < 5})
    sigs = B.bot_signals(bars5, c15, 15)

    # ── the null: one entry per (day, session) that the bot ALSO fired on,
    #    same side, but at a hash-chosen bar inside the same trade window.
    from collections import defaultdict
    byday = defaultdict(list)
    for i, b in enumerate(bars5):
        byday[b['t'].date()].append(i)

    def null_signals(seed):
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
            j = win[seeded_pick('%s|%s' % (d, s['tag']), len(win), seed)]
            c = bars5[j]['c']
            # the level is placed so the stop geometry is IDENTICAL: the
            # break distance is preserved, only WHERE and WHEN differ.
            brk = abs(s['entry'] - s['lvl'])
            lvl = c - brk if s['side'] > 0 else c + brk
            out.append({'i5': j, 'side': s['side'], 'entry': c, 'lvl': lvl,
                        'tag': s['tag'], 't': bars5[j]['t']})
        return out

    print()
    print('=' * 106)
    print('THE WIDE STOP vs A NULL THAT SHARES THE MECHANISM   target %.1fR, '
          '%d bot signals' % (TARGET, len(sigs)))
    print('null = same day, same session, same side, same stop width, entry '
          'bar drawn by hash from the same window')
    print('=' * 106)
    print('%-10s %-7s %5s %9s %7s | %9s %8s | %9s %7s'
          % ('c2SLBuf', 'side', 'n', 'REAL R/tr', 't', 'NULL mean', 'null sd',
             'EDGE', 'sd away'))
    print('-' * 106)
    for buf in (5.0, 10.0, 20.0):
        for side_want, nm in ((1, 'LONG'), (-1, 'SHORT')):
            real = score(bars5, sigs, buf, side_want)
            if len(real) < 20:
                continue
            sr = L.stats([r for r, _, _ in real])
            nulls = []
            for seed in range(12):
                ns = score(bars5, null_signals(seed), buf, side_want)
                if len(ns) >= 20:
                    nulls.append(L.stats([r for r, _, _ in ns])['mean'])
            m = sum(nulls) / len(nulls)
            var = sum((x - m) ** 2 for x in nulls) / max(1, len(nulls) - 1)
            sd = var ** 0.5
            print('%-10s %-7s %5d %+9.4f %7.2f | %+9.4f %8.4f | %+9.4f '
                  '%7.2f'
                  % ('%.0f pts' % (buf * 10), nm, len(real), sr['mean'],
                     sr['t'], m, sd, sr['mean'] - m,
                     (sr['mean'] - m) / sd if sd > 0 else 0.0))
    print('-' * 106)

    # ── era split at the live buffer and the wide one
    print()
    print('=' * 106)
    print('ERA SPLIT - edge-is-2026-only is the standing worry')
    print('=' * 106)
    print('%-10s %-7s %-12s %5s %9s %7s %6s'
          % ('c2SLBuf', 'side', 'era', 'n', 'R/trade', 't', 'win%'))
    print('-' * 106)
    for buf in (5.0, 20.0):
        for side_want, nm in ((1, 'LONG'), (-1, 'SHORT')):
            real = score(bars5, sigs, buf, side_want)
            for lab_, lo, hi in (('2024-25', 2000, 2025), ('2026', 2026, 2100)):
                rs = [r for r, _, t in real if lo <= t.year <= hi]
                if len(rs) < 20:
                    continue
                st = L.stats(rs)
                print('%-10s %-7s %-12s %5d %+9.4f %7.2f %6.1f'
                      % ('%.0f pts' % (buf * 10), nm, lab_, st['n'],
                         st['mean'], st['t'], st['wr']))
    print('-' * 106)

    # ── and the account question, at the buffer that won
    print()
    print('=' * 106)
    print('THE FUTURETEST AT c2SLBuf 150, LONG ONLY  (the candidate change)')
    print('=' * 106)
    real = score(bars5, sigs, 20.0, 1)
    pairs = [(r, k) for r, k, _ in real]
    fw = L.forward(pairs, len(pairs) / float(weekdays))
    st = L.stats([r for r, _ in pairs])
    print('  n %d   R/trade %+0.4f   t %.2f   win %.1f%%   %.2f trades/weekday'
          % (st['n'], st['mean'], st['t'], st['wr'],
             len(pairs) / float(weekdays)))
    print('  PASS %.1f%%   BLOWN %.1f%%   no trade %.1f%%   median equity %s'
          % (fw['pass'], fw['blown'], fw['notrade'],
             format(int(fw['med']), ',')))
    base = score(bars5, sigs, 5.0, 1)
    bp = [(r, k) for r, k, _ in base]
    fb = L.forward(bp, len(bp) / float(weekdays))
    print('  vs LIVE c2SLBuf 50: PASS %.1f%%  BLOWN %.1f%%  median %s'
          % (fb['pass'], fb['blown'], format(int(fb['med']), ',')))
    print('-' * 106)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
