r"""THE QUESTION NOBODY ASKED: does the desk's own setup win?

The tripwire replay produces, for every sweep+reclaim it would have fired,
an ENTRY (the reclaim close), a STOP (beyond the wick + buffer) and a RISK
in points. That is a complete, mechanical trade specification. So walk every
one of them FORWARD on the real 5m bars and settle it.

Rules, all conservative, all stated before the numbers:
  - entry at the alert bar's CLOSE (the desk enters at market on that read)
  - the STOP IS CHECKED BEFORE THE TARGET in every bar. A bar that spans
    both is a LOSS. Without this, every trailing study on this project
    flattered itself.
  - costs: 0.5 pt in + 0.5 pt out = 1.0 pt, charged against the result.
    The journal's own fills priced 17 pt of stop as 18 pt of loss.
  - resolution capped at 288 bars (24h). Unresolved = marked to market.
  - R is measured in units of the trade's OWN risk, so a 6-pt stop and a
    25-pt stop are comparable.

Splits that matter, because the project has already been burned by each:
  - ERA. [[edge-is-2026-only]]: 111 trades in 2026 carried +18.52 R of
    +20.53. Any result that does not survive an era split is a 2026 artifact.
  - DIRECTION. [[gold-direction-not-alignment]]: shorts bled in BOTH regimes.
  - THE 15m ACCEPTANCE VETO. This is the rule that was added after account
    #1 died taking a 5m reclaim while the 15m had closed through the level.
    It has NEVER been measured. If it does nothing, I need to know.
  - A PLACEBO. [[placebo-floor]] and [[placebo-needs-different-mechanism]]:
    a null that shares the mechanism bounds TUNING, not EFFECT. So the
    placebo here is the same gates fired at a level that is NOT structural -
    a price taken from a bar 500 bars earlier. Same machinery, same stop
    geometry, same costs, no structural meaning.
"""
import gzip
import json
import datetime as dt
import sys
import random

MAX_OUT, MIN_STOP, MAX_STOP_ADR = 6, 4.0, 0.25
BUF_FRAC, ADR_LEN, MIN_DAY_RNG = 0.025, 14, 5.0
COST_PTS = 1.0
HORIZON = 288          # 24h on 5m
BAND_LO, BAND_HI = 13.34, 26.82


# ───────────────────────────────────────────── the tripwire, fixed version
class Trip(object):
    def __init__(self, is_high):
        self.is_high = is_high
        self.st, self.ext, self.age, self.wlv = 0, None, 0, None
        self.arm_i = None

    def step(self, lv, valid, h, l, c, i):
        fired = False
        moved = (self.wlv is not None and lv is not None and self.wlv != lv)
        if moved:
            self.st, self.ext, self.age, self.arm_i = 0, None, 0, None
        if (not valid) or lv is None:
            self.st, self.ext, self.age, self.arm_i = 0, None, 0, None
        else:
            if self.st == 0 and (h > lv if self.is_high else l < lv):
                self.st, self.age, self.arm_i = 1, 0, i
                self.ext = h if self.is_high else l
            elif self.st == 1:
                self.ext = (max(self.ext, h) if self.is_high
                            else min(self.ext, l))
                self.age += 1
            if self.st == 1 and (c < lv if self.is_high else c > lv):
                fired = True
                self.st, self.age = 0, 0
            elif self.st == 1 and self.age > MAX_OUT:
                self.st, self.ext, self.age, self.arm_i = 0, None, 0, None
        self.wlv = lv
        return fired, self.ext, self.arm_i


LEVELS = [('PDH', True, 'pdH'), ('PDL', False, 'pdL'),
          ('AsiaH', True, 'aH'), ('AsiaL', False, 'aL'),
          ('PWH', True, 'pwH'), ('PWL', False, 'pwL')]


