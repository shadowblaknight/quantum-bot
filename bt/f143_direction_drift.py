r"""THE HONEST VERSION. Overlap removed, because overlap was inflating
every t-stat I printed tonight.

14,866 entries with a 36h hold means each trade overlaps about 36
others. Overlapping trades are not independent observations, so the
standard error was far too small and every t was roughly sqrt(36) = 6x
too big. The fix is not a correction factor, it is to stop taking
overlapping trades - which is ALSO the live constraint: the bot holds
one position at a time and so do I. So this walks the tape forward and
takes the next signal only once the previous trade has closed.

That makes n small and honest instead of large and fake.

Also prints the 2026 price path, because "2026 shorts pay" has to be
checked against what gold actually did, or I am just reading a one-way
year and calling it a signal.
"""
import gzip
import hashlib
import json
import datetime as dt
import math

V = 'c:/Users/Omar Nasr/quantum-bot/data/market/tf_XAUUSD_1h.json.gz'
SPREAD = 0.43
SP = 40
HOLD = 36

bars = json.load(gzip.open(V, 'rt', encoding='utf-8'))
for b in bars:
    b['dt'] = dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S')
bars.sort(key=lambda b: b['dt'])
N = len(bars)
k = 2.0 / 51
e = bars[0]['c']
for i, b in enumerate(bars):
    e = b['c'] * k + e * (1 - k)
    b['e50'] = e
    b['gi'] = i

print('=' * 90)
print('WHAT GOLD ACTUALLY DID - month ends, so the sign can be checked')
print('=' * 90)
mon = {}
for b in bars:
    mon[(b['dt'].year, b['dt'].month)] = b['c']
ks = sorted(k2 for k2 in mon if k2[0] >= 2025)
line = []
for y, m in ks:
    line.append('%d-%02d %.0f' % (y, m, mon[(y, m)]))
for i in range(0, len(line), 6):
    print('   ' + '   '.join(line[i:i + 6]))
print('   LIVE NOW (1 Dec 2026, from the wire): 3614')


def trade(i, px, side):
    """Returns (exitIndex, R) at a 1R target, 40pt stop."""
    en = px + (SPREAD if side == 'L' else -SPREAD)
    stop = (en - SP) if side == 'L' else (en + SP)
    tgt = (en + SP) if side == 'L' else (en - SP)
    for j in range(i + 1, min(i + 1 + HOLD, N)):
        x = bars[j]
        hs = (x['l'] <= stop) if side == 'L' else (x['h'] >= stop)
        ht = (x['h'] >= tgt) if side == 'L' else (x['l'] <= tgt)
        if hs:
            return j, -1.0
        if ht:
            return j, 1.0
    j = min(i + HOLD, N - 1)
    fav = (bars[j]['c'] - en) if side == 'L' else (en - bars[j]['c'])
    return j, (fav - SPREAD) / SP


def sequential(cands, side):
    """One position at a time. No overlap, so n is honest."""
    out = []
    free = -1
    for i, px, t_ in cands:
        if i <= free:
            continue
        j, r = trade(i, px, side)
        out.append((t_, r))
        free = j
    return out


def tstat(v):
    n = len(v)
    if n < 2:
        return 0.0, 0.0
    m = sum(v) / n
    sd = math.sqrt(sum((x - m) ** 2 for x in v) / (n - 1))
    return m, (m / (sd / math.sqrt(n)) if sd > 0 else 0.0)


real = [(x['gi'], x['e50'], x['dt']) for x in bars[1:]
        if x['l'] <= x['e50'] <= x['h'] and 0 <= x['dt'].hour <= 14]
pool = [x for x in bars[1:] if 0 <= x['dt'].hour <= 14]
sc = sorted(((int(hashlib.md5(x['t'].encode()).hexdigest()[:8], 16), x)
             for x in pool), key=lambda z: z[0])
plac = sorted([(x['gi'], x['c'], x['dt']) for _, x in sc[:len(real)]],
              key=lambda z: z[0])

print()
print('=' * 90)
print('NON-OVERLAPPING, ONE POSITION AT A TIME  (stop %d, target 1R)' % SP)
print('=' * 90)
print('   entries        side    era        n    win%   exp R/tr      t')
ERAS = [('all 2004-2026', 2004, 2026), ('2004-2015', 2004, 2015),
        ('2016-2023', 2016, 2023), ('2024-2025', 2024, 2025),
        ('2026 only', 2026, 2026)]
keep = {}
for lab, src in (('ema50 touch ', real), ('PLACEBO hash', plac)):
    for side in ('L', 'S'):
        seq = sequential(src, side)
        for elab, y0, y1 in ERAS:
            v = [r for t_, r in seq if y0 <= t_.year <= y1]
            if len(v) < 15:
                continue
            m, t = tstat(v)
            w = 100.0 * sum(1 for x in v if x > 0) / len(v)
            flag = ''
            if t >= 2.0:
                flag = '  <<< SIGNIFICANT'
            elif t <= -2.0:
                flag = '  <<< against'
            print('   %s   %s  %-12s %4d  %5.1f%%  %+.4f    %+5.2f%s'
                  % (lab, 'LONG ' if side == 'L' else 'SHORT', elab,
                     len(v), w, m, t, flag))
            keep[(lab.strip(), side, elab)] = (m, t, len(v))
        print()

print('=' * 90)
print('DOES THE SETUP BEAT ITS OWN PLACEBO? (that is the only edge test)')
print('=' * 90)
print('   side   era            signal     placebo     signal - placebo')
for side in ('L', 'S'):
    for elab, _, _ in ERAS:
        a = keep.get(('ema50 touch', side, elab))
        b = keep.get(('PLACEBO hash', side, elab))
        if not a or not b:
            continue
        d = a[0] - b[0]
        verdict = 'adds nothing' if abs(d) < 0.02 else (
            'SETUP ADDS' if d > 0 else 'setup HURTS')
        print('   %s  %-14s %+.4f    %+.4f     %+.4f   %s'
              % ('LONG ' if side == 'L' else 'SHORT', elab, a[0], b[0], d,
                 verdict))
    print()

print('=' * 90)
print('AND THE SAME THING IN DOLLARS, at MY 2%% of $98,848 = $1,977')
print('=' * 90)
for side in ('L', 'S'):
    a = keep.get(('ema50 touch', side, '2026 only'))
    if not a:
        continue
    m, t, n = a
    print('   2026 %s  n=%d   %+.4f R/tr = %s/trade   t %+.2f'
          % ('LONG ' if side == 'L' else 'SHORT', n, m,
             '$' + format(m * 1977.0, ',.0f'), t))
print()
print('   8 trading days left. at the 2026 non-overlapping rate the number')
print('   of trades available is small - that is the real constraint, not')
print('   the per-trade edge.')
