r"""Did a PASSING trade actually exist today, and would it have resolved?

Measured at the moment of the reclaim, not now - which is the whole point
of freshness (b). No hindsight on the exit: stop and 3R target are fixed at
entry and the tape is walked forward bar by bar, stop checked first within
each bar so a bar that touches both counts as a LOSS.
"""
import datetime as dt
import io
import json
import time
import urllib.parse
import urllib.request

ENV = r'c:\Users\Omar Nasr\quantum-bot\.env.fresh'
RISK_USD, LOT_MAX = 3954.0, 2.50
ADR = 112.24


def key():
    for ln in io.open(ENV, encoding='utf-8', errors='replace'):
        if ln.strip().startswith('TWELVEDATA_API_KEY'):
            return ln.split('=', 1)[1].strip().strip('"').strip("'")
    raise SystemExit('no key')


def pull(iv, n, k):
    q = urllib.parse.urlencode({'symbol': 'XAU/USD', 'interval': iv,
                                'outputsize': n, 'format': 'JSON',
                                'apikey': k, 'timezone': 'UTC'})
    with urllib.request.urlopen(
            'https://api.twelvedata.com/time_series?' + q, timeout=45) as r:
        d = json.loads(r.read().decode('utf-8'))
    if d.get('status') == 'error':
        raise SystemExit('%s: %s' % (iv, d.get('message')))
    return [dict(t=dt.datetime.strptime(b['datetime'][:19],
                                        '%Y-%m-%d %H:%M:%S'),
                 o=float(b['open']), h=float(b['high']),
                 l=float(b['low']), c=float(b['close']))
            for b in sorted(d['values'], key=lambda x: x['datetime'])]


k = key()
m5 = pull('5min', 400, k)
time.sleep(9)
m1 = pull('1min', 600, k)

PDH = 3677.28
BUF = max(1.5, 0.025 * ADR)

# the reclaim: first 5m bar today that wicks above PDH and closes below it
cand = [b for b in m5 if b['t'].date() == dt.date(2026, 12, 2)
        and b['h'] > PDH and b['c'] < PDH]
print('5m sweep+reclaim bars of PDH %.2f today:' % PDH)
for b in cand:
    print('  %s  H %.2f  C %.2f' % (b['t'].strftime('%H:%M'), b['h'], b['c']))

b0 = cand[0]
i0 = m5.index(b0)
ext = max(x['h'] for x in m5[max(0, i0 - 3):i0 + 1])
entry = b0['c']                      # at market on the close of the reclaim
stop = ext + BUF
risk = stop - entry
tgt = entry - 3 * risk
raw_lot = RISK_USD / (risk * 100.0)
lot = min(raw_lot, LOT_MAX)

print()
print('ENTRY at the reclaim close %s  %.2f' % (b0['t'].strftime('%H:%M'),
                                               entry))
print('  sweep extreme %.2f  buffer %.2f  stop %.2f' % (ext, BUF, stop))
print('  risk %.2f pts = %.1f%% of ADR(%.2f)  -> (b) %s'
      % (risk, 100 * risk / ADR, ADR, 'PASS' if risk <= .25 * ADR else 'FAIL'))
print('  lot uncapped %.2f -> capped %.2f   risk $%.0f'
      % (raw_lot, lot, lot * risk * 100))
print('  3R target %.2f' % tgt)

# walk forward on 1m. stop checked FIRST inside each bar.
import datetime as _dt
t_entry = b0['t'] + _dt.timedelta(minutes=5)   # the bar's CLOSE, not its open
print('  entry is live from %s (the reclaim bar CLOSES then)'
      % t_entry.strftime('%H:%M'))
out = None
for b in m1:
    if b['t'] < t_entry:
        continue
    if b['h'] >= stop:
        out = ('STOPPED', b['t'], stop, -lot * risk * 100)
        break
    if b['l'] <= tgt:
        out = ('TARGET 3R', b['t'], tgt, 3 * lot * risk * 100)
        break
print()
if out:
    print('RESOLVED: %s at %s, price %.2f, P/L $%+.0f'
          % (out[0], out[1].strftime('%H:%M'), out[2], out[3]))
else:
    mk = m1[-1]['c']
    print('STILL OPEN at %s, mark %.2f, floating $%+.0f'
          % (m1[-1]['t'].strftime('%H:%M'), mk, (entry - mk) * lot * 100))
print()
print('max adverse excursion after entry: %.2f (stop was %.2f)'
      % (max(x['h'] for x in m1 if x['t'] >= t_entry), stop))
