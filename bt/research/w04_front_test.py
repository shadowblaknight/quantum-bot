r"""FRONT TEST. Not what the setup did - what happens to THIS account, from
here, across every path the next six windows can take.

His correction, 4 Dec: "i don't need you to do backtests i need fronttests
simulations to the future every scenario remember we are trading the future
not the past".

He is right, and a backtest cannot answer the question that matters, because
this account is PATH DEPENDENT. Mean R per trade is irrelevant when:
  - two losses shut the desk ($92,160 leaves less than one trade's risk)
  - one loss shuts the DAY (at 4% a second breaches the -5% daily limit)
  - the 2.50-lot cap means a tight stop risks LESS than 4%, so R does not
    convert to dollars at a fixed rate
  - there are only ~1.5 setups expected, so the ORDER of two outcomes
    decides the week

So: simulate forward. Arrivals are Poisson per window at the measured
in-window rate. Outcomes are BOOTSTRAPPED (R, stop) PAIRS from the real
in-window signals - not a fitted normal, because the whole edge is in a fat
right tail that a normal would erase. Then apply the real FTMO rules bar by
bar and count what actually happens to the account.

WHAT THIS CANNOT DO, said plainly: it cannot simulate judgement. THE EXIT
RULE says there is no exit number, and a discretionary exit is not
mechanisable ([[llm-exit-untestable]], [[feedback-ratchet-not-in-tv]]). So
the policies below are FIXED-TARGET BOUNDS. Judgement is meant to beat the
'bank early' rows and approach the 'run' row; it is not modelled as better.
"""
import gzip
import json
import datetime as dt
import random
import sys

SRC = (r'C:/Users/OMARNA~1/AppData/Local/Temp/claude/81976d2e4e460a5f'
       r'/90115aff-4ab3-4bfc-9fcc-01b14d93c197/scratchpad/edge.py')
code = open(SRC).read().split("raw = json.load(gzip.open(sys.argv[1]))")[0]
g = {'__name__': 'edge'}
exec(compile(code, 'edge', 'exec'), g)
full = open(SRC.replace('edge.py', 'sweep.py')).read()
a = full.index('def ladder_and_resolve')
b = full.index('raw = json.load(gzip.open(', a)
exec(compile(full[a:b], 'lr', 'exec'), g)
build_signals, accept_veto, lr = (g['build_signals'], g['accept_veto'],
                                  g['ladder_and_resolve'])

# ───────────────────────────────────────────────────── the account, as it is
EQUITY0 = 100000.0
TARGET_EQ = 110000.0          # Phase 1
FLOOR_EQ = 90000.0            # -10% max loss
DAILY_LIMIT = 0.05            # -5% of the day's starting balance
RISK_PCT = 0.04               # HIS CALL. Not re-litigated here.
LOT_CAP = 2.50
PT_VALUE = 100.0              # $ per point per lot

# the six windows left, in hours of eligible 21:00-03:00 UTC time
WINDOWS = [('Fri 4 Dec', 1), ('Sun 6 Dec', 4), ('Mon 7 Dec', 5),
           ('Tue 8 Dec', 5), ('Wed 9 Dec', 5), ('Thu 10 Dec', 5)]
TARGETS = [2.5, 3.0, 4.0, 5.0]


def risk_dollars(equity, stop_pts):
    """The cap is the whole reason R does not equal dollars."""
    want = RISK_PCT * equity
    capped = LOT_CAP * stop_pts * PT_VALUE
    return min(want, capped)


def run_path(rng, pool, rate_per_hour, target, max_per_day=2):
    """One possible future. Returns (outcome, equity, n_trades, day_ended)."""
    eq = EQUITY0
    budget_floor = FLOOR_EQ
    trades = 0
    for wi, (name, hours) in enumerate(WINDOWS):
        lam = hours * rate_per_hour
        n_setups = rng.poisson(lam) if hasattr(rng, 'poisson') else _pois(rng, lam)
        day_start = eq
        losses_today = 0
        for _ in range(min(n_setups, max_per_day)):
            if losses_today >= 1:
                break                      # one loss shuts the day
            r_dollars = None
            R, stop = pool[rng.randrange(len(pool))]
            r_dollars = risk_dollars(eq, stop)
            # would a full loss break the floor? then the desk is shut
            if eq - r_dollars < budget_floor:
                return ('SHUT (no room)', eq, trades, wi)
            # would it break today's -5%?
            if (eq - r_dollars) < day_start * (1 - DAILY_LIMIT):
                break
            pnl = R * r_dollars
            eq += pnl
            trades += 1
            if pnl < 0:
                losses_today += 1
            if eq >= TARGET_EQ:
                return ('PASS', eq, trades, wi)
            if eq <= budget_floor:
                return ('BLOWN', eq, trades, wi)
    return ('TIMEOUT', eq, trades, len(WINDOWS))


