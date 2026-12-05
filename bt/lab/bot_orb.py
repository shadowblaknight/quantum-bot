#!/usr/bin/env python3
"""TRADE THE BOT'S STRATEGY - CAN I BEAT IT?

His challenge, 5 Dec: trade the bot's own setup, but with the two things the
bot does not have - the futuretest, and every timeframe instead of only 15m.
"use them all to find the perfect orb to trade."

So this is NOT a new strategy search. It is a SELECTION problem over the
bot's own signals. The signal generator below is the bot's, read straight
off api/pine/pine/qb-gold-specialist.pine:

  U  Sydney ORB    22:00 UTC, 30m range, 90m window   (sydOpenHr/sydOrbMins)
  M  Frankfurt ORB 07:00 UTC, 30m range, 90m window
  G  London ORB    08:00 UTC, 30m range, 90m window
  H  NY ORB        14:30 UTC, 30m range, 90m window   (modNYORBP window)

  trigger  a confirmed 15m CLOSE beyond the ORB edge by >= 0.26 x range
           (c2MinBreakStr)
  entry    MARKET at that close        (market-entry-live: this is what ships)
  stop     the broken edge -/+ 5.00    (c2SLBuf 50 pts, 1 pt = $0.10)
  target   in R, held to the horizon

Each arm below adds ONE thing, and every arm is scored the same way, on the
futuretest over the 5 days I have left - never on R/trade alone
(front-test-beats-backtest).
"""
import os
import sys
from collections import defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L

ORB_MINS = 30
WINDOW_MINS = 90
BREAK_STR = 0.26        # c2MinBreakStr
SL_BUF = 5.00           # c2SLBuf 50 pts, 1 pt = $0.10
HORIZON = 288           # 24h on 5m

SESSIONS = (('U', 22, 0), ('M', 7, 0), ('G', 8, 0), ('H', 14, 30))


# ───────────────────────────────────────────── the bot's signal generator
def bot_signals(bars5, closes, tf_mins):
    """The bot's four session ORBs. `closes` is the list of 5m indices at
    which a bar of the read timeframe CONFIRMS - the bot reads 15m, I am
    allowed to read 5m, and that is the only difference between the arms."""
    conf = set(closes)
    byday = defaultdict(list)
    for i, b in enumerate(bars5):
        byday[b['t'].date()].append(i)

    out = []
    for d, idx in byday.items():
        for tag, hh, mm in SESSIONS:
            op = hh * 60 + mm
            rng_i = [i for i in idx
                     if op <= bars5[i]['t'].hour * 60 + bars5[i]['t'].minute
                     < op + ORB_MINS]
            if len(rng_i) < 3:
                continue
            hi = max(bars5[i]['h'] for i in rng_i)
            lo = min(bars5[i]['l'] for i in rng_i)
            rng = hi - lo
            if rng <= 0:
                continue
            win = [i for i in idx
                   if op + ORB_MINS <= bars5[i]['t'].hour * 60
                   + bars5[i]['t'].minute < op + ORB_MINS + WINDOW_MINS]
            for i in sorted(win):
                if i not in conf:
                    continue
                c = bars5[i]['c']
                if c - hi >= rng * BREAK_STR:
                    out.append({'i5': i, 'side': 1, 'entry': c,
                                'stop': hi - SL_BUF, 'tag': tag, 'lvl': hi,
                                'rng': rng, 't': bars5[i]['t']})
                    break
                if lo - c >= rng * BREAK_STR:
                    out.append({'i5': i, 'side': -1, 'entry': c,
                                'stop': lo + SL_BUF, 'tag': tag, 'lvl': lo,
                                'rng': rng, 't': bars5[i]['t']})
                    break
    out.sort(key=lambda s: s['i5'])
    return out


