r"""3R loses. Is there ANY target where this setup pays - and where is it?

A 24.7% hit rate at 3R sits almost exactly on the 25% breakeven line for
3:1 odds, so the spread alone sinks it. That is not 'the setup is broken',
it is 'the TARGET is wrong'. The signals do not depend on the target, so
build them once and resolve at many.

Also reports the MFE ladder: of every signal, what fraction EVER trades
+0.5R, +1R, ... before its stop. That ladder is the thing a target has to
be chosen from, and nobody on this project has ever printed it for this
setup.
"""
import gzip
import json
import datetime as dt
import sys
import importlib.util

SRC = (r'C:/Users/OMARNA~1/AppData/Local/Temp/claude/81976d2e4e460a5f'
       r'/90115aff-4ab3-4bfc-9fcc-01b14d93c197/scratchpad/edge.py')
spec = importlib.util.spec_from_file_location('edge', SRC)
edge = importlib.util.module_from_spec(spec)
sys.argv = ['edge', 'x']
src = open(SRC).read().split('# \u2500' * 1)[0]
# import only the pieces, not the __main__ block
code = open(SRC).read()
code = code.split("raw = json.load(gzip.open(sys.argv[1]))")[0]
g = {'__name__': 'edge'}
exec(compile(code, 'edge', 'exec'), g)

build_signals = g['build_signals']
accept_veto = g['accept_veto']
stats = g['stats']
COST_PTS, HORIZON = g['COST_PTS'], g['HORIZON']
BAND_LO, BAND_HI = g['BAND_LO'], g['BAND_HI']


def ladder_and_resolve(bars, sig, targets):
    """ONE forward walk. Returns, per target, the R result; plus the MFE
    reached before the stop. Stop is checked BEFORE the target, always."""
    e, st, rk, short = sig['entry'], sig['stop'], sig['risk'], sig['short']
    n = len(bars)
    res = dict((T, None) for T in targets)
    mfe_pre_stop = 0.0
    stopped_at = None
    for j in range(sig['i'] + 1, min(sig['i'] + 1 + HORIZON, n)):
        h, l = bars[j]['h'], bars[j]['l']
        hit_stop = (h >= st) if short else (l <= st)
        if hit_stop:
            stopped_at = j
            # targets not yet filled are losses
            for T in targets:
                if res[T] is None:
                    res[T] = -1.0 - COST_PTS / rk
            break
        fav = (e - l) if short else (h - e)
        mfe_pre_stop = max(mfe_pre_stop, fav / rk)
        for T in targets:
            if res[T] is None:
                tgt = e - T * rk if short else e + T * rk
                if (l <= tgt) if short else (h >= tgt):
                    res[T] = T - COST_PTS / rk
    if stopped_at is None:
        j = min(sig['i'] + HORIZON, n - 1)
        cl = bars[j]['c']
        mark = ((e - cl) if short else (cl - e)) / rk - COST_PTS / rk
        for T in targets:
            if res[T] is None:
                res[T] = mark
    return res, mfe_pre_stop


raw = json.load(gzip.open('data/market/tf_XAUUSD_5m.json.gz'))
bars = [{'t': dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S'),
         'h': b['h'], 'l': b['l'], 'c': b['c']} for b in raw]

TARGETS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0, 5.0]
sigs = build_signals(bars)
print('%d signals, %d bars, %s -> %s'
      % (len(sigs), len(bars), bars[0]['t'].date(), bars[-1]['t'].date()))
print('stop checked BEFORE target every bar; %.1f pt costs; %dh horizon'
      % (COST_PTS, HORIZON // 12))

for s in sigs:
    s['res'], s['mfe'] = ladder_and_resolve(bars, s, TARGETS)
    s['veto'] = accept_veto(bars, s)
    s['era'] = '2026' if s['t'].year == 2026 else '2024-25'
    s['band'] = BAND_LO <= s['risk'] <= BAND_HI
    s['quiet'] = s['t'].hour >= 21 or s['t'].hour < 3

print()
print('MFE LADDER - fraction of signals that EVER trade this far before the stop')
print('%-10s %8s' % ('reaches', 'share'))
print('-' * 20)
n = len(sigs)
for T in TARGETS:
    k = len([s for s in sigs if s['mfe'] >= T])
    print('%+9.2fR %7.1f%%' % (T, 100.0 * k / n))

print()
print('TARGET SWEEP - every signal, and the subsets that survived stage 1')
print('%-7s %-28s %6s %9s %9s %7s %7s' %
      ('target', 'population', 'n', 'total R', 'R/trade', 'win%', 't'))
print('-' * 80)
pops = [
    ('ALL signals', lambda s: True),
    ('in stop band', lambda s: s['band']),
    ('21:00-03:00 UTC only', lambda s: s['quiet']),
    ('band + 21:00-03:00', lambda s: s['band'] and s['quiet']),
]
best = []
for T in TARGETS:
    for nm, f in pops:
        rs = [s['res'][T] for s in sigs if f(s)]
        k, tot, mean, wr, t = stats(rs)
        print('%6.2fR %-28s %6d %9.1f %9.4f %6.1f%% %7.2f'
              % (T, nm, k, tot, mean, wr, t))
        best.append((mean, t, T, nm, k, tot))
    print()

print('=' * 80)
print('RANKED BY R/trade (needs n >= 150 and t >= 2 to be worth anything):')
for mean, t, T, nm, k, tot in sorted(best, reverse=True)[:10]:
    flag = 'OK' if (k >= 150 and t >= 2.0) else '--'
    print('  %s %6.2fR %-24s n=%5d  %+.4f R/tr  total %+8.1f  t=%5.2f'
          % (flag, T, nm, k, mean, tot, t))
print('=' * 80)

# the era test on whatever won
print()
print('ERA SPLIT on the best few - a result that dies here is an artifact')
for mean, t, T, nm, k, tot in sorted(best, reverse=True)[:5]:
    f = dict(pops)[nm]
    print('  %6.2fR %-24s' % (T, nm), end='')
    for era in ('2024-25', '2026'):
        rs = [s['res'][T] for s in sigs if f(s) and s['era'] == era]
        k2, tot2, m2, w2, t2 = stats(rs)
        print('  %s n=%4d %+.3f R/tr t=%5.2f' % (era, k2, m2, t2), end='')
    print()
