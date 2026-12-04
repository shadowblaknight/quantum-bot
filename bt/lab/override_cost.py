#!/usr/bin/env python3
r"""THE COST OF OVERRIDING MY OWN WRITTEN INVALIDATION.

4 Dec 2026, 19:37 UTC. I entered LONG 2.35 @ 3782.00 on a break of PDH
3778.11, and I WROTE the invalidation down before the fill: a 15m CLOSE
below 3773.32, placed 8.3 pt ABOVE the stop on purpose so judgement would
have room. 25 minutes later the scheduled run saw the 19:30 5m bar close
3777.47 - back under PDH - invented a tighter line on the spot, and exited
at 3777.59 for -$1,036.35.

My written line never fired. Not once, all session. Price then printed
3789.81 and closed the week at 3784.18.

So this is not a search for a new exit. [[invalidation-exit-dead]] already
measured a close-back-through-the-level exit on the ORB and it LOSES
(paired t -2.48) with the DISPLACED null paying BETTER - meaning the level
carries no structural information at all. And [[bias-flip-exit]] left one
standing law: MATCH THE RULE FREQUENCY TO THE TRADE DURATION. A 5m close
killing a trade meant to run hours is that law broken in the fast
direction.

But my own rule says a measurement covers ONE setup and says nothing about
a setup it never tested. The ORB is not what I trade now. So:

    Does a close back through the broken level kill a PRIOR-DAY-LEVEL
    BREAK, and at which frequency - or does honouring the written,
    deeper line pay more?

Both directions. No long-only dogma. Every level policy gets a
hash-displaced null, because on the ORB the null WON and that is the only
thing that caught it. R/trade is reported but it does not decide: the
futuretest does, and so does the average LOSS, which [[bias-flip-exit]]
proved is the real constraint at 4% risk.
"""
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L

HORIZON_BARS = 288          # 24h on 5m - a day trade, not a swing
STOP_ATR = 1.5              # stop = 1.5 x ATR14(15m), era-proof unlike points
D_FRAC = 0.5                # the written line sits half way to the stop
NULL_SEEDS = 8
NULL_Z = 0.5                # displace the level by +/- z x risk


# ───────────────────────────────────────────────────── the exit resolver
def resolve_policy(bars5, i5, side, entry, stop, target_R, policy, arm=0.0):
    """Mirror of lab.resolve - STOP CHECKED BEFORE TARGET in every bar,
    costs charged once - with one addition: `policy(j)` may close the
    trade at bar j's close. The policy is evaluated AFTER stop and target,
    so a bar that hits the stop is still a full stop. That ordering is not
    cosmetic: letting a policy rescue a bar that already traded through
    the stop is how an exit study invents money.
    """
    risk = abs(entry - stop)
    if risk <= 0:
        return None
    short = side < 0
    tgt = entry - target_R * risk if short else entry + target_R * risk
    n = len(bars5)
    mfe = 0.0
    for j in range(i5 + 1, min(i5 + 1 + HORIZON_BARS, n)):
        b = bars5[j]
        if (b['h'] >= stop) if short else (b['l'] <= stop):
            return (-1.0 - L.COST_PTS / risk, j - i5, 'SL')
        if (b['l'] <= tgt) if short else (b['h'] >= tgt):
            return (target_R - L.COST_PTS / risk, j - i5, 'TP')
        # ARMING. The policy may not fire until the trade has actually
        # shown `arm` R of open profit. mfe is updated AFTER the stop and
        # target checks and BEFORE the policy, using this bar's extreme -
        # so a bar can arm and trigger in the same bar, which is what a
        # live screen would see. Without arming, a premise exit cuts
        # trades that never had anything to protect: the desk's 19:37
        # override fired on a trade whose best open profit was +0.44R.
        fav = (entry - b['l']) if short else (b['h'] - entry)
        mfe = max(mfe, fav / risk)
        if policy is not None and mfe >= arm:
            px = policy(j, side)
            if px is not None:
                r = ((entry - px) if short else (px - entry)) / risk
                return (r - L.COST_PTS / risk, j - i5, 'POL')
    j = min(i5 + HORIZON_BARS, n - 1)
    cl = bars5[j]['c']
    r = ((entry - cl) if short else (cl - entry)) / risk
    return (r - L.COST_PTS / risk, j - i5, 'TIME')


