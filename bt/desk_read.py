r"""THE DESK READ. One command, run live, every time, before deciding.

His correction, 1 Dec: "we are not building a bot we already did... you
are a day trader... Every analyse has to be done when the desk calls you
to trade not now... don't wait for me to tell you to do somthing you have
to do it automaticly when you get called."

So this is the top-down read, in order, from LIVE bars only:
  weekly bias -> daily frame -> the four sessions -> 15m structure
  -> 5m/1m trigger watch.

IT DELIBERATELY DOES NOT OUTPUT A DIRECTION. Direction is step 6 of the
routine in TRADING_JOURNAL.md and it is mine to make at the screen, with
this on the table. A script that printed "SHORT" would be the bot
reflex he just told me to drop.

TWO DATA FACTS BAKED IN, both learned the hard way:
  1. TwelveData rolls the XAU/USD DAILY bar at 20:00 UTC, not 23:00 like
     the broker. So its daily labels are useless here and EVERY day and
     session boundary below is rebuilt from 15m bars on the broker's
     23:00 UTC roll.
  2. Sessions in UTC are December values. Re-check them after a DST
     change or the whole session map silently shifts by an hour.

usage:  python desk_read.py
"""
import datetime as dt
import io
import json
import os
import sys
import time
import urllib.parse
import urllib.request

ENV = r'c:\Users\Omar Nasr\quantum-bot\.env.fresh'
ADR_DAYS = 14
# UTC, December. role notes are in the journal routine.
SESS = [('Asia', 23, 7, 'builds the range London hunts'),
        ('Frankfurt', 7, 8, 'first push, often the fake'),
        ('London', 8, 14, 'sets the bias; cleanest sweeps'),
        ('New York', 14, 22, 'biggest range expansion; news')]


def key():
    for ln in io.open(ENV, encoding='utf-8', errors='replace'):
        if ln.strip().startswith('TWELVEDATA_API_KEY'):
            return ln.split('=', 1)[1].strip().strip('"').strip("'")
    sys.exit('no TWELVEDATA_API_KEY')


def pull(iv, n, k):
    q = urllib.parse.urlencode({'symbol': 'XAU/USD', 'interval': iv,
                                'outputsize': n, 'format': 'JSON',
                                'apikey': k, 'timezone': 'UTC'})
    with urllib.request.urlopen(
            'https://api.twelvedata.com/time_series?' + q, timeout=45) as r:
        d = json.loads(r.read().decode('utf-8'))
    if d.get('status') == 'error':
        sys.exit('%s: %s' % (iv, d.get('message')))
    out = []
    for b in sorted(d.get('values') or [], key=lambda x: x['datetime']):
        out.append(dict(
            t=dt.datetime.strptime(b['datetime'][:19], '%Y-%m-%d %H:%M:%S'),
            o=float(b['open']), h=float(b['high']),
            l=float(b['low']), c=float(b['close'])))
    return out


def tday(t):
    """The BROKER trading day: 23:00 UTC rolls into the next day."""
    return (t + dt.timedelta(hours=1)).date()


def agg(bars, keyfn):
    out = {}
    for b in bars:
        k = keyfn(b['t'])
        d = out.get(k)
        if d is None:
            out[k] = dict(o=b['o'], h=b['h'], l=b['l'], c=b['c'], n=1,
                          first=b['t'], last=b['t'])
        else:
            d['h'] = max(d['h'], b['h'])
            d['l'] = min(d['l'], b['l'])
            d['c'] = b['c']
            d['n'] += 1
            d['last'] = b['t']
    return out


def pivots(bars, k):
    hi, lo = [], []
    for i in range(k, len(bars) - k):
        w = bars[i - k:i + k + 1]
        if bars[i]['h'] == max(x['h'] for x in w):
            hi.append((i, bars[i]['h']))
        if bars[i]['l'] == min(x['l'] for x in w):
            lo.append((i, bars[i]['l']))
    return hi, lo


