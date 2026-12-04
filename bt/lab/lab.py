#!/usr/bin/env python3
r"""THE LAB - infrastructure so the desk can develop instead of guessing.

WHY THIS EXISTS. Omar, 4 Dec 2026:
  "why the fuck you are limiting your self You are fucking claude code
   fucking create a python or server to develope your self on trading and
   develop your limits ... i gave you the freedom to trade what ever the
   fuck you want swing,day,scalp with whatever timeframe with millions of
   strategies"

He was right, and the specific failure was this: I measured ONE setup
(sweep+reclaim at five levels), found it marginal, and then built a gate
around it. 30% was never a fact about trading gold - it was a fact about
the only idea I had bothered to test.

So this is not another one-off script. A strategy is a small plug-in, and
EVERY strategy automatically gets the same battery, because the project has
been burned by each of these before:

  - STOP CHECKED BEFORE TARGET, every bar. A bar spanning both is a LOSS.
    Every flattering result on this project came from getting this wrong.
  - REAL COSTS. The measured gold spread is ~0.43 and it GREW 4x
    ([[spread-regime-shift]]); g15 charged a flat 0.02 and lied for months.
  - ERA SPLIT. [[edge-is-2026-only]]: 111 trades in 2026 carried +18.52 R
    of +20.53. Anything that does not survive the split is an artifact.
  - A PLACEBO WITH A DIFFERENT MECHANISM. [[placebo-needs-different-mechanism]]
    A null that shares the mechanism bounds TUNING, not EFFECT.
  - THE FORWARD TEST. [[front-test-beats-backtest]] - the backtest and the
    forward sim DISAGREED about what to do and the backtest was wrong,
    because it has no deadline, no ruin boundary and no lot cap.

Signals may be generated on any timeframe. They are always RESOLVED on 5m
bars, so a 4h swing idea is priced with the same honesty as a scalp.

  python3 bt/lab/run.py --list
  python3 bt/lab/run.py --all
  python3 bt/lab/run.py --only clock_long --verbose
"""
import datetime as dt
import gzip
import json
import math
import os
import random

VAULT = os.path.join('data', 'market')

# ───────────────────────────────────────────────────────── account physics
EQUITY0 = 100000.0
TARGET_EQ = 110000.0
FLOOR_EQ = 90000.0
DAILY_LIMIT = 0.05
RISK_PCT = 0.04              # HIS CALL - do not re-propose lowering it
LOT_CAP = 2.50
PT_VALUE = 100.0
COST_PTS = 1.0               # 0.5 in + 0.5 out, matching his real fills
DAYS_LEFT = 5.8              # Fri 4 (part) + Mon 7, Tue 8, Wed 9, Thu 10, Fri 11


# ───────────────────────────────────────────────────────────────── data
def load(symbol='XAUUSD', tf='5m'):
    p = os.path.join(VAULT, 'tf_%s_%s.json.gz' % (symbol, tf))
    raw = json.load(gzip.open(p))
    out = []
    for b in raw:
        out.append({'t': dt.datetime.strptime(b['t'][:19], '%Y-%m-%dT%H:%M:%S'),
                    'o': b['o'], 'h': b['h'], 'l': b['l'], 'c': b['c'],
                    'v': b.get('v', 0)})
    return out


def load_ctx(name):
    """DXY, USDJPY, US500cash, USOILcash, XAGUSD, BTCUSD - daily context."""
    p = os.path.join(VAULT, 'ctx_%s.json.gz' % name)
    if not os.path.exists(p):
        return None
    return json.load(gzip.open(p))