def build_signals(bars, placebo=False, rng=None):
    trips = dict((nm, Trip(ih)) for nm, ih, _ in LEVELS)
    dH = dL = pdH = pdL = aH = aL = None
    pwH = pwL = None
    rngs, out, prev_h = [], [], None
    iso_prev = None
    wk_h = wk_l = None
    for i, b in enumerate(bars):
        t, h, l, c = b['t'], b['h'], b['l'], b['c']
        uh = t.hour
        new_day = (uh == 23 and prev_h is not None and prev_h != 23)
        in_asia = uh >= 23 or uh < 7
        iso = t.isocalendar()[:2]
        if iso_prev is not None and iso != iso_prev:
            pwH, pwL = wk_h, wk_l
            wk_h, wk_l = h, l
        else:
            wk_h = h if wk_h is None else max(wk_h, h)
            wk_l = l if wk_l is None else min(wk_l, l)
        iso_prev = iso
        if new_day:
            if dH is not None and dL is not None and (dH - dL) > MIN_DAY_RNG:
                rngs.append(dH - dL)
                if len(rngs) > ADR_LEN:
                    rngs.pop(0)
            pdH, pdL = dH, dL
            dH, dL, aH, aL = h, l, h, l
        else:
            dH = h if dH is None else max(dH, h)
            dL = l if dL is None else min(dL, l)
            if in_asia:
                aH = h if aH is None else max(aH, h)
                aL = l if aL is None else min(aL, l)
        adr = (sum(rngs) / len(rngs)) if rngs else None
        vals = {'pdH': pdH, 'pdL': pdL, 'aH': aH, 'aL': aL,
                'pwH': pwH, 'pwL': pwL}
        # THE PLACEBO: same machinery, a level with no structural meaning -
        # the close of a bar 500 bars back, nudged so it sits near price.
        if placebo and i >= 520:
            base = bars[i - 500]['c']
            vals = {'pdH': base + 6.0, 'pdL': base - 6.0,
                    'aH': base + 12.0, 'aL': base - 12.0,
                    'pwH': base + 20.0, 'pwL': base - 20.0}
        for nm, ih, key in LEVELS:
            lv = vals[key]
            if key.startswith('pd'):
                valid = pdH is not None
            elif key.startswith('a'):
                valid = (not in_asia) and aH is not None
            else:
                valid = pwH is not None
            if placebo:
                valid = valid and i >= 520
            fired, ext, arm_i = trips[nm].step(lv, valid, h, l, c, i)
            if not (fired and ext is not None and adr and adr > 0):
                continue
            buf = max(1.5, BUF_FRAC * adr)
            stop = ext + buf if ih else ext - buf
            risk = abs(c - stop)
            if not (stop > c if ih else stop < c):
                continue
            if not (MIN_STOP <= risk <= MAX_STOP_ADR * adr):
                continue
            out.append({'i': i, 't': t, 'name': nm, 'short': ih,
                        'entry': c, 'stop': stop, 'risk': risk,
                        'lvl': lv, 'arm_i': arm_i, 'adr': adr})
        prev_h = uh
    return out


# ───────────────────────────────── the 15m acceptance veto, as a measurement
def accept_veto(bars, sig):
    """Did a COMPLETED 15m bar close on the FAR side of the level during the
    excursion? That is acceptance - the shape that killed account #1."""
    a = sig['arm_i'] if sig['arm_i'] is not None else sig['i']
    lv, short = sig['lvl'], sig['short']
    # walk the 5m bars of the window, group into completed 15m buckets
    i = a
    while i <= sig['i']:
        t = bars[i]['t']
        if t.minute % 15 == 10:            # this bar closes a 15m bucket
            if i + 1 <= sig['i'] + 1:
                cl = bars[i]['c']
                if (cl > lv) if short else (cl < lv):
                    return True
        i += 1
    return False


def resolve(bars, sig, targetR):
    """Walk forward. Stop checked BEFORE target in every bar."""
    e, st, rk, short = sig['entry'], sig['stop'], sig['risk'], sig['short']
    tgt = e - targetR * rk if short else e + targetR * rk
    mfe = 0.0
    n = len(bars)
    for j in range(sig['i'] + 1, min(sig['i'] + 1 + HORIZON, n)):
        h, l = bars[j]['h'], bars[j]['l']
        fav = (e - l) if short else (h - e)
        mfe = max(mfe, fav / rk)
        hit_stop = (h >= st) if short else (l <= st)
        if hit_stop:
            return -1.0 - COST_PTS / rk, mfe, j - sig['i']
        hit_tgt = (l <= tgt) if short else (h >= tgt)
        if hit_tgt:
            return targetR - COST_PTS / rk, mfe, j - sig['i']
    j = min(sig['i'] + HORIZON, n - 1)
    cl = bars[j]['c']
    r = ((e - cl) if short else (cl - e)) / rk
    return r - COST_PTS / rk, mfe, j - sig['i']


def stats(rs):
    n = len(rs)
    if n == 0:
        return (0, 0.0, 0.0, 0.0, 0.0)
    tot = sum(rs)
    wins = len([x for x in rs if x > 0])
    mean = tot / n
    if n > 1:
        var = sum((x - mean) ** 2 for x in rs) / (n - 1)
        t = mean / ((var / n) ** 0.5) if var > 0 else 0.0
    else:
        t = 0.0
    return (n, tot, mean, 100.0 * wins / n, t)