def untouched(bars, piv, side):
    out = []
    for i, p in piv:
        later = bars[i + 1:]
        if not later:
            continue
        if side == 'H' and max(x['h'] for x in later) < p:
            out.append((i, p))
        if side == 'L' and min(x['l'] for x in later) > p:
            out.append((i, p))
    return out


def dead_weekend(bars):
    """Drop Sat/Sun TRADING days.

    ★★ BUG FOUND 2 DEC 14:50. TwelveData serves weekend bars for XAU/USD and
    nothing here filtered them, so:
      1. ADR(14) averaged in bars like 2026-11-28 (range 0.24) and
         2026-11-29 (10.89). That DRAGS ADR DOWN, which makes every live day
         look more stretched than it is - and "today used 90% of ADR" is a
         gate that VETOES trades. The bug made the desk too timid, not too
         brave, which is the harder direction to notice.
      2. The EQH/EQL stop-cluster scan reported "23 touches at 3654.69" and
         "25 touches at 3654.42". That is not a liquidity pool, it is the
         weekend flatline sitting on the Friday close. A fabricated pool at
         the current price is exactly the kind of thing a desk trades into.
    tday() already rolls 23:00 UTC into the next day, so Sun 22:00 reopen
    bars map to Monday and survive. Only the genuinely dead days go.
    """
    return [b for b in bars if tday(b['t']).weekday() < 5]


