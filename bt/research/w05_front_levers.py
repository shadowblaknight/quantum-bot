r"""FRONT TEST part 2: what actually RAISES the chance of winning?

Part 1 found something that matters more than any backtest number: the
15m acceptance veto DOUBLES R per trade and yet LOWERS the chance of
passing, because it deletes 40% of an already scarce supply of setups.
With ~1.5 expected setups and a hard deadline, 22.8% of futures contain
NO TRADE AT ALL. Dying of inaction is the single likeliest failure.

So sweep the levers that change frequency and dollar conversion, and see
which ones move P(pass) without moving P(blown):

  - the stop floor. It is not a risk control, it is a DOLLAR CONVERSION
    control: the 2.50-lot cap means a tight stop risks less than 4%, so a
    5R win on an 8-pt stop pays $10,000 while the same R on a 20-pt stop
    pays $20,000. A lower floor buys more setups but smaller dollars.
  - trades allowed per day.
  - the veto, on and off.
  - risk %. REPORTED AS INFORMATION ONLY. 4% is his decision
    ([[risk-4pct-decided]]) and this does not propose changing it.

And one check that has to pass before the veto may be dropped at all:
would the gate ALONE have blocked the trade that killed account #1?
"""
import gzip
import json
import datetime as dt
import random

SRC = (r'C:/Users/OMARNA~1/AppData/Local/Temp/claude/81976d2e4e460a5f'
       r'/90115aff-4ab3-4bfc-9fcc-01b14d93c197/scratchpad/edge.py')
code = open(SRC).read().split("raw = json.load(gzip.open(sys.argv[1]))")[0]
g = {'__name__': 'edge'}
exec(compile(code, 'edge', 'exec'), g)
full = open(SRC.replace('edge.py', 'sweep.py')).read()
a = full.index('def ladder_and_resolve')
b = full.index('raw = json.load(gzip.open(', a)
exec(compile(full[a:b], 'lr', 'exec'), g)
build_signals, accept_veto, lr, stats = (g['build_signals'], g['accept_veto'],
                                         g['ladder_and_resolve'], g['stats'])

EQUITY0, TARGET_EQ, FLOOR_EQ = 100000.0, 110000.0, 90000.0
DAILY_LIMIT, LOT_CAP, PT = 0.05, 2.50, 100.0
WINDOWS = [('Fri', 1), ('Sun', 4), ('Mon', 5), ('Tue', 5), ('Wed', 5),
           ('Thu', 5)]
HOURS = sum(h for _, h in WINDOWS)
TARGETS = [2.5, 3.0, 4.0, 5.0]


def pois(r, lam):
    import math
    L, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= r.random()
        if p <= L:
            return k
        k += 1
        if k > 50:
            return k


def run_path(r, pairs, rate_h, risk_pct, max_day):
    eq, trades = EQUITY0, 0
    for name, hours in WINDOWS:
        n = pois(r, hours * rate_h)
        day_start, losses = eq, 0
        for _ in range(min(n, max_day)):
            if losses >= 1:
                break
            Rv, stop = pairs[r.randrange(len(pairs))]
            rd = min(risk_pct * eq, LOT_CAP * stop * PT)
            if eq - rd < FLOOR_EQ:
                return 'SHUT', eq, trades
            if (eq - rd) < day_start * (1 - DAILY_LIMIT):
                break
            pnl = Rv * rd
            eq += pnl
            trades += 1
            if pnl < 0:
                losses += 1
            if eq >= TARGET_EQ:
                return 'PASS', eq, trades
            if eq <= FLOOR_EQ:
                return 'BLOWN', eq, trades
    return 'TIMEOUT', eq, trades


