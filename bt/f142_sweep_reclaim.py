r"""THE MECHANISM HE NAMED, tested on 22 years instead of on tonight.

His words, 1 Dec: "gold is a liquidity graber so it tent to fake out a
lot that's why you lose twice today." Today proved it in front of me -
the Asian session ran 3588.60, swept the sell-side, then rallied 88
points to 3677.28. I was short into it.

So stop fitting a condition to tonight and test the MECHANISM:

  SWEEP-AND-RECLAIM.  A session takes out a known prior-session level,
  then closes back INSIDE it. That failure to hold is the fake-out
  completing. The trade is to be on the side the stops were feeding,
  with the stop beyond the sweep extreme - the one place price has just
  proved it does not want to go.

  LONG  version: Asia sweeps the prior NY session LOW, then a bar closes
                 back ABOVE that low. Buy. Stop under the sweep low.
  SHORT version: Asia sweeps the prior NY session HIGH, then a bar closes
                 back BELOW it. Sell. Stop above the sweep high.

Both are measured on the same 22 years, split by 1D alignment, because my
own entry-precision work found ALIGNMENT dominates everything else and
that fading a stretched trend is the strongest prohibition in the book.

Rules of the measurement, same as always:
  - the reclaim is the SIGNAL, and entry is its close. Nothing after the
    entry bar is used to decide whether to take it. No survivorship: if
    the reclaim happened, the trade is in the sample, whatever followed.
  - a 1h bar that contains both target and stop counts as a STOP.
  - the real 0.43 spread is charged on entry and exit.
  - a trade unresolved at the window end is marked out at the last close.
"""
import gzip
import json
import datetime as dt
import math

V = 'c:/Users/Omar Nasr/quantum-bot/data/market/tf_XAUUSD_1h.json.gz'
SPREAD = 0.43
BUF = 2.0            # stop this far beyond the sweep extreme

bars = json.load(gzip.open(V, 'rt', encoding='utf-8'))
for b in bars:
    b['dt'] = dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S')
bars.sort(key=lambda b: b['dt'])
N = len(bars)
byday = {}
for b in bars:
    byday.setdefault(b['dt'].date(), []).append(b)
days = sorted(byday)
dclose = {d: byday[d][-1]['c'] for d in days}


def ema_series(vals, n):
    k = 2.0 / (n + 1)
    e = vals[0]
    out = [e]
    for v in vals[1:]:
        e = v * k + e * (1 - k)
        out.append(e)
    return out


cl = [dclose[d] for d in days]
E20, E50 = ema_series(cl, 20), ema_series(cl, 50)
e20p = {days[i]: E20[i - 1] for i in range(1, len(days))}
e50p = {days[i]: E50[i - 1] for i in range(1, len(days))}
adrp = {}
for i in range(15, len(days)):
    adrp[days[i]] = sum(
        max(x['h'] for x in byday[days[j]]) - min(x['l'] for x in byday[days[j]])
        for j in range(i - 14, i)) / 14.0

gi = {id(b): i for i, b in enumerate(bars)}

sig = []
for i in range(1, len(days)):
    prev, d = days[i - 1], days[i]
    ny = [x for x in byday[prev] if 15 <= x['dt'].hour <= 22]
    asia = [x for x in byday[prev] if x['dt'].hour >= 23] + \
           [x for x in byday[d] if x['dt'].hour <= 7]
    if len(ny) < 5 or len(asia) < 6 or d not in adrp or d not in e20p:
        continue
    refL = min(x['l'] for x in ny)
    refH = max(x['h'] for x in ny)
    adr = adrp[d]
    bull = dclose[prev] > e20p[d] and e20p[d] > e50p[d]
    bear = dclose[prev] < e20p[d] and e20p[d] < e50p[d]
    align = 'bull' if bull else ('bear' if bear else 'flat')

    # ---- LONG: sweep refL, then close back above it
    sweep = None
    for x in asia:
        if x['l'] < refL:
            sweep = min(sweep, x['l']) if sweep is not None else x['l']
        elif sweep is not None and x['c'] > refL:
            sig.append(dict(d=d, side='L', e=x['c'], sw=sweep, ref=refL,
                            i=gi[id(x)], adr=adr, align=align,
                            depth=(refL - sweep)))
            break

    # ---- SHORT: sweep refH, then close back below it
    sweep = None
    for x in asia:
        if x['h'] > refH:
            sweep = max(sweep, x['h']) if sweep is not None else x['h']
        elif sweep is not None and x['c'] < refH:
            sig.append(dict(d=d, side='S', e=x['c'], sw=sweep, ref=refH,
                            i=gi[id(x)], adr=adr, align=align,
                            depth=(sweep - refH)))
            break

print('SWEEP-AND-RECLAIM signals found: %d  (%d long, %d short) over %d days'
      % (len(sig), len([s for s in sig if s['side'] == 'L']),
         len([s for s in sig if s['side'] == 'S']), len(days)))