def main():
    k = key()
    m15 = dead_weekend(pull('15min', 5000, k))
    time.sleep(9)
    m5 = dead_weekend(pull('5min', 1000, k))
    time.sleep(9)
    m1 = dead_weekend(pull('1min', 600, k))

    spot = m1[-1]['c'] if m1 else m5[-1]['c']
    now = dt.datetime.utcnow()
    last = (m1[-1]['t'] if m1 else m5[-1]['t'])

    W = '=' * 86
    print(W)
    print('THE DESK READ   XAU/USD   spot %.2f   last bar %s UTC   now %s'
          % (spot, last.strftime('%d %H:%M'), now.strftime('%d %H:%M')))
    print(W)
    print('  NO DIRECTION IS PRINTED HERE. That is step 6, and it is mine.')

    # ---------------------------------------------------- step 0, clock
    h = now.hour
    live = [s for s in SESS
            if (s[1] <= h < s[2]) or (s[1] > s[2] and (h >= s[1] or h < s[2]))]
    print()
    print('--- STEP 0: CLOCK AND GATE ---------------------------------------')
    print('    session live      %s'
          % (', '.join('%s (%s)' % (s[0], s[3]) for s in live) or 'none'))
    nxt = min(((s[1] - h) % 24, s[0]) for s in SESS)
    print('    next session      %s in %dh' % (nxt[1], nxt[0]))
    print('    market halt       22:00-23:00 UTC daily; closes Fri 21:00')
    print('    GATE              check LOSERS_TODAY and MAXLOSS_BUDGET in')
    print('                      TRADING_JOURNAL.md BEFORE going further.')
    print('    NEWS              US data lands 13:30 UTC. Never the first spike.')

    # ---------------------------------------------------- step 1, weekly
    wk = agg(m15, lambda t: tday(t).isocalendar()[:2])
    wks = sorted(wk)
    print()
    print('--- STEP 1: WEEKLY (bias only) -----------------------------------')
    for w in wks[-3:]:
        d = wk[w]
        tag = '  <-- THIS WEEK' if w == wks[-1] else ''
        print('    %d-W%02d  O %8.2f  H %8.2f  L %8.2f  C %8.2f  range %6.2f%s'
              % (w[0], w[1], d['o'], d['h'], d['l'], d['c'],
                 d['h'] - d['l'], tag))
    cw = wk[wks[-1]]
    print('    price is %s the weekly open by %.2f'
          % ('ABOVE' if spot > cw['o'] else 'BELOW', abs(spot - cw['o'])))
    print('    room to weekly high %+.2f   to weekly low %+.2f'
          % (cw['h'] - spot, cw['l'] - spot))

    # ----------------------------------------------------- step 2, daily
    dd = agg(m15, tday)
    ds = sorted(dd)
    print()
    print('--- STEP 2: DAILY (the frame) ------------------------------------')
    print('    day            open     high      low    close   range  close@')
    for d in ds[-8:]:
        x = dd[d]
        r = x['h'] - x['l']
        at = (x['c'] - x['l']) / r * 100 if r else 50
        tag = '  <-- TODAY' if d == ds[-1] else ''
        print('    %s  %8.2f %8.2f %8.2f %8.2f %7.2f   %3.0f%%%s'
              % (d, x['o'], x['h'], x['l'], x['c'], r, at, tag))
    adr = sum(dd[d]['h'] - dd[d]['l'] for d in ds[-1 - ADR_DAYS:-1]) / ADR_DAYS
    td, pd_ = dd[ds[-1]], dd[ds[-2]]
    used = td['h'] - td['l']
    print()
    print('    ADR(%d)            %7.2f' % (ADR_DAYS, adr))
    print('    today range        %7.2f = %3.0f%% OF ADR  %s'
          % (used, 100 * used / adr,
             '<-- STRETCHED, a fresh 3R entry has little room left'
             if used > 0.85 * adr else ''))
    print('    prior day   H %8.2f  L %8.2f  C %8.2f'
          % (pd_['h'], pd_['l'], pd_['c']))
    print('    PDH %s      PDL %s'
          % ('TAKEN' if td['h'] > pd_['h'] else
             'intact, %+.2f away' % (pd_['h'] - spot),
             'TAKEN' if td['l'] < pd_['l'] else
             'intact, %+.2f away' % (pd_['l'] - spot)))

    # -------------------------------------------------- step 3, sessions
    print()
    print('--- STEP 3: THE FOUR SESSIONS, TODAY -----------------------------')
    today = ds[-1]
    rng = {}
    for nm, a, b, role in SESS:
        if a > b:
            bs = [x for x in m15 if tday(x['t']) == today
                  and (x['t'].hour >= a or x['t'].hour < b)]
        else:
            bs = [x for x in m15 if tday(x['t']) == today
                  and a <= x['t'].hour < b]
        if not bs:
            print('    %-10s  not yet' % nm)
            continue
        hh, ll = max(x['h'] for x in bs), min(x['l'] for x in bs)
        rng[nm] = (hh, ll)
        print('    %-10s  H %8.2f  L %8.2f  range %6.2f   %s'
              % (nm, hh, ll, hh - ll,
                 'made the DAY HIGH' if hh >= td['h'] - 1e-9 else
                 ('made the DAY LOW' if ll <= td['l'] + 1e-9 else '')))
    if 'Asia' in rng:
        ah, al = rng['Asia']
        aft = [x for x in m15 if tday(x['t']) == today and 7 <= x['t'].hour]
        print()
        print('    ASIAN RANGE  %.2f / %.2f  (%.2f wide) - this is the'
              % (ah, al, ah - al))
        print('    liquidity London and NY hunt.')
        if aft:
            sh = max(x['h'] for x in aft) > ah
            sl = min(x['l'] for x in aft) < al
            print('      high swept: %-3s   low swept: %-3s   %s'
                  % ('YES' if sh else 'no', 'YES' if sl else 'no',
                     'BOTH SIDES TAKEN - range is spent'
                     if sh and sl else
                     ('neither side taken yet - the grab has NOT happened'
                      if not sh and not sl else 'ONE side taken')))
            if sh != sl:
                side = 'high' if sh else 'low'
                back = (spot < ah) if sh else (spot > al)
                print('      swept the %s and price is %s back inside'
                      % (side, 'BACK' if back else 'NOT'))
                print('      -> a reclaim is %s'
                      % ('IN PLACE' if back else 'NOT in place: no trade yet'))

    # ------------------------------------------------------- step 4, 15m
    print()
    print('--- STEP 4: 15m STRUCTURE, untouched pools -----------------------')
    recent = m15[-400:]
    hi, lo = pivots(recent, 3)
    pool = [(p, 'HIGH', recent[i]['t']) for i, p in untouched(recent, hi, 'H')]
    pool += [(p, 'LOW ', recent[i]['t']) for i, p in untouched(recent, lo, 'L')]
    pool.sort(key=lambda x: -x[0])
    print('       price     side   printed       distance')
    for p, side, t in pool:
        if abs(p - spot) > 60:
            continue
        print('    %8.2f   %s   %s   %+8.2f  %s'
              % (p, side, t.strftime('%d %H:%M'), p - spot,
                 'ABOVE' if p > spot else 'below'))
    used2 = set()
    eq = []
    src = [x for x in hi if abs(x[1] - spot) < 60]
    for a in range(len(src)):
        if a in used2:
            continue
        g = [src[a]]
        for b in range(a + 1, len(src)):
            if b not in used2 and abs(src[b][1] - src[a][1]) <= 2.0:
                g.append(src[b])
                used2.add(b)
        if len(g) >= 2:
            eq.append(('EQH', sum(x[1] for x in g) / len(g), len(g)))
    used2 = set()
    src = [x for x in lo if abs(x[1] - spot) < 60]
    for a in range(len(src)):
        if a in used2:
            continue
        g = [src[a]]
        for b in range(a + 1, len(src)):
            if b not in used2 and abs(src[b][1] - src[a][1]) <= 2.0:
                g.append(src[b])
                used2.add(b)
        if len(g) >= 2:
            eq.append(('EQL', sum(x[1] for x in g) / len(g), len(g)))
    if eq:
        print()
        print('    STOP CLUSTERS (equal highs/lows = where the grab is aimed)')
        for lab, lv, n in sorted(eq, key=lambda z: -z[1]):
            print('      %s  %d touches at %8.2f  (%+7.2f)' % (lab, n, lv,
                                                               lv - spot))

    # ---------------------------------------------------- step 5, 5m/1m
    print()
    print('--- STEP 5: 5m / 1m TRIGGER WATCH (look only if 1-4 agree) -------')
    print('    last 12 x 5m:')
    for b in m5[-12:]:
        body = b['c'] - b['o']
        r = b['h'] - b['l']
        uw = b['h'] - max(b['o'], b['c'])
        dw = min(b['o'], b['c']) - b['l']
        sh = ''
        if r > 0:
            if dw > abs(body) * 1.5 and dw > uw * 1.5:
                sh = 'lower wick - buyers'
            elif uw > abs(body) * 1.5 and uw > dw * 1.5:
                sh = 'upper wick - sellers'
            elif abs(body) / r > 0.7:
                sh = 'body ' + ('UP' if body > 0 else 'DOWN')
        print('      %s  O %8.2f H %8.2f L %8.2f C %8.2f  %+6.2f  %s'
              % (b['t'].strftime('%H:%M'), b['o'], b['h'], b['l'], b['c'],
                 body, sh))
    if m1:
        w = m1[-30:]
        print('    last 30m on 1m:  H %.2f  L %.2f  now %.2f'
              % (max(x['h'] for x in w), min(x['l'] for x in w), spot))

    # ----------------------------------------------------------- step 6
    print()
    print(W)
    print('STEP 6 IS MINE. Sweep COMPLETED and RECLAIMED, or there is no')
    print('trade. Stop goes BEYOND THE SWEEP WICK, never a round number.')
    print('Lots = 3954 / (stop_pts x 100).  Target: HOLD 3R. Never bank 1R.')
    print('No resting limits at a pool - that is an order to be filled by')
    print('the fake-out. Tell him on entry AND on exit.')
    print(W)


if __name__ == '__main__':
    main()