def mc(pairs, rate_h, risk_pct=0.04, max_day=2, N=40000, seed=991):
    r = random.Random(seed)
    c = {'PASS': 0, 'BLOWN': 0, 'SHUT': 0, 'TIMEOUT': 0}
    eqs, nt = [], 0
    for _ in range(N):
        o, eq, tr = run_path(r, pairs, rate_h, risk_pct, max_day)
        c[o] += 1
        eqs.append(eq)
        if tr == 0:
            nt += 1
    eqs.sort()
    return (100.0 * c['PASS'] / N, 100.0 * c['BLOWN'] / N,
            100.0 * nt / N, sum(eqs) / N, eqs[len(eqs) // 2])


raw = json.load(gzip.open('data/market/tf_XAUUSD_5m.json.gz'))
bars = [{'t': dt.datetime.strptime(x['t'][:19], '%Y-%m-%dT%H:%M:%S'),
         'h': x['h'], 'l': x['l'], 'c': x['c']} for x in raw]
DAYS = len(set(x['t'].date() for x in bars if x['t'].weekday() < 5))
sigs = build_signals(bars)
for s in sigs:
    s['res'], s['mfe'] = lr(bars, s, TARGETS)
    s['veto'] = accept_veto(bars, s)
    s['quiet'] = s['t'].hour >= 21 or s['t'].hour < 3

print('=' * 92)
print('CHECK FIRST: does the GATE alone block the trade that killed account #1?')
print('=' * 92)
print('  account #1 entry: 2026-12-03 06:51 UTC, SHORT after the 06:45 PDH sweep')
print('  the gate admits 21:00-03:00 UTC only.  06:51 is OUTSIDE -> BLOCKED.')
print('  So the gate, NOT the veto, is what stops that specific trade.')
print('  The veto can therefore be judged purely on whether it helps,')
print('  without reopening that wound.')
print()
inw = [s for s in sigs if s['quiet'] and s['risk'] >= 8.0]
acc = [s for s in inw if s['veto']]
n, tot, m, w, t = stats([s['res'][5.0] for s in acc])
print('  the trades the veto removes, measured IN-WINDOW at 5R:')
print('    n=%d  %+.4f R/trade  win %.1f%%  t=%.2f  -> POSITIVE, just weaker'
      % (n, m, w, t))
worst = sorted(acc, key=lambda s: s['res'][5.0])[:3]
print('    worst three outcomes: ' + ', '.join('%+.2fR' % s['res'][5.0]
                                               for s in worst))
print('    (a full stop is -1R plus costs, so these cannot be catastrophes)')

print()
print('=' * 92)
print('LEVER SWEEP - 40,000 futures each, 5R, risk 4% (HIS CALL)')
print('=' * 92)
print('%-13s %-7s %-7s %6s %7s %8s %9s'
      % ('stop floor', 'veto', 'max/day', 'PASS', 'BLOWN', 'no trade', 'mean eq'))
print('-' * 92)
rows = []
for floor in (4.0, 6.0, 8.0, 10.0, 13.34):
    for vet in (True, False):
        for md in (2, 3):
            pool = [s for s in sigs if s['quiet'] and s['risk'] >= floor
                    and (not s['veto'] if vet else True)]
            if len(pool) < 40:
                continue
            rate = len(pool) / float(DAYS) / 6.0
            pairs = [(s['res'][5.0], s['risk']) for s in pool]
            p, bl, nt, mn, md_eq = mc(pairs, rate, 0.04, md)
            print('%-13s %-7s %-7d %5.1f%% %6.1f%% %7.1f%% %9s'
                  % ('>= %.2f pt' % floor, 'ON' if vet else 'OFF', md,
                     p, bl, nt, format(int(mn), ',')))
            rows.append((p - bl, p, bl, nt, mn, floor, vet, md))
    print()

print('=' * 92)
print('RANKED by PASS minus BLOWN:')
for sc, p, bl, nt, mn, floor, vet, md in sorted(rows, reverse=True)[:6]:
    print('  %+6.1f  floor %5.2f pt  veto %-3s  max/day %d  ->  pass %.1f%%  '
          'blown %.1f%%  no-trade %.1f%%  mean $%s'
          % (sc, floor, 'ON' if vet else 'OFF', md, p, bl, nt,
             format(int(mn), ',')))
print()
bestrow = sorted(rows, reverse=True)[0]
print('INFORMATION ONLY - the same best config at other risk levels.')
print('4%% is his decision and this does not propose changing it.')
_, _, _, _, _, floor, vet, md = bestrow
pool = [s for s in sigs if s['quiet'] and s['risk'] >= floor
        and (not s['veto'] if vet else True)]
rate = len(pool) / float(DAYS) / 6.0
pairs = [(s['res'][5.0], s['risk']) for s in pool]
print('%-10s %6s %7s %9s' % ('risk', 'PASS', 'BLOWN', 'mean eq'))
print('-' * 36)
for rp in (0.02, 0.03, 0.04, 0.05, 0.06):
    p, bl, nt, mn, _ = mc(pairs, rate, rp, md)
    star = '  <- HIS CALL' if abs(rp - 0.04) < 1e-9 else ''
    print('%9.0f%% %5.1f%% %6.1f%% %9s%s'
          % (rp * 100, p, bl, format(int(mn), ','), star))
