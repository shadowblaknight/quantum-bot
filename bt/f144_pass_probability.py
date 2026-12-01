r"""THE DECISION, v2. Two bugs of mine fixed first.

BUG 1: I printed "1.85 non-overlapping trades per calendar day" using the
RAW signal count (551) instead of the non-overlapping count. The real
rate is 100/298 = 0.34/day. And "trades available in 8 days: 1.1" was R
per day multiplied by 8 - R and trades mixed in one expression.

BUG 2: I let a "47% win rate at a +4R target" stand next to "only 12.5%
ever reach +4R" without reconciling them. They cannot both describe
target hits. The 47% counts any positive result, and most of those are
the 36h hold cap marking out in profit - NOT 4R hits. So the row was
never a 4R-target strategy; it was "run it 36h with a 40pt stop." Every
target is now decomposed into hit / stopped / timed-out so the number
cannot pretend to be something it isn't.

Then the only question that matters: given the measured R distribution,
what is the probability of being at $110,000 by 11 Dec, and of hitting
the floor on the way. Simulated off the EMPIRICAL trades, not a normal
curve, because the tail is the whole story.
"""
import gzip
import json
import datetime as dt
import math
import random

V = 'c:/Users/Omar Nasr/quantum-bot/data/market/tf_XAUUSD_1h.json.gz'
SPREAD, SP, HOLD = 0.43, 40, 36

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


def tstat(v):
    n = len(v)
    m = sum(v) / n
    sd = math.sqrt(sum((x - m) ** 2 for x in v) / (n - 1)) if n > 1 else 0.0
    return m, (m / (sd / math.sqrt(n)) if sd > 0 else 0.0)


def trade(i, px, tgtR):
    """Returns (exitIdx, R, how)."""
    en = px - SPREAD
    stop, tgt = en + SP, en - tgtR * SP
    for j in range(i + 1, min(i + 1 + HOLD, N)):
        x = bars[j]
        if x['h'] >= stop:
            return j, -1.0, 'stop'
        if x['l'] <= tgt:
            return j, float(tgtR), 'target'
    j = min(i + HOLD, N - 1)
    return j, (en - bars[j]['c'] - SPREAD) / SP, 'time'


sig = [(x['gi'], x['e50'], x['dt']) for x in bars[1:]
       if x['l'] <= x['e50'] <= x['h'] and 0 <= x['dt'].hour <= 14
       and x['dt'].year == 2026]
span = (sig[-1][2] - sig[0][2]).days

print('=' * 94)
print('2026 SHORT AT THE 1h ema50 TOUCH - every target DECOMPOSED')
print('=' * 94)
print('  tgt     n   target%%  stop%%  time%%   mean R    t    trades/day'
      '   R in 8 days')
books = {}
for tg in (1, 2, 3, 4, 6):
    out, free = [], -1
    for i, px, t_ in sig:
        if i <= free:
            continue
        j, r, how = trade(i, px, tg)
        out.append((r, how))
        free = j
    rs = [r for r, _ in out]
    m, t = tstat(rs)
    per_day = len(out) / float(span)
    books[tg] = rs
    print('  %+dR  %4d   %5.1f%%  %5.1f%% %5.1f%%  %+.4f  %+5.2f    %.3f'
          '        %+.2f R'
          % (tg, len(out),
             100.0 * sum(1 for _, h in out if h == 'target') / len(out),
             100.0 * sum(1 for _, h in out if h == 'stop') / len(out),
             100.0 * sum(1 for _, h in out if h == 'time') / len(out),
             m, t, per_day, m * per_day * 8))
print()
print('  -> the positive expectancy is NOT target hits. At +4R only %.1f%%'
      % (100.0 * sum(1 for r in books[4] if r >= 4) / len(books[4])))
print('     of trades ever reach the target; the edge comes from the 36h')
print('     mark-out being positive more often than the stop fires.')
print('  -> %.2f non-overlapping trades per calendar day = %.1f in 8 days.'
      % (len(books[4]) / float(span), len(books[4]) / float(span) * 8))

# ------------------------------------------------------- reachability
EQ, TGT, FLOOR = 98848.0, 110000.0, 92749.0
NEED = TGT - EQ
BEST = 4
rs = books[BEST]
ntr = int(round(len(rs) / float(span) * 8))
print()
print('=' * 94)
print('PROBABILITY OF PASSING BY 11 DEC - %d trades, empirical R, 40k paths'
      % ntr)
print('=' * 94)
print('  needed %s. floor %s (%s of room).'
      % ('$' + format(NEED, ',.0f'), '$' + format(FLOOR, ',.0f'),
         '$' + format(EQ - FLOOR, ',.0f')))
print()
print('  risk%   R needed   P(pass)   P(hit floor)   P(neither)   med end eq')
random.seed(20261201)
for rp in (0.02, 0.03, 0.04, 0.06, 0.08, 0.10):
    passes = floors = 0
    ends = []
    for _ in range(40000):
        eq = EQ
        done = False
        for _ in range(ntr):
            r = rs[random.randrange(len(rs))]
            eq += r * rp * eq
            if eq <= FLOOR:
                floors += 1
                done = True
                break
            if eq >= TGT:
                passes += 1
                done = True
                break
        ends.append(eq)
    ends.sort()
    print('  %4.0f%%    %+6.2f     %5.1f%%        %5.1f%%        %5.1f%%'
          '      %s'
          % (rp * 100, NEED / (EQ * rp), 100.0 * passes / 40000,
             100.0 * floors / 40000,
             100.0 * (40000 - passes - floors) / 40000,
             '$' + format(ends[20000], ',.0f')))

print()
print('  and the single-trade question, since one big winner is the only')
print('  realistic route:')
for rp in (0.02, 0.04, 0.06):
    need_r = NEED / (EQ * rp)
    p = 100.0 * sum(1 for r in rs if r >= need_r) / len(rs)
    print('    at %4.0f%% risk one trade must make %+.2f R to pass outright'
          ' - %.1f%% of measured trades did' % (rp * 100, need_r, p))