# ─────────────────────────────────────────── the context the bot cannot see
def htf_maps(bars5, b4, b1d):
    """For every 5m bar, the state of the LAST COMPLETED 4h and daily bar.
    No lookahead: a 4h bar is only usable from its i5 onward."""
    e100 = L.ema([x['c'] for x in b4], 100)
    a4 = L.atr(b4, 14)
    up4, brk4 = {}, {}
    k, cur_up, cur_brk = 0, 0, 0
    for j in range(len(bars5)):
        while k < len(b4) and b4[k]['i5'] <= j:
            if k >= 110 and a4[k] > 0:
                c = b4[k]['c']
                cur_up = 1 if c > e100[k] else -1
                hi6 = max(x['h'] for x in b4[k - 6:k])
                lo6 = min(x['l'] for x in b4[k - 6:k])
                cur_brk = 1 if (c > hi6 and c > e100[k]) else (
                    -1 if (c < lo6 and c < e100[k]) else 0)
            k += 1
        up4[j], brk4[j] = cur_up, cur_brk

    ed = L.ema([x['c'] for x in b1d], 20)
    upd = {}
    k, cur = 0, 0
    for j in range(len(bars5)):
        while k < len(b1d) and b1d[k]['i5'] <= j:
            if k >= 25:
                cur = 1 if b1d[k]['c'] > ed[k] else -1
            k += 1
        upd[j] = cur
    return up4, brk4, upd