def resample(bars, minutes):
    """Aggregate from 5m. UTC-midnight anchored - see bt/tf.py's docstring
    for why this must NOT be 'fixed' to the 23:00 broker roll.

    ⚠ THE CALLER MUST SET b['_i'] = i ON EVERY 5m BAR FIRST. i5 is derived
    from it, and i5 is how a signal from this timeframe lands back on a 5m
    bar. This used to default to 0 when _i was missing: every aggregated
    bar then claimed to close on 5m bar 0, so any policy or signal keyed on
    i5 simply never fired and reported a clean, believable ZERO. It cost a
    whole exit study on 4 Dec 2026 - the same silent-zero that hid
    clock_long. It now raises instead. A harness that cannot fire must say
    so, not return a number.
    """
    if bars and '_i' not in bars[0]:
        raise ValueError(
            "resample(): bars have no '_i'. Set b['_i'] = i on every 5m bar "
            "before resampling, or i5 is meaningless and anything keyed on "
            "it silently never fires.")
    width = minutes * 60
    out = []
    cur = None
    for b in bars:
        ts = int(b['t'].replace(tzinfo=dt.timezone.utc).timestamp())
        start = ts - (ts % width)
        if cur is None or cur['_s'] != start:
            if cur:
                out.append(cur)
            cur = {'_s': start, 't': dt.datetime.utcfromtimestamp(start),
                   'o': b['o'], 'h': b['h'], 'l': b['l'], 'c': b['c'],
                   'v': b['v'], 'i5': b.get('_i', 0)}
        else:
            cur['h'] = max(cur['h'], b['h'])
            cur['l'] = min(cur['l'], b['l'])
            cur['c'] = b['c']
            cur['v'] += b['v']
        # i5 must end as the LAST 5m index in the bucket: that is the bar on
        # which the aggregate CLOSES, so an entry on its close is honest.
        cur['i5'] = b.get('_i', cur['i5'])
    if cur:
        out.append(cur)
    return out


def index_5m(bars5):
    """time -> index, so a signal from any timeframe lands on a 5m bar."""
    return dict((b['t'], i) for i, b in enumerate(bars5))


# ──────────────────────────────────────────────────────────── indicators
def atr(bars, n=14):
    out, trs = [], []
    for i, b in enumerate(bars):
        tr = (b['h'] - b['l']) if i == 0 else max(
            b['h'] - b['l'], abs(b['h'] - bars[i - 1]['c']),
            abs(b['l'] - bars[i - 1]['c']))
        trs.append(tr)
        out.append(sum(trs[-n:]) / min(len(trs), n))
    return out


def ema(vals, n):
    k = 2.0 / (n + 1)
    out, e = [], None
    for v in vals:
        e = v if e is None else v * k + e * (1 - k)
        out.append(e)
    return out


def rsi(bars, n=14):
    """Wilder's RSI, with Wilder smoothing (not a simple average).

    Using a simple mean here is the single commonest RSI bug: it makes the
    indicator noisier and shifts every threshold, so 70/30 levels taken from
    the literature stop meaning what the literature meant.
    """
    out = [None] * len(bars)
    if len(bars) < n + 1:
        return out
    gains = losses = 0.0
    for i in range(1, n + 1):
        ch = bars[i]['c'] - bars[i - 1]['c']
        gains += max(ch, 0.0)
        losses += max(-ch, 0.0)
    ag, al = gains / n, losses / n
    out[n] = 100.0 if al == 0 else 100.0 - 100.0 / (1 + ag / al)
    for i in range(n + 1, len(bars)):
        ch = bars[i]['c'] - bars[i - 1]['c']
        ag = (ag * (n - 1) + max(ch, 0.0)) / n
        al = (al * (n - 1) + max(-ch, 0.0)) / n
        out[i] = 100.0 if al == 0 else 100.0 - 100.0 / (1 + ag / al)
    return out


def pivots(vals, left=2, right=2):
    """Indices of local lows and highs in a series, confirmed `right` bars
    later so nothing is detected with information from the future."""
    lo, hi = [], []
    for i in range(left, len(vals) - right):
        if any(v is None for v in vals[i - left:i + right + 1]):
            continue
        w = vals[i - left:i + right + 1]
        if vals[i] == min(w) and w.count(vals[i]) == 1:
            lo.append(i)
        if vals[i] == max(w) and w.count(vals[i]) == 1:
            hi.append(i)
    return lo, hi


def rolling(vals, n, f):
    out = []
    for i in range(len(vals)):
        out.append(f(vals[max(0, i - n + 1):i + 1]))
    return out


# ───────────────────────────────────────────────────────── the resolver
def resolve(bars5, i5, side, entry, stop, target_R, horizon_bars):
    """Walk forward on 5m. STOP CHECKED BEFORE TARGET in every bar.

    Returns (R, mfe_R, bars_held). R includes costs. Unresolved is marked
    to market, never silently dropped.
    """
    risk = abs(entry - stop)
    if risk <= 0:
        return None
    short = side < 0
    tgt = entry - target_R * risk if short else entry + target_R * risk
    mfe = 0.0
    n = len(bars5)
    for j in range(i5 + 1, min(i5 + 1 + horizon_bars, n)):
        h, l = bars5[j]['h'], bars5[j]['l']
        if (h >= stop) if short else (l <= stop):
            return (-1.0 - COST_PTS / risk, mfe, j - i5)
        fav = (entry - l) if short else (h - entry)
        mfe = max(mfe, fav / risk)
        if (l <= tgt) if short else (h >= tgt):
            return (target_R - COST_PTS / risk, mfe, j - i5)
    j = min(i5 + horizon_bars, n - 1)
    cl = bars5[j]['c']
    r = ((entry - cl) if short else (cl - entry)) / risk
    return (r - COST_PTS / risk, mfe, j - i5)