def _pois(rng, lam):
    """Knuth, so the sim does not need numpy."""
    import math
    L = math.exp(-lam)
    k, p = 0, 1.0
    while True:
        p *= rng.random()
        if p <= L:
            return k
        k += 1
        if k > 50:
            return k


class R(object):
    def __init__(self, seed):
        self.r = random.Random(seed)

    def random(self):
        return self.r.random()

    def randrange(self, n):
        return self.r.randrange(n)

    def poisson(self, lam):
        return _pois(self.r, lam)


# ─────────────────────────────────────────────── build the outcome pools
raw = json.load(gzip.open('data/market/tf_XAUUSD_5m.json.gz'))
bars = [{'t': dt.datetime.strptime(x['t'][:19], '%Y-%m-%dT%H:%M:%S'),
         'h': x['h'], 'l': x['l'], 'c': x['c']} for x in raw]
DAYS = len(set(x['t'].date() for x in bars if x['t'].weekday() < 5))

sigs = build_signals(bars)
for s in sigs:
    s['res'], s['mfe'] = lr(bars, s, TARGETS)
    s['veto'] = accept_veto(bars, s)
    s['quiet'] = s['t'].hour >= 21 or s['t'].hour < 3

gated = [s for s in sigs if s['quiet'] and s['risk'] >= 8.0 and not s['veto']]
loose = [s for s in sigs if s['quiet'] and s['risk'] >= 8.0]
allhr = [s for s in sigs if s['risk'] >= 8.0 and not s['veto']]

RATE = {'gated': len(gated) / float(DAYS) / 6.0,
        'loose': len(loose) / float(DAYS) / 6.0,
        'allhr': len(allhr) / float(DAYS) / 24.0}

print('FRONT TEST - every path the next six windows can take')
print('=' * 78)
print('account $%s  ->  PASS $%s   BLOWN $%s   risk %.0f%%  lot cap %.2f'
      % (format(int(EQUITY0), ','), format(int(TARGET_EQ), ','),
         format(int(FLOOR_EQ), ','), RISK_PCT * 100, LOT_CAP))
print('windows left: ' + ', '.join('%s(%dh)' % (n, h) for n, h in WINDOWS)
      + '  = %dh' % sum(h for _, h in WINDOWS))
print('outcomes bootstrapped as (R, stop) PAIRS from real signals, so the')
print('2.50-lot cap is applied honestly per trade. Arrivals Poisson.')
print()
print('%-34s %5s %10s %9s'
      % ('policy', 'n', 'setups/wk', 'mean R'))
print('-' * 78)

POLICIES = []
for pname, pool, key in (('GATE 21-03h + veto (THE CONFIG)', gated, 'gated'),
                         ('GATE 21-03h, no veto (more shots)', loose, 'loose'),
                         ('NO GATE, all 24h (what I was doing)', allhr, 'allhr')):
    for T in TARGETS:
        pairs = [(s['res'][T], s['risk']) for s in pool]
        exp = sum(h for _, h in WINDOWS) * RATE[key]
        mean = sum(p[0] for p in pairs) / len(pairs)
        POLICIES.append((pname, T, pairs, RATE[key], exp, mean))

seen = set()
for pname, T, pairs, rate, exp, mean in POLICIES:
    if pname not in seen:
        print('%-34s %5d %10.2f %9s' % (pname, len(pairs), exp, ''))
        seen.add(pname)

N = 60000
print()
print('%d paths per policy' % N)
print()
print('%-34s %5s %7s %7s %7s %8s %9s'
      % ('policy', 'tgt', 'PASS', 'BLOWN', 'no trd', 'med eq', 'mean eq'))
print('-' * 86)
best = []
for pname, T, pairs, rate, exp, mean in POLICIES:
    rng = R(12345)
    cnt = {'PASS': 0, 'BLOWN': 0, 'TIMEOUT': 0, 'SHUT (no room)': 0}
    eqs, notrade = [], 0
    for _ in range(N):
        out, eq, tr, wi = run_path(rng, pairs, rate, T)
        cnt[out] = cnt.get(out, 0) + 1
        eqs.append(eq)
        if tr == 0:
            notrade += 1
    eqs.sort()
    med = eqs[len(eqs) // 2]
    mn = sum(eqs) / len(eqs)
    pas = 100.0 * cnt['PASS'] / N
    blo = 100.0 * cnt['BLOWN'] / N
    print('%-34s %4.1fR %6.1f%% %6.1f%% %6.1f%% %8s %9s'
          % (pname, T, pas, blo, 100.0 * notrade / N,
             format(int(med), ','), format(int(mn), ',')))
    best.append((pas - blo, pas, blo, mn, pname, T))
print('-' * 86)
print()
print('RANKED by PASS%% minus BLOWN%% (the only score that respects ruin):')
for score, pas, blo, mn, pname, T in sorted(best, reverse=True)[:8]:
    print('  %+6.1f   %4.1fR  %-34s pass %.1f%%  blown %.1f%%  mean $%s'
          % (score, T, pname, pas, blo, format(int(mn), ',')))