md = sorted(s['depth'] for s in sig)
print('  median sweep depth beyond the level: %.2f pts' % md[len(md) // 2])
for a in ('bull', 'bear', 'flat'):
    print('  1D %s: %4d signals' % (a, len([s for s in sig if s['align'] == a])))


def run(s, tgtR, hold=24):
    e = s['e'] + (SPREAD if s['side'] == 'L' else -SPREAD)
    if s['side'] == 'L':
        stop = s['sw'] - BUF
        risk = e - stop
        if risk <= 0:
            return None
        tgt = e + tgtR * risk
    else:
        stop = s['sw'] + BUF
        risk = stop - e
        if risk <= 0:
            return None
        tgt = e - tgtR * risk
    for j in range(s['i'] + 1, min(s['i'] + 1 + hold, N)):
        x = bars[j]
        hs = (x['l'] <= stop) if s['side'] == 'L' else (x['h'] >= stop)
        ht = (x['h'] >= tgt) if s['side'] == 'L' else (x['l'] <= tgt)
        if hs:
            return -1.0
        if ht:
            return tgtR
    j = min(s['i'] + hold, N - 1)
    fav = (bars[j]['c'] - e) if s['side'] == 'L' else (e - bars[j]['c'])
    return (fav - SPREAD) / risk


def mfeR(s, hold=24):
    e = s['e'] + (SPREAD if s['side'] == 'L' else -SPREAD)
    stop = (s['sw'] - BUF) if s['side'] == 'L' else (s['sw'] + BUF)
    risk = abs(e - stop)
    if risk <= 0:
        return None
    best = 0.0
    for j in range(s['i'] + 1, min(s['i'] + 1 + hold, N)):
        x = bars[j]
        hs = (x['l'] <= stop) if s['side'] == 'L' else (x['h'] >= stop)
        fav = (x['h'] - e) if s['side'] == 'L' else (e - x['l'])
        if hs:
            break
        best = max(best, (fav - SPREAD) / risk)
    return best


def tstat(v):
    n = len(v)
    if n < 2:
        return 0.0, 0.0
    m = sum(v) / n
    sd = math.sqrt(sum((x - m) ** 2 for x in v) / (n - 1))
    return m, (m / (sd / math.sqrt(n)) if sd > 0 else 0.0)


print()
print('=' * 96)
print('RISK SIZE: the stop is set by the sweep, so check it is tradable')
print('=' * 96)
rk = []
for s in sig:
    e = s['e'] + (SPREAD if s['side'] == 'L' else -SPREAD)
    stop = (s['sw'] - BUF) if s['side'] == 'L' else (s['sw'] + BUF)
    rk.append(abs(e - stop))
rk.sort()
print('  stop distance, points:  p10 %.1f   median %.1f   p90 %.1f   max %.1f'
      % (rk[len(rk) // 10], rk[len(rk) // 2], rk[9 * len(rk) // 10], rk[-1]))
print('  a 2%% risk of $1,977 at the median %.1f pt stop = %.2f lots'
      % (rk[len(rk) // 2], 1977.0 / (rk[len(rk) // 2] * 100.0)))

print()
print('=' * 96)
print('EXPECTANCY BY TARGET AND BY 1D ALIGNMENT   (24h hold cap)')
print('=' * 96)
print('  side  align   tgt     n    win%    exp R/tr      t         verdict')
for side in ('L', 'S'):
    for al in ('ALL', 'bull', 'bear', 'flat'):
        for tg in (1.0, 2.0, 3.0, 4.0):
            pool = [s for s in sig if s['side'] == side
                    and (al == 'ALL' or s['align'] == al)]
            v = [run(s, tg) for s in pool]
            v = [x for x in v if x is not None]
            if len(v) < 25:
                continue
            m, t = tstat(v)
            w = 100.0 * sum(1 for x in v if x > 0) / len(v)
            vd = ''
            if t >= 2.0:
                vd = 'SIGNIFICANT'
            elif t <= -2.0:
                vd = 'significant AGAINST'
            print('  %s  %-5s  %+.0fR  %4d  %5.1f%%   %+.4f    %+5.2f   %s'
                  % ('LONG ' if side == 'L' else 'SHORT', al, tg, len(v),
                     w, m, t, vd))
        print()

print('=' * 96)
print('HOW FAR DO THEY ACTUALLY RUN (MFE in R, before the stop)')
print('=' * 96)
print('  side  align      n   median   mean   >=1R   >=2R   >=3R   >=4R')
for side in ('L', 'S'):
    for al in ('ALL', 'bull', 'bear', 'flat'):
        pool = [s for s in sig if s['side'] == side
                and (al == 'ALL' or s['align'] == al)]
        v = [mfeR(s) for s in pool]
        v = [x for x in v if x is not None]
        if len(v) < 25:
            continue
        vs = sorted(v)
        print('  %s  %-5s %5d   %+.3f  %+.3f  %4.0f%%  %4.0f%%  %4.0f%%  %4.0f%%'
              % ('LONG ' if side == 'L' else 'SHORT', al, len(v),
                 vs[len(vs) // 2], sum(v) / len(v),
                 100.0 * sum(1 for x in v if x >= 1) / len(v),
                 100.0 * sum(1 for x in v if x >= 2) / len(v),
                 100.0 * sum(1 for x in v if x >= 3) / len(v),
                 100.0 * sum(1 for x in v if x >= 4) / len(v)))
