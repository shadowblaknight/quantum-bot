r"""The actionable version, and the three ways it could still be a lie.

Stage 1 and 2 said: the setup loses at EVERY target when taken at every
hour, and the ONLY thing that survives is 21:00-03:00 UTC, where the result
improves monotonically with the target (+0.23 R/trade at 5R, t=2.56).

Three things must be checked before that is allowed to change any rule:

 1. THE STOP-BAND FLOOR MOVES WITH THE TARGET. The 13.34 pt floor exists
    because at a 3R target the 2.50-lot cap makes anything tighter worth
    less than the $10,000 Phase 1 needs. At 4R the floor is 10.0 pts, at
    5R it is 8.0. So a higher target does not just pay more per trade, it
    ENLARGES the tradeable set - and with six days left, opportunity count
    is the binding constraint, not R/trade.

 2. MULTIPLICITY. Eight hour-blocks were examined; t=2.42 on the best of
    eight is not t=2.42 on one hypothesis. The defence is that this window
    was NOT discovered here - [[gold-clock-anomaly]] found LONG 22-06 /
    SHORT 07-12 UTC at t=4.1 over 22 YEARS by a completely different
    method. So this is CONFIRMATION of a prior, not a fresh fishing trip.
    Report the direction split to see whether that prior's SIGN holds too.

 3. THE PLACEBO MUST LIVE IN THE SAME WINDOW. A placebo over all hours
    cannot test an hours-based claim. Re-run the meaningless-level null
    restricted to 21:00-03:00: if the null also pays there, the window is
    doing the work and the LEVEL is decoration - which would still be
    useful, but a completely different rule.
"""
import gzip
import json
import datetime as dt
import sys
import importlib.util

SRC = (r'C:/Users/OMARNA~1/AppData/Local/Temp/claude/81976d2e4e460a5f'
       r'/90115aff-4ab3-4bfc-9fcc-01b14d93c197/scratchpad/edge.py')
code = open(SRC).read().split("raw = json.load(gzip.open(sys.argv[1]))")[0]
g = {'__name__': 'edge'}
exec(compile(code, 'edge', 'exec'), g)
build_signals, accept_veto, stats = (g['build_signals'], g['accept_veto'],
                                     g['stats'])
COST_PTS, HORIZON = g['COST_PTS'], g['HORIZON']

SWEEPSRC = SRC.replace('edge.py', 'sweep.py')
full = open(SWEEPSRC).read()
a = full.index('def ladder_and_resolve')
b = full.index('raw = json.load(gzip.open(', a)
exec(compile(full[a:b], 'lr', 'exec'), g)
ladder_and_resolve = g['ladder_and_resolve']

TARGETS = [3.0, 4.0, 5.0]
# floor = 10000 / (target * 100 * 2.50 lots): the tightest stop whose capped
# target still clears the $10,000 Phase 1 needs
FLOOR = dict((T, 10000.0 / (T * 100 * 2.50)) for T in TARGETS)

raw = json.load(gzip.open('data/market/tf_XAUUSD_5m.json.gz'))
bars = [{'t': dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S'),
         'h': b['h'], 'l': b['l'], 'c': b['c']} for b in raw]
DAYS = len(set(b['t'].date() for b in bars
               if b['t'].weekday() < 5))

print('%d bars, %d weekdays, %s -> %s'
      % (len(bars), DAYS, bars[0]['t'].date(), bars[-1]['t'].date()))
print('stop checked BEFORE target; %.1f pt costs; %dh horizon'
      % (COST_PTS, HORIZON // 12))
print('$10,000 floor per target (2.50 lot cap): '
      + '  '.join('%.1fR->%.1fpt' % (T, FLOOR[T]) for T in TARGETS))

for tag, placebo in (('REAL', False), ('PLACEBO', True)):
    sigs = build_signals(bars, placebo=placebo)
    for s in sigs:
        s['res'], s['mfe'] = ladder_and_resolve(bars, s, TARGETS)
        s['era'] = '2026' if s['t'].year == 2026 else '2024-25'
        s['quiet'] = s['t'].hour >= 21 or s['t'].hour < 3
    print()
    print('=' * 86)
    print('%s   (%d signals)' % (tag, len(sigs)))
    print('=' * 86)
    print('%-5s %-30s %5s %7s %8s %8s %6s %6s'
          % ('tgt', 'population', 'n', 'per day', 'total R', 'R/trade',
             'win%', 't'))
    print('-' * 86)
    for T in TARGETS:
        rows = [
            ('21-03h, stop >= %.1f pt' % FLOOR[T],
             lambda s, T=T: s['quiet'] and s['risk'] >= FLOOR[T]),
            ('   of those: LONG (low swept)',
             lambda s, T=T: s['quiet'] and s['risk'] >= FLOOR[T]
             and not s['short']),
            ('   of those: SHORT (high swept)',
             lambda s, T=T: s['quiet'] and s['risk'] >= FLOOR[T]
             and s['short']),
            ('03-21h, stop >= %.1f pt  [AVOID]' % FLOOR[T],
             lambda s, T=T: (not s['quiet']) and s['risk'] >= FLOOR[T]),
        ]
        for nm, f in rows:
            rs = [s['res'][T] for s in sigs if f(s)]
            n, tot, mean, wr, t = stats(rs)
            print('%4.1fR %-30s %5d %7.2f %8.1f %8.4f %5.1f%% %6.2f'
                  % (T, nm, n, n / float(DAYS), tot, mean, wr, t))
        if not placebo:
            f = rows[0][1]
            for era in ('2024-25', '2026'):
                rs = [s['res'][T] for s in sigs if f(s) and s['era'] == era]
                n, tot, mean, wr, t = stats(rs)
                print('%4.1fR %-30s %5d %7s %8.1f %8.4f %5.1f%% %6.2f'
                      % (T, '   era ' + era, n, '-', tot, mean, wr, t))
        print()
    if not placebo:
        keep = sigs

print()
print('=' * 86)
print('WHAT THIS MEANS FOR SIX DAYS - opportunity count is the constraint')
print('=' * 86)
for T in TARGETS:
    sub = [s for s in keep if s['quiet'] and s['risk'] >= FLOOR[T]]
    rs = [s['res'][T] for s in sub]
    n, tot, mean, wr, t = stats(rs)
    per6 = 6.0 * n / DAYS
    pwin = wr / 100.0
    pnone = (1 - pwin) ** per6 if per6 > 0 else 1.0
    print('%4.1fR  stop >= %4.1f pt : %5d signals = %.2f per day = %.1f in 6 days'
          % (T, FLOOR[T], n, n / float(DAYS), per6))
    print('        win %.1f%% -> P(at least one winner in 6 days) = %.0f%%'
          % (wr, 100 * (1 - pnone)))
    print('        one winner pays %dR = $%s on $4,000 risk'
          % (T, format(int(T * 4000), ',')))