# ────────────────────────────────────────────────────────────── statistics
def stats(rs):
    n = len(rs)
    if n == 0:
        return {'n': 0, 'tot': 0.0, 'mean': 0.0, 'wr': 0.0, 't': 0.0}
    tot = sum(rs)
    mean = tot / n
    wr = 100.0 * len([x for x in rs if x > 0]) / n
    if n > 1:
        var = sum((x - mean) ** 2 for x in rs) / (n - 1)
        t = mean / math.sqrt(var / n) if var > 0 else 0.0
    else:
        t = 0.0
    return {'n': n, 'tot': tot, 'mean': mean, 'wr': wr, 't': t}


# ────────────────────────────────────────────────── the forward simulator
def _pois(r, lam):
    L, k, p = math.exp(-lam), 0, 1.0
    while True:
        p *= r.random()
        if p <= L:
            return k
        k += 1
        if k > 60:
            return k


def forward(pairs, per_day, N=20000, seed=4242, risk_pct=RISK_PCT,
            days=DAYS_LEFT):
    """What happens to THIS account, across N possible futures.

    pairs are (R, stop_pts) bootstrapped TOGETHER so the 2.50-lot cap
    converts R to dollars honestly - a 5R win on an 8pt stop pays $10,000,
    the same R on a 20pt stop pays $20,000.
    """
    if not pairs:
        return {'pass': 0.0, 'blown': 0.0, 'notrade': 100.0,
                'mean': EQUITY0, 'med': EQUITY0}
    r = random.Random(seed)
    whole = int(days)
    frac = days - whole
    c = {'PASS': 0, 'BLOWN': 0, 'SHUT': 0, 'TIMEOUT': 0}
    eqs, nt = [], 0
    for _ in range(N):
        eq, trades, out = EQUITY0, 0, 'TIMEOUT'
        for d in range(whole + 1):
            lam = per_day * (frac if d == whole else 1.0)
            if lam <= 0:
                continue
            k = _pois(r, lam)
            day_start, losses = eq, 0
            for _ in range(k):
                if losses >= 1:
                    break
                Rv, stop = pairs[r.randrange(len(pairs))]
                rd = min(risk_pct * eq, LOT_CAP * stop * PT_VALUE)
                if eq - rd < FLOOR_EQ:
                    out = 'SHUT'
                    break
                if (eq - rd) < day_start * (1 - DAILY_LIMIT):
                    break
                eq += Rv * rd
                trades += 1
                if Rv < 0:
                    losses += 1
                if eq >= TARGET_EQ:
                    out = 'PASS'
                    break
                if eq <= FLOOR_EQ:
                    out = 'BLOWN'
                    break
            if out in ('PASS', 'BLOWN', 'SHUT'):
                break
        c[out] += 1
        eqs.append(eq)
        if trades == 0:
            nt += 1
    eqs.sort()
    return {'pass': 100.0 * c['PASS'] / N, 'blown': 100.0 * c['BLOWN'] / N,
            'notrade': 100.0 * nt / N, 'mean': sum(eqs) / N,
            'med': eqs[len(eqs) // 2]}


# ───────────────────────────────────────────────────────────── the battery
def evaluate(name, signals, bars5, target_R, horizon_bars, days_total,
             placebo_signals=None, verbose=False):
    """Every strategy gets the same treatment. No exceptions, no shortcuts."""
    rows = []
    for s in signals:
        got = resolve(bars5, s['i5'], s['side'], s['entry'], s['stop'],
                      target_R, horizon_bars)
        if got is None:
            continue
        R, mfe, held = got
        rows.append({'R': R, 'mfe': mfe, 'held': held,
                     'stop': abs(s['entry'] - s['stop']),
                     't': bars5[s['i5']]['t'], 'side': s['side'],
                     'tag': s.get('tag', '')})
    res = {'name': name, 'rows': rows, 'target': target_R}
    res['all'] = stats([x['R'] for x in rows])
    res['per_day'] = len(rows) / float(days_total) if days_total else 0.0
    res['eras'] = {}
    for era, f in (('2024-25', lambda x: x['t'].year < 2026),
                   ('2026', lambda x: x['t'].year >= 2026)):
        res['eras'][era] = stats([x['R'] for x in rows if f(x)])
    res['dirs'] = {}
    for dname, f in (('LONG', lambda x: x['side'] > 0),
                     ('SHORT', lambda x: x['side'] < 0)):
        res['dirs'][dname] = stats([x['R'] for x in rows if f(x)])
    res['fwd'] = forward([(x['R'], x['stop']) for x in rows], res['per_day'])
    # THE NULL MUST BE AVERAGED OVER SEEDS. Learned the hard way on 4 Dec:
    # a single placebo draw on this strategy returned +0.443 while the mean
    # of 30 draws was +0.189, sd 0.080. One draw would have hidden two
    # thirds of the edge. placebo_signals may be ONE signal list or a LIST
    # OF LISTS; a list of lists is averaged and its spread reported.
    res['placebo'] = None
    res['placebo_sd'] = 0.0
    if placebo_signals:
        sets = placebo_signals
        if isinstance(sets[0], dict):
            sets = [sets]
        means, allrows = [], []
        for one in sets:
            prows = []
            for s in one:
                got = resolve(bars5, s['i5'], s['side'], s['entry'],
                              s['stop'], target_R, horizon_bars)
                if got:
                    prows.append(got[0])
            if prows:
                means.append(sum(prows) / len(prows))
                allrows.extend(prows)
        if allrows:
            res['placebo'] = stats(allrows)
            res['placebo']['mean'] = sum(means) / len(means)
            res['placebo']['sets'] = len(means)
            if len(means) > 1:
                mu = sum(means) / len(means)
                res['placebo_sd'] = math.sqrt(
                    sum((x - mu) ** 2 for x in means) / (len(means) - 1))
    return res


def header():
    return ('%-22s %5s %7s %8s %7s %6s | %6s %6s %7s %9s | %8s'
            % ('strategy', 'n', '/day', 'R/trade', 't', 'win%',
               'PASS', 'BLOWN', 'no trd', 'mean eq', 'placebo'))


def line(res):
    a, f = res['all'], res['fwd']
    pl = res['placebo']
    return ('%-22s %5d %7.2f %8.4f %7.2f %5.1f%% | %5.1f%% %5.1f%% %6.1f%% '
            '%9s | %8s'
            % (res['name'][:22], a['n'], res['per_day'], a['mean'], a['t'],
               a['wr'], f['pass'], f['blown'], f['notrade'],
               format(int(f['mean']), ','),
               ('%+.3f' % pl['mean']) if pl and pl['n'] else '-'))


def detail(res):
    a = res['all']
    out = []
    out.append('%s   target %.1fR' % (res['name'], res['target']))
    out.append('  all      n=%4d  %+.4f R/tr  t=%5.2f  win %.1f%%  total %+.1f R'
               % (a['n'], a['mean'], a['t'], a['wr'], a['tot']))
    for k in ('2024-25', '2026'):
        e = res['eras'][k]
        out.append('  era %-7s n=%4d  %+.4f R/tr  t=%5.2f  win %.1f%%'
                   % (k, e['n'], e['mean'], e['t'], e['wr']))
    for k in ('LONG', 'SHORT'):
        e = res['dirs'][k]
        out.append('  %-10s n=%4d  %+.4f R/tr  t=%5.2f  win %.1f%%'
                   % (k, e['n'], e['mean'], e['t'], e['wr']))
    if res['placebo'] and res['placebo']['n']:
        p = res['placebo']
        out.append('  PLACEBO   n=%4d  %+.4f R/tr  t=%5.2f   (edge over null '
                   '%+.4f)' % (p['n'], p['mean'], p['t'],
                               a['mean'] - p['mean']))
    f = res['fwd']
    out.append('  FORWARD   pass %.1f%%  blown %.1f%%  no-trade %.1f%%  '
               'mean $%s  median $%s'
               % (f['pass'], f['blown'], f['notrade'],
                  format(int(f['mean']), ','), format(int(f['med']), ',')))
    if res['rows']:
        held = sorted(x['held'] for x in res['rows'])
        stp = sorted(x['stop'] for x in res['rows'])
        out.append('  median hold %d bars (%.1fh)   median stop %.1f pt'
                   % (held[len(held) // 2], held[len(held) // 2] * 5 / 60.0,
                      stp[len(stp) // 2]))
    return '\n'.join(out)