def table(title, groups, order=None):
    print()
    print(title)
    print('%-26s %6s %9s %9s %7s %7s' %
          ('', 'n', 'total R', 'R/trade', 'win%', 't'))
    print('-' * 70)
    keys = order if order else sorted(groups)
    for k in keys:
        if k not in groups:
            continue
        n, tot, mean, wr, t = stats(groups[k])
        print('%-26s %6d %9.1f %9.3f %6.1f%% %7.2f' % (k, n, tot, mean, wr, t))


# ───────────────────────────────────────────────────────────────── main
raw = json.load(gzip.open(sys.argv[1]))
bars = [{'t': dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S'),
         'h': b['h'], 'l': b['l'], 'c': b['c']} for b in raw]
TARGET = float(sys.argv[2]) if len(sys.argv) > 2 else 3.0

print('%d 5m bars  %s -> %s' % (len(bars), bars[0]['t'], bars[-1]['t']))
print('target %.1fR, stop checked FIRST, %.1f pt costs, %dh horizon'
      % (TARGET, COST_PTS, HORIZON // 12))

sigs = build_signals(bars)
print('\n%d signals the tripwire would have fired' % len(sigs))

for s in sigs:
    s['R'], s['mfe'], s['bars'] = resolve(bars, s, TARGET)
    s['veto'] = accept_veto(bars, s)
    s['era'] = '2026' if s['t'].year == 2026 else '2024-25'
    s['band'] = BAND_LO <= s['risk'] <= BAND_HI

n, tot, mean, wr, t = stats([s['R'] for s in sigs])
print('\n>>> ALL SIGNALS: n=%d  total %+.1f R  %+.4f R/trade  win %.1f%%  t=%.2f'
      % (n, tot, mean, wr, t))

g = {}
for s in sigs:
    g.setdefault(s['name'], []).append(s['R'])
table('BY LEVEL', g, ['PDH', 'PDL', 'AsiaH', 'AsiaL', 'PWH', 'PWL'])

g = {}
for s in sigs:
    g.setdefault('SHORT (swept a high)' if s['short']
                 else 'LONG  (swept a low)', []).append(s['R'])
table('BY DIRECTION', g)

g = {}
for s in sigs:
    g.setdefault(s['era'], []).append(s['R'])
table('BY ERA - a result that dies here is a 2026 artifact', g)

g = {}
for s in sigs:
    g.setdefault('15m ACCEPTED (veto -> skip)' if s['veto']
                 else 'no acceptance (take it)', []).append(s['R'])
table('THE 15m ACCEPTANCE VETO - never measured until now', g)

g = {}
for s in sigs:
    k = 'in band %.1f-%.1f pt' % (BAND_LO, BAND_HI) if s['band'] \
        else 'outside the band'
    g.setdefault(k, []).append(s['R'])
table('THE STOP BAND (what the $100k/4%/2.5lot config can actually trade)', g)

g = {}
for s in sigs:
    g.setdefault('%02d-%02dh UTC' % (s['t'].hour // 3 * 3,
                                     s['t'].hour // 3 * 3 + 2), []).append(s['R'])
table('BY HOUR BLOCK', g)

# the combination the desk actually trades
kept = [s for s in sigs if not s['veto'] and s['band']]
n, tot, mean, wr, t = stats([s['R'] for s in kept])
print()
print('=' * 70)
print('>>> WHAT THE DESK ACTUALLY TRADES  (no 15m acceptance + in band)')
print('    n=%d  total %+.1f R  %+.4f R/trade  win %.1f%%  t=%.2f'
      % (n, tot, mean, wr, t))
for era in ('2024-25', '2026'):
    sub = [s['R'] for s in kept if s['era'] == era]
    n2, tot2, m2, w2, t2 = stats(sub)
    print('      %-8s n=%4d  total %+8.1f R  %+.4f R/tr  win %.1f%%  t=%.2f'
          % (era, n2, tot2, m2, w2, t2))
print('=' * 70)

# ───────────────────────────────────────────────────────── the placebo
rng = random.Random(7)
pl = build_signals(bars, placebo=True, rng=rng)
for s in pl:
    s['R'], s['mfe'], s['bars'] = resolve(bars, s, TARGET)
    s['band'] = BAND_LO <= s['risk'] <= BAND_HI
pk = [s['R'] for s in pl if s['band']]
n, tot, mean, wr, t = stats(pk)
print()
print('PLACEBO - identical machinery, a level with NO structural meaning')
print('    n=%d  total %+.1f R  %+.4f R/trade  win %.1f%%  t=%.2f'
      % (n, tot, mean, wr, t))
print('    (if the real setup does not clearly beat this, the LEVEL is')
print('     doing nothing and the money is in the stop geometry alone)')