def main(argv):
    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    b15 = L.resample(bars5, 15)
    b4 = L.resample(bars5, 240)
    b1d = L.resample(bars5, 1440)
    up4, brk4, upd = htf_maps(bars5, b4, b1d)

    c15 = [b['i5'] for b in b15]
    c5 = list(range(len(bars5)))
    assert len(c15) > 10000, 'the 15m close map is empty - silent zero'

    weekdays = len({b['t'].date() for b in bars5 if b['t'].weekday() < 5})
    sig15 = bot_signals(bars5, c15, 15)
    sig5 = bot_signals(bars5, c5, 5)
    sys.stderr.write('%d weekdays | bot on 15m: %d signals | on 5m: %d\n'
                     % (weekdays, len(sig15), len(sig5)))

    def arm(sigs, keep):
        return [s for s in sigs if keep(s)]

    ARMS = [
        ('A  bot break, gates stripped, both ways', sig15, lambda s: True),
        ('B  + daily trend agrees (D1 vs EMA20)', sig15,
         lambda s: upd[s['i5']] == s['side']),
        ('C  LONG ONLY', sig15, lambda s: s['side'] > 0),
        ('D  LONG + 4h above EMA100', sig15,
         lambda s: s['side'] > 0 and up4[s['i5']] > 0),
        ('E  LONG + 4h BREAKOUT structure', sig15,
         lambda s: s['side'] > 0 and brk4[s['i5']] > 0),
        ('F  LONG + 4h EMA100 + D1 up', sig15,
         lambda s: s['side'] > 0 and up4[s['i5']] > 0 and upd[s['i5']] > 0),
        ('G  my window only (U, 22:00 UTC)', sig15,
         lambda s: s['tag'] == 'U'),
        ('H  LONG + 4h EMA100, on 5m', sig5,
         lambda s: s['side'] > 0 and up4[s['i5']] > 0),
        ('I  LONG + 4h EMA100, NY ORB only', sig15,
         lambda s: s['side'] > 0 and up4[s['i5']] > 0 and s['tag'] == 'H'),
    ]

    for target_R in (1.5, 2.5):
        print()
        print('=' * 110)
        print('THE BOT\'S OWN ORB SIGNALS, target %.1fR, stop = broken edge '
              '-/+ %.2f, cost %.2f pts charged' % (target_R, SL_BUF, L.COST_PTS))
        print('futuretest: %.1f days left, risk %.0f%%, %.2f lot cap, pass = '
              '$110,000' % (L.DAYS_LEFT, L.RISK_PCT * 100, L.LOT_CAP))
        print('=' * 110)
        print('%-40s %5s %8s %7s %6s | %6s %6s %7s | %9s'
              % ('arm', 'n', 'R/trade', 't', 'win%', 'PASS', 'BLOWN',
                 'no trd', 'med eq'))
        print('-' * 110)
        base = None
        for label, src, keep in ARMS:
            sigs = arm(src, keep)
            rows = []
            for s in sigs:
                got = L.resolve(bars5, s['i5'], s['side'], s['entry'],
                                s['stop'], target_R, HORIZON)
                if got is None:
                    continue
                rows.append((got[0], abs(s['entry'] - s['stop'])))
            if len(rows) < 20:
                print('%-40s %5d   (too few to score)' % (label, len(rows)))
                continue
            st = L.stats([r for r, _ in rows])
            fw = L.forward(rows, len(rows) / float(weekdays))
            if base is None:
                base = fw['pass']
            mark = '  <<<' if base is not None and fw['pass'] > base + 2.0 else ''
            print('%-40s %5d %+8.4f %7.2f %6.1f | %5.1f%% %5.1f%% %6.1f%% | '
                  '%9s%s'
                  % (label, len(rows), st['mean'], st['t'], st['wr'],
                     fw['pass'], fw['blown'], fw['notrade'],
                     format(int(fw['med']), ','), mark))
        print('-' * 110)

    # ── per-session and per-direction breakdown of the BOT's raw book,
    #    because "which ORB to trade" is the question he actually asked.
    print()
    print('=' * 110)
    print('WHICH ORB IS WORTH TRADING AT ALL  (bot signals, target 2.5R, '
          'split by session x direction)')
    print('=' * 110)
    print('%-12s %6s %8s %7s %6s   %6s %8s %7s %6s'
          % ('session', 'nL', 'R/tr L', 't L', 'win%', 'nS', 'R/tr S', 't S',
             'win%'))
    print('-' * 110)
    for tag, _, _ in SESSIONS:
        cells = []
        for side in (1, -1):
            rs = []
            for s in sig15:
                if s['tag'] != tag or s['side'] != side:
                    continue
                got = L.resolve(bars5, s['i5'], s['side'], s['entry'],
                                s['stop'], 2.5, HORIZON)
                if got is not None:
                    rs.append(got[0])
            cells.append(L.stats(rs) if len(rs) > 5 else None)
        f = lambda c: ('%6d %+8.4f %7.2f %6.1f'
                       % (c['n'], c['mean'], c['t'], c['wr'])) if c else \
                      '%6s %8s %7s %6s' % ('-', '-', '-', '-')
        print('%-12s %s   %s' % (tag, f(cells[0]), f(cells[1])))
    print('-' * 110)
    # ═══════════════════════════════════════════════════════════════════
    # ★ THE COST DECOMPOSITION. Risk = (break distance) + SL_BUF, so the
    #   buffer sets the DENOMINATOR that a fixed-dollar spread is divided
    #   by. c2SLBuf was tuned when the spread was a quarter of today's
    #   (spread-regime-shift). If the whole -0.13 R/trade is the $1.00
    #   round trip, the bot is not broken - it is UNDER-STOPPED.
    # ═══════════════════════════════════════════════════════════════════
    print()
    print('=' * 110)
    print("IS THE BOT ORB BROKEN, OR JUST UNDER-STOPPED?  target 2.5R, "
          'LONG ONLY (arm C)')
    print('c2SLBuf is in Pine points, 1 pt = $0.10, so the live 50 = $5.00')
    print('=' * 110)
    print('%-14s %8s %9s %9s %9s %8s | %6s %6s | %9s'
          % ('c2SLBuf', 'risk $', 'R/tr @$0', 'R/tr @$1', 'cost in R',
             't @$1', 'PASS', 'BLOWN', 'med eq'))
    print('-' * 110)
    longs = [s for s in sig15 if s['side'] > 0]
    for buf in (5.0, 7.5, 10.0, 15.0, 20.0, 30.0, 40.0):
        free, paid, risks = [], [], []
        for s in longs:
            stop = s['lvl'] - buf if s['side'] > 0 else s['lvl'] + buf
            risk = abs(s['entry'] - stop)
            if risk <= 0:
                continue
            got = L.resolve(bars5, s['i5'], s['side'], s['entry'], stop,
                            2.5, HORIZON)
            if got is None:
                continue
            paid.append((got[0], risk))
            free.append(got[0] + L.COST_PTS / risk)
            risks.append(risk)
        if len(paid) < 20:
            continue
        sf, sp = L.stats(free), L.stats([r for r, _ in paid])
        fw = L.forward(paid, len(paid) / float(weekdays))
        print('%-14s %8.2f %+9.4f %+9.4f %9.4f %8.2f | %5.1f%% %5.1f%% | %9s'
              % ('%.0f pts' % (buf * 10), sum(risks) / len(risks),
                 sf['mean'], sp['mean'], sf['mean'] - sp['mean'], sp['t'],
                 fw['pass'], fw['blown'], format(int(fw['med']), ',')))
    print('-' * 110)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
