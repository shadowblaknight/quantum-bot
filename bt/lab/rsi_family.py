#!/usr/bin/env python3
r"""THE RSI FAMILY - six ways people actually trade it, all futuretested.

Omar, 4 Dec 2026: "Learn and try to work with the rsi indicator many
proffesional traders do see how you can trade with it using futuretesting"

WHAT THE LITERATURE ACTUALLY SAYS, because the retail version and the
professional version are nearly opposites:

  Wilder (1978), the original: 70/30 as overbought/oversold, PLUS the
    'failure swing' - RSI fails to exceed its prior peak and then breaks
    the trough between them. The failure swing, not the 70/30 line, was
    Wilder's own signal.

  Cardwell / Constance Brown - RANGE RULES: in a bull trend RSI oscillates
    roughly 40-80 and finds SUPPORT at 40-50; in a bear trend 20-60, with
    RESISTANCE at 50-60. So 'overbought' in a bull trend is not a sell, it
    is confirmation. A RANGE SHIFT - breaking and then holding outside the
    band that used to contain it - is the regime change.

  Cardwell - POSITIVE / NEGATIVE REVERSALS, and this is the key insight:
    a POSITIVE reversal is price making a HIGHER low while RSI makes a
    LOWER low, and it is BULLISH CONTINUATION. The negative reversal is the
    mirror. These are WITH-TREND signals and they are the opposite of the
    classic divergence trade that retail takes as a reversal.

  Connors - RSI(2): a 2-period RSI below ~5 with price above its 200-period
    average, as a mean-reversion entry inside an established uptrend.

★ WHY THIS MATTERS TO ME SPECIFICALLY. My own blind reps measured that
counter-trend fades are where my money goes (4 of 6 trades, −2.79R) while
the one trend-continuation trade reached +3.37R. Cardwell's reversals and
range rules are CONTINUATION tools. So the professional reading of RSI and
my own measured weakness point the same way - which is a reason to test it
honestly, not a reason to believe it.

Every strategy here gets the same battery as everything else in the lab:
stop checked before target, real costs, era split, direction split, a
12-SEED null, and the forward account simulation (P(pass), P(blown),
P(no trade)) - which is what 'futuretesting' means on this desk.

  python3 bt/lab/rsi_family.py
  python3 bt/lab/rsi_family.py --tf 1h
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import strategies as S


# ───────────────────────────────────────────────────────── the six variants
def sig_classic(b, r, a, e200, e50):
    """1. THE RETAIL DEFAULT. RSI < 30 long, > 70 short, as a REVERSAL.
    Included because it is what most people mean by 'trading RSI' and it
    has to be measured, not assumed bad."""
    out = []
    for i in range(210, len(b)):
        if r[i] is None or r[i - 1] is None or a[i] <= 0:
            continue
        if r[i - 1] < 30 <= r[i]:
            out.append((i, 1))
        elif r[i - 1] > 70 >= r[i]:
            out.append((i, -1))
    return out


def sig_range_rules(b, r, a, e200, e50):
    """2. CARDWELL RANGE RULES. In a bull range RSI finds SUPPORT at 40-50:
    buy when it dips into that band and closes back above 50, while the
    regime is bull (RSI has tagged 70+ recently and not broken 35). Bear
    mirror at 50-60."""
    out = []
    for i in range(210, len(b)):
        if r[i] is None or a[i] <= 0:
            continue
        win = [x for x in r[i - 30:i] if x is not None]
        if len(win) < 25:
            continue
        bull = max(win) >= 70 and min(win) >= 35
        bear = min(win) <= 30 and max(win) <= 65
        dip = min(x for x in r[i - 4:i] if x is not None)
        pop = max(x for x in r[i - 4:i] if x is not None)
        if bull and 40 <= dip <= 50 and r[i] > 50:
            out.append((i, 1))
        elif bear and 50 <= pop <= 60 and r[i] < 50:
            out.append((i, -1))
    return out


def sig_positive_reversal(b, r, a, e200, e50):
    """3. CARDWELL POSITIVE / NEGATIVE REVERSALS - with-trend, and the
    opposite of classic divergence.
      positive: price HIGHER low while RSI makes a LOWER low  -> LONG
      negative: price LOWER high while RSI makes a HIGHER high -> SHORT
    Pivots are confirmed 2 bars later, so nothing uses the future."""
    out = []
    rlo, rhi = L.pivots(r, 2, 2)
    for k in range(1, len(rlo)):
        i, j = rlo[k - 1], rlo[k]
        if j < 210 or j - i > 40 or j - i < 3 or a[j] <= 0:
            continue
        if r[j] < r[i] and b[j]['l'] > b[i]['l'] and b[j]['c'] > e50[j]:
            out.append((j + 2, 1))          # +2 = pivot confirmation bar
    for k in range(1, len(rhi)):
        i, j = rhi[k - 1], rhi[k]
        if j < 210 or j - i > 40 or j - i < 3 or a[j] <= 0:
            continue
        if r[j] > r[i] and b[j]['h'] < b[i]['h'] and b[j]['c'] < e50[j]:
            out.append((j + 2, -1))
    return out


def sig_divergence_classic(b, r, a, e200, e50):
    """4. THE RETAIL DIVERGENCE TRADE, as a REVERSAL - the exact mirror of
    #3. price HIGHER high + RSI LOWER high -> short. Tested side by side
    with the positive reversal on purpose: same pivots, opposite reading."""
    out = []
    rlo, rhi = L.pivots(r, 2, 2)
    for k in range(1, len(rhi)):
        i, j = rhi[k - 1], rhi[k]
        if j < 210 or j - i > 40 or j - i < 3 or a[j] <= 0:
            continue
        if r[j] < r[i] and b[j]['h'] > b[i]['h']:
            out.append((j + 2, -1))
    for k in range(1, len(rlo)):
        i, j = rlo[k - 1], rlo[k]
        if j < 210 or j - i > 40 or j - i < 3 or a[j] <= 0:
            continue
        if r[j] > r[i] and b[j]['l'] < b[i]['l']:
            out.append((j + 2, 1))
    return out


def sig_connors2(b, r2, a, e200, e50):
    """5. CONNORS RSI(2). RSI(2) <= 5 with price above its 200-EMA -> long;
    >= 95 and below -> short. Mean reversion INSIDE a trend, which is a
    different animal from fading the trend itself."""
    out = []
    for i in range(210, len(b)):
        if r2[i] is None or a[i] <= 0:
            continue
        if r2[i] <= 5 and b[i]['c'] > e200[i]:
            out.append((i, 1))
        elif r2[i] >= 95 and b[i]['c'] < e200[i]:
            out.append((i, -1))
    return out


def sig_failure_swing(b, r, a, e200, e50):
    """6. WILDER'S OWN SIGNAL, not the 70/30 line. Top failure swing: RSI
    peaks above 70, pulls back, makes a LOWER peak still above ~50, then
    breaks the trough between the two peaks -> short. Bottom mirror."""
    out = []
    rlo, rhi = L.pivots(r, 2, 2)
    for k in range(1, len(rhi)):
        p1, p2 = rhi[k - 1], rhi[k]
        if p2 < 210 or p2 - p1 > 40 or a[p2] <= 0:
            continue
        if not (r[p1] > 70 and r[p2] < r[p1] and r[p2] > 50):
            continue
        troughs = [x for x in rlo if p1 < x < p2]
        if not troughs:
            continue
        tr = r[troughs[-1]]
        for i in range(p2 + 2, min(p2 + 12, len(b))):
            if r[i] is not None and r[i] < tr:
                out.append((i, -1))
                break
    for k in range(1, len(rlo)):
        p1, p2 = rlo[k - 1], rlo[k]
        if p2 < 210 or p2 - p1 > 40 or a[p2] <= 0:
            continue
        if not (r[p1] < 30 and r[p2] > r[p1] and r[p2] < 50):
            continue
        peaks = [x for x in rhi if p1 < x < p2]
        if not peaks:
            continue
        pk = r[peaks[-1]]
        for i in range(p2 + 2, min(p2 + 12, len(b))):
            if r[i] is not None and r[i] > pk:
                out.append((i, 1))
                break
    return out


VARIANTS = [
    ('rsi_classic_70_30', sig_classic, False),
    ('rsi_range_rules', sig_range_rules, False),
    ('rsi_positive_reversal', sig_positive_reversal, False),
    ('rsi_divergence_retail', sig_divergence_classic, False),
    ('rsi2_connors', sig_connors2, True),
    ('rsi_failure_swing', sig_failure_swing, False),
]


def build(name, fn, use_r2, bars5, ctx, tf, atr_mult, rsi_len=14):
    """Turn a signal list into tradeable orders. Stops are ATR-based and
    deliberately OUTSIDE the noise - my own reps died twice to stops inside
    it, on entry and on the trail."""
    b = ctx[tf]
    a = L.atr(b, 14)
    r = L.rsi(b, 2 if use_r2 else rsi_len)
    e200 = L.ema([x['c'] for x in b], 200)
    e50 = L.ema([x['c'] for x in b], 50)
    out = []
    last = -99
    for i, side in fn(b, r, a, e200, e50):
        if i >= len(b) or a[i] <= 0 or i - last < 3:
            continue
        c = b[i]['c']
        stop = c - atr_mult * a[i] if side > 0 else c + atr_mult * a[i]
        out.append({'i5': b[i]['i5'], 'side': side, 'entry': c,
                    'stop': stop, 'tag': name})
        last = i
    return out


def main(argv):
    tf = '15m'
    for k, v in enumerate(argv):
        if v == '--tf':
            tf = argv[k + 1]
    targets = [3.0]
    for k, v in enumerate(argv):
        if v == '--target':
            targets = [float(argv[k + 1])]

    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    ctx = {'5m': bars5, '15m': L.resample(bars5, 15),
           '1h': L.resample(bars5, 60), '4h': L.resample(bars5, 240)}
    days = len(set(b['t'].date() for b in bars5 if b['t'].weekday() < 5))

    print()
    print('THE RSI FAMILY on %s - %d weekdays, stop checked BEFORE target, '
          '%.1f pt costs' % (tf, days, L.COST_PTS))
    print('nulls are averaged over 12 seeds; FORWARD = the account sim '
          '(%.1f days left)' % L.DAYS_LEFT)
    print()
    print(L.header())
    print('-' * 125)
    res = []
    for T in targets:
        for name, fn, r2 in VARIANTS:
            sigs = build(name, fn, r2, bars5, ctx, tf, 1.75)
            if len(sigs) < 20:
                print('%-22s only %d signals' % (name, len(sigs)))
                continue
            pl = [S.placebo_for(sigs, bars5, seed=k) for k in range(12)]
            r = L.evaluate(name, sigs, bars5, T, 48 * 12, days,
                           placebo_signals=pl)
            print(L.line(r))
            res.append(r)
    print('-' * 125)
    print()
    print('RANKED by PASS minus BLOWN (the futuretest, not the backtest):')
    for r in sorted(res, key=lambda x: -(x['fwd']['pass'] - x['fwd']['blown'])):
        a, fw, p = r['all'], r['fwd'], r['placebo']
        edge = a['mean'] - p['mean'] if p and p['n'] else 0.0
        sd = r.get('placebo_sd', 0.0)
        z = edge / sd if sd else 0.0
        bad = []
        if a['t'] < 2.0:
            bad.append('weak t')
        if edge <= 0.05:
            bad.append('NO EDGE over null')
        if min(r['eras']['2024-25']['mean'], r['eras']['2026']['mean']) <= 0:
            bad.append('era flips')
        if fw['notrade'] > 25:
            bad.append('too rare')
        print('  %+6.1f  %-22s R/tr %+.3f  t %5.2f  edge %+.3f (%.1f sd)  '
              '-> %s' % (fw['pass'] - fw['blown'], r['name'], a['mean'],
                         a['t'], edge, z,
                         ', '.join(bad) or 'SURVIVES ALL CHECKS'))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
