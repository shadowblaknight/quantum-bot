#!/usr/bin/env python3
r"""Run the lab. Every strategy, same battery, one league table.

  python3 bt/lab/run.py --list
  python3 bt/lab/run.py --all
  python3 bt/lab/run.py --only clock_long,event_impulse --verbose

Ranked by PASS minus BLOWN from the forward simulation, because that is the
only score that respects a deadline and a ruin boundary. R/trade is shown
but it is NOT the ranking: [[front-test-beats-backtest]] is the whole
reason this file exists.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import lab as L
import strategies as S


def main(argv):
    if '--list' in argv:
        print('%-22s %8s %10s %6s' % ('strategy', 'target', 'horizon', 'tf'))
        for k in sorted(S.REGISTRY):
            f, t, h, tf = S.REGISTRY[k]
            print('%-22s %7.1fR %8.1fh %6s' % (k, t, h / 12.0, tf))
        return 0

    only = None
    for a in argv:
        if a.startswith('--only'):
            only = (a.split('=', 1)[1] if '=' in a
                    else argv[argv.index(a) + 1]).split(',')
    verbose = '--verbose' in argv

    sys.stderr.write('loading the vault...\n')
    bars5 = L.load('XAUUSD', '5m')
    for i, b in enumerate(bars5):
        b['_i'] = i
    ctx = {'5m': bars5,
           '15m': L.resample(bars5, 15),
           '1h': L.resample(bars5, 60),
           '4h': L.resample(bars5, 240),
           '1d': L.resample(bars5, 1440)}
    days = len(set(b['t'].date() for b in bars5 if b['t'].weekday() < 5))
    sys.stderr.write('%d 5m bars, %d weekdays, %s -> %s\n'
                     % (len(bars5), days, bars5[0]['t'].date(),
                        bars5[-1]['t'].date()))

    names = sorted(S.REGISTRY) if not only else [n for n in only
                                                 if n in S.REGISTRY]
    print()
    print('THE LAB - %d strategies, stop checked BEFORE target, %.1f pt costs'
          % (len(names), L.COST_PTS))
    print('forward sim: %.1f days left, $%s -> $%s, floor $%s, risk %.0f%%, '
          'lot cap %.2f' % (L.DAYS_LEFT, format(int(L.EQUITY0), ','),
                            format(int(L.TARGET_EQ), ','),
                            format(int(L.FLOOR_EQ), ','),
                            L.RISK_PCT * 100, L.LOT_CAP))
    print()
    print(L.header())
    print('-' * 125)

    results = []
    for n in names:
        f, tgt, hor, tf = S.REGISTRY[n]
        try:
            sigs = f(bars5, ctx)
        except Exception as exc:
            print('%-22s FAILED: %s' % (n, exc))
            continue
        if not sigs:
            print('%-22s no signals' % n)
            continue
        # 12 independent nulls, averaged: one draw is not a control
        pl = [S.placebo_for(sigs, bars5, seed=k) for k in range(12)]
        res = L.evaluate(n, sigs, bars5, tgt, hor, days, placebo_signals=pl)
        print(L.line(res))
        results.append(res)

    print('-' * 125)
    print()
    rank = sorted(results, key=lambda r: -(r['fwd']['pass'] - r['fwd']['blown']))
    print('RANKED by PASS minus BLOWN (the only score that respects ruin):')
    for r in rank:
        a, fw, pl = r['all'], r['fwd'], r['placebo']
        edge = (a['mean'] - pl['mean']) if pl and pl['n'] else 0.0
        sd = r.get('placebo_sd', 0.0)
        zs = (edge / sd) if sd > 0 else 0.0
        verdict = []
        if a['t'] < 2.0:
            verdict.append('weak t')
        if edge <= 0.05:
            verdict.append('NO EDGE over placebo')
        if min(r['eras']['2024-25']['mean'],
               r['eras']['2026']['mean']) <= 0:
            verdict.append('era flips')
        if fw['notrade'] > 25:
            verdict.append('too rare')
        tagline = ', '.join(verdict) if verdict else 'SURVIVES ALL CHECKS'
        print('  %+6.1f  %-22s  R/tr %+.3f  t %5.2f  edge over null %+.3f '
              '(%.1f sd)  -> %s'
              % (fw['pass'] - fw['blown'], r['name'], a['mean'], a['t'],
                 edge, zs, tagline))

    if verbose:
        for r in rank:
            print()
            print(L.detail(r))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