def tally(rows):
    """R/trade and t, plus the two numbers bias-flip-exit says actually
    bind at 4% risk: the average LOSS and the share of losses that take
    the whole stop."""
    rs = [x['R'] for x in rows]
    st = L.stats(rs)
    losses = [x for x in rs if x <= 0]
    full = [x for x in losses if x <= -0.98]
    st['avg_loss'] = sum(losses) / len(losses) if losses else 0.0
    st['full_pct'] = 100.0 * len(full) / len(losses) if losses else 0.0
    st['mix'] = {}
    for k in ('SL', 'TP', 'POL', 'TIME'):
        st['mix'][k] = len([x for x in rows if x['how'] == k])
    return st


def paired(a_rows, b_rows):
    """b minus a on the SAME signals. A policy must beat HOLD trade by
    trade, not on a different population."""
    ka = {x['key']: x['R'] for x in a_rows}
    d = [x['R'] - ka[x['key']] for x in b_rows if x['key'] in ka]
    if len(d) < 2:
        return (0.0, 0.0, 0)
    m = sum(d) / len(d)
    var = sum((x - m) ** 2 for x in d) / (len(d) - 1)
    t = m / math.sqrt(var / len(d)) if var > 0 else 0.0
    return (m, t, len(d))


def main(argv):
    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i            # MANDATORY before resample - see lab.resample
    b15 = L.resample(bars5, 15)
    b60 = L.resample(bars5, 60)
    a15 = L.atr(b15, 14)
    e60 = L.ema([x['c'] for x in b60], 21)

    # close maps: 5m index -> the close of the HTF bar that ends there
    c15 = {}
    for i, b in enumerate(b15):
        if a15[i] > 0:
            c15[b['i5']] = b['c']
    c60, em60 = {}, {}
    for i, b in enumerate(b60):
        c60[b['i5']] = b['c']
        em60[b['i5']] = e60[i]

    # ⚠ A POLICY THAT CANNOT FIRE MUST NOT REPORT A NUMBER. The first run
    # of this study returned 0 POL exits on every HTF policy and printed
    # them as identical to HOLD - believable, and completely wrong.
    assert len(c15) > 10000, 'c15 map is empty/short: %d' % len(c15)
    assert len(c60) > 3000, 'c60 map is empty/short: %d' % len(c60)

    # ATR at the 5m bar: the last CLOSED 15m bar's ATR (no lookahead)
    atr_at = {}
    cur = 0.0
    k = 0
    for j, b in enumerate(bars5):
        while k < len(b15) and b15[k]['i5'] <= j:
            if a15[k] > 0:
                cur = a15[k]
            k += 1
        atr_at[j] = cur

    # ── prior-day high / low, Sunday slivers excluded (trainer fix s012)
    from collections import defaultdict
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

    # ── the signal: FIRST 5m close through the prior-day level, per day
    sigs = []
    fired = set()
    for j, b in enumerate(bars5):
        d = b['t'].date()
        if d not in prior:
            continue
        pdh, pdl = prior[d]
        atr = atr_at[j]
        if atr <= 0:
            continue
        for side, lvl in ((1, pdh), (-1, pdl)):
            if (b['c'] > lvl) if side > 0 else (b['c'] < lvl):
                if (d, side) in fired:
                    continue
                fired.add((d, side))
                entry = b['c']
                risk = STOP_ATR * atr
                stop = entry - side * risk
                sigs.append({'i5': j, 'side': side, 'entry': entry,
                             'stop': stop, 'lvl': lvl,
                             'D': entry - side * D_FRAC * risk,
                             'risk': risk, 'key': (j, side),
                             't': b['t']})
    sys.stderr.write('%d signals on %d weekdays\n' % (len(sigs), weekdays))

    # ───────────────────────────────────────────── the policies
    def mk(closes, field, disp=0.0):
        """close back through `field` on the `closes` timeframe."""
        def pol(j, side, s=None):
            c = closes.get(j)
            if c is None:
                return None
            lv = s[field] - side * disp * s['risk']
            if (c < lv) if side > 0 else (c > lv):
                return c
            return None
        return pol

    def bias(j, side, s=None):
        c, e = c60.get(j), em60.get(j)
        if c is None or e is None:
            return None
        if (c < e) if side > 0 else (c > e):
            return c
        return None

    POLICIES = [
        ('A hold (stop/target only)', None, False),
        ('B 5m close < LEVEL  *DESK*', mk(bars5_closes := {j: b['c'] for j, b in enumerate(bars5)}, 'lvl'), True),
        ('C 15m close < LEVEL', mk(c15, 'lvl'), True),
        ('D 1h close < LEVEL', mk(c60, 'lvl'), True),
        ('E 15m close < WRITTEN *MINE*', mk(c15, 'D'), True),
        ('F 5m close < WRITTEN', mk(bars5_closes, 'D'), True),
        ('G 1h close < EMA21  (bias)', bias, False),
    ]

    for target_R in (2.5, 3.0):
        print()
        print('=' * 120)
        print('PRIOR-DAY LEVEL BREAK, both directions, target %.1fR, stop '
              '%.1f x ATR14(15m), horizon %dh, %d costs pt'
              % (target_R, STOP_ATR, HORIZON_BARS * 5 // 60, L.COST_PTS))
        print('=' * 120)
        print('%-30s %5s %8s %6s %6s %8s %7s | %6s %6s %7s | %8s %6s | %s'
              % ('exit policy', 'n', 'R/trade', 't', 'win%', 'avg loss',
                 'full%', 'PASS', 'BLOWN', 'no trd', 'vs HOLD', 't',
                 'SL/TP/POL/TIME'))
        print('-' * 120)

        base_rows = None
        results = []
        for name, pol, nullable in POLICIES:
            rows = []
            for s in sigs:
                p = (lambda j, side, s=s, pol=pol: pol(j, side, s)) if pol else None
                got = resolve_policy(bars5, s['i5'], s['side'], s['entry'],
                                     s['stop'], target_R, p)
                if got is None:
                    continue
                rows.append({'R': got[0], 'held': got[1], 'how': got[2],
                             'key': s['key'], 'stop': s['risk'],
                             't': s['t'], 'side': s['side']})
            st = tally(rows)
            if base_rows is None:
                base_rows = rows
                dm, dt, _ = (0.0, 0.0, 0)
            else:
                dm, dt, _ = paired(base_rows, rows)
            per_day = len(rows) / float(weekdays)
            fw = L.forward([(x['R'], x['stop']) for x in rows], per_day)
            mx = st['mix']
            print('%-30s %5d %+8.4f %6.2f %6.1f %+8.4f %7.1f | %5.1f%% '
                  '%5.1f%% %6.1f%% | %+8.4f %6.2f | %d/%d/%d/%d'
                  % (name, st['n'], st['mean'], st['t'], st['wr'],
                     st['avg_loss'], st['full_pct'], fw['pass'], fw['blown'],
                     fw['notrade'], dm, dt,
                     mx['SL'], mx['TP'], mx['POL'], mx['TIME']))
            results.append((name, st, fw, dm, dt, pol, nullable, rows))

        # ── THE NULL. On the ORB the displaced level BEAT the real one.
        print('-' * 120)
        print('DISPLACED-LEVEL NULL (%d seeds, level moved +/- %.2f x risk - '
              'same mechanic, no structural meaning):' % (NULL_SEEDS, NULL_Z))
        for name, st, fw, dm, dt, pol, nullable, rows in results:
            if not nullable:
                continue
            field = 'D' if 'WRITTEN' in name else 'lvl'
            closes = c15 if '15m' in name else (c60 if '1h' in name
                                                else bars5_closes)
            means = []
            for seed in range(NULL_SEEDS):
                nrows = []
                for s in sigs:
                    h = hash((s['key'], seed, 0x5bd1)) & 0xffff
                    z = NULL_Z * (-1.0 if h & 1 else 1.0) * (
                        0.5 + (h >> 1 & 0xff) / 255.0)
                    def p(j, side, s=s, closes=closes, field=field, z=z):
                        c = closes.get(j)
                        if c is None:
                            return None
                        lv = s[field] - side * z * s['risk']
                        if (c < lv) if side > 0 else (c > lv):
                            return c
                        return None
                    got = resolve_policy(bars5, s['i5'], s['side'],
                                         s['entry'], s['stop'], target_R, p)
                    if got:
                        nrows.append(got[0])
                if nrows:
                    means.append(sum(nrows) / len(nrows))
            if not means:
                continue
            mu = sum(means) / len(means)
            sd = (math.sqrt(sum((x - mu) ** 2 for x in means)
                            / (len(means) - 1)) if len(means) > 1 else 0.0)
            edge = st['mean'] - mu
            flag = ('** NULL WINS - the level carries NOTHING **'
                    if edge < 0 else
                    ('real beats null by %.1f sd' % (edge / sd) if sd > 0
                     else ''))
            print('  %-30s real %+.4f   null %+.4f (sd %.4f)   edge %+.4f  %s'
                  % (name, st['mean'], mu, sd, edge, flag))

        # ── PER ERA. [[edge-is-2026-only]]: 111 trades in 2026 carried
        # +18.52 R of +20.53 once. A rule that only holds in one era is a
        # fluke with a p-value, so the paired delta vs HOLD is split here.
        print('-' * 120)
        print('PAIRED vs HOLD, PER ERA (negative = the exit costs money):')
        for name, st, fw, dm, dt, pol, nullable, rows in results[1:]:
            cells = []
            for era, f in (('2024-25', lambda x: x['t'].year < 2026),
                           ('2026', lambda x: x['t'].year >= 2026)):
                br = [x for x in base_rows if f(x)]
                pr = [x for x in rows if f(x)]
                m, t, k = paired(br, pr)
                cells.append('%s %+.4f (t%+5.2f n%4d)' % (era, m, t, k))
            print('  %-30s %s' % (name, '   '.join(cells)))

        # ── ★★ THE ARMING SWEEP. This is the question that actually
        # matters, because it is where HIS 3 Dec rule and this study
        # disagree. He is right that structure can shift any moment and a
        # fixed bank number is hindsight - but the trade that taught him
        # that had reached +2.39R. The desk's 19:37 override fired at a
        # peak of +0.44R. Those are not the same situation, and the
        # variable neither of us had measured is HOW MUCH OPEN PROFIT
        # must exist before judgement is allowed to close a trade.
        print('-' * 120)
        print('ARMING SWEEP - a premise exit may not fire until the trade '
              'has shown ARM R of open profit:')
        print('  %-26s %7s %8s %6s %8s %7s %7s %s'
              % ('policy @ arm', 'n POL', 'R/trade', 'P(pass)', 'avg loss',
                 'full%', 'win%', 'vs HOLD'))
        hold_pass = results[0][2]['pass']
        hold_mean = results[0][1]['mean']
        print('  %-26s %7s %+8.4f %6.1f%% %+8.4f %7.1f %7.1f %s'
              % ('A hold (no exit at all)', '-', hold_mean, hold_pass,
                 results[0][1]['avg_loss'], results[0][1]['full_pct'],
                 results[0][1]['wr'], 'baseline'))
        best = None
        for pname, pol in (('B 5m < LEVEL', POLICIES[1][1]),
                           ('C 15m < LEVEL', POLICIES[2][1]),
                           ('E 15m < WRITTEN', POLICIES[4][1]),
                           ('G 1h bias flip', POLICIES[6][1])):
            for arm in (0.0, 0.5, 1.0, 1.5, 2.0):
                rows = []
                for s in sigs:
                    p = lambda j, side, s=s, pol=pol: pol(j, side, s)
                    got = resolve_policy(bars5, s['i5'], s['side'],
                                         s['entry'], s['stop'], target_R,
                                         p, arm)
                    if got is None:
                        continue
                    rows.append({'R': got[0], 'held': got[1],
                                 'how': got[2], 'key': s['key'],
                                 'stop': s['risk'], 't': s['t'],
                                 'side': s['side']})
                st = tally(rows)
                fw = L.forward([(x['R'], x['stop']) for x in rows],
                               len(rows) / float(weekdays))
                dm, dt, _ = paired(base_rows, rows)
                mark = ''
                if fw['pass'] > hold_pass + 0.4:
                    mark = '  <<< BEATS HOLD'
                    if best is None or fw['pass'] > best[1]:
                        best = ('%s @ arm %.1f' % (pname, arm), fw['pass'])
                print('  %-26s %7d %+8.4f %6.1f%% %+8.4f %7.1f %7.1f '
                      '%+.4f (t%+5.2f)%s'
                      % ('%s @ %.1f' % (pname, arm), st['mix']['POL'],
                         st['mean'], fw['pass'], st['avg_loss'],
                         st['full_pct'], st['wr'], dm, dt, mark))
        if best:
            print('  >>> BEST ARMED POLICY: %s at P(pass) %.1f%% vs HOLD '
                  '%.1f%%' % (best[0], best[1], hold_pass))
        else:
            print('  >>> NOTHING BEATS HOLD AT ANY ARMING LEVEL.')

        # ── per-direction, because he banned long-only dogma
        print('-' * 120)
        print('BY DIRECTION (same policies, %.1fR):' % target_R)
        for name, st, fw, dm, dt, pol, nullable, rows in results:
            lo = L.stats([x['R'] for x in rows if x['side'] > 0])
            sh = L.stats([x['R'] for x in rows if x['side'] < 0])
            print('  %-30s LONG %+.4f (n%4d t%+5.2f)   SHORT %+.4f '
                  '(n%4d t%+5.2f)'
                  % (name, lo['mean'], lo['n'], lo['t'],
                     sh['mean'], sh['n'], sh['t']))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
