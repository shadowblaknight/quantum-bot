#!/usr/bin/env python3
r"""THE TRAINER - blind forward replay. This trains a TRADER, not a rule.

WHY THIS EXISTS. Omar, 4 Dec 2026, after I had answered him with a backtest
three times in a row:

  "am not looking for strategies am looking for a trader go train in your
   lab not experimant and with training you will find it there is no trading
   long only or short only in trading even if the data prouves it real life
   is a diffrent game you need to simulate the future not the past. Fuck me
   am repeating my self"

He was right and I kept missing it. Every tool I built today scored a RULE
over history. A rule is what the bot already is. What he asked for is
practice: see a chart you have never seen, decide, find out, and get better.

So this is a replay trainer with three properties that make it training
rather than another experiment:

 1. **BLIND.** A session is a hidden random index into the vault. The tool
    NEVER prints the date, and prices are OFFSET so the absolute level
    cannot give away the era either. Gold at 2,500 would have told me "Aug
    2024, start of the melt-up, lean long" - which is hindsight wearing a
    chart's clothes. All distances, ranges and ATRs are exact; only the
    offset is fake.

 2. **FORWARD ONLY.** `view` prints history up to the decision bar and
    nothing after it. The future is held in a file I do not read. `step`
    reveals ONE HOUR at a time, so an open position is managed the way a
    real one is - with the next hour unknown.

 3. **COMMITTED IN WRITING FIRST.** `decide` records the side, entry, stop
    and the four lines, with a timestamp, BEFORE anything is revealed. The
    log is the evidence. If the reasoning is written after the outcome it is
    not training, it is a story.

There is no long-only here, no session filter and no required setup. Every
session may be traded long, short, or passed - and PASSING IS A DECISION
that gets logged and scored like any other.

  python3 bt/lab/trainer.py new --n 20
  python3 bt/lab/trainer.py view s001
  python3 bt/lab/trainer.py decide s001 --side long --entry 2000.4 \
        --stop 1994.0 --why "..." --wrong "..." --pays "..." --worth "..."
  python3 bt/lab/trainer.py pass s001 --why "..."
  python3 bt/lab/trainer.py step s001            # reveal the next hour
  python3 bt/lab/trainer.py manage s001 --stop 2001.0 --why "..."
  python3 bt/lab/trainer.py exit s001 --why "..."
  python3 bt/lab/trainer.py score
"""
import argparse
import datetime as dt
import json
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import lab as L

HOME = os.path.join('bt', 'lab', 'training')
BOOK = os.path.join(HOME, 'sessions.json')
TRUTH = os.path.join(HOME, '_truth.json')      # NEVER read this by hand

LOOKBACK_5M = 4320       # 15 days of 5m, so ADR(14) and the 4h/1d frame
                         # are real. 40h was my first value and it was too
                         # little: ADR could not be computed at all and the
                         # 'prior day' came from a partial window.
STEP_BARS = 3            # 15 MINUTES per reveal, not an hour.
                         # FOUND 4 Dec, rep 6: `step` revealed a full hour
                         # at a time, so when s014's written invalidation
                         # triggered on the 15:45 bar the stop had already
                         # hit at 16:05 before I could act. A harness that
                         # only lets judgement speak once an hour cannot
                         # train the one skill that killed account #1 -
                         # being THERE when a position turns. 3 bars is one
                         # closed 15m candle, which is the resolution the
                         # real decisions are actually made at.
MAX_STEPS = 96           # four days
RISK_PCT, LOT_CAP, PT = 0.04, 2.50, 100.0
COST_PTS = 1.0


# ─────────────────────────────────────────────────────────────── storage
def _load(p, d):
    if os.path.exists(p):
        return json.load(open(p))
    return d


def _save(p, obj):
    if not os.path.isdir(HOME):
        os.makedirs(HOME)
    json.dump(obj, open(p, 'w'), indent=1, default=str)


# ────────────────────────────────────────────────────────────── building
def cmd_new(args):
    bars = L.load('XAUUSD', '5m')
    book, truth = _load(BOOK, {}), _load(TRUTH, {})
    rng = random.Random(args.seed)
    lo, hi = LOOKBACK_5M + 50, len(bars) - MAX_STEPS - 5
    made = []
    n0 = len(book)
    for k in range(args.n):
        i = rng.randrange(lo, hi)
        sid = 's%03d' % (n0 + k + 1)
        # disguise the price level: shift so the decision close sits near
        # 2000, keeping every distance exact.
        off = round(2000.0 - bars[i]['c'], 2)
        book[sid] = {'id': sid, 'state': 'open', 'offset': off,
                     'created': dt.datetime.utcnow().isoformat() + 'Z',
                     'steps': 0, 'decision': None, 'events': []}
        truth[sid] = {'i': i, 'offset': off}
        made.append(sid)
    _save(BOOK, book)
    _save(TRUTH, truth)
    print('created %d blind sessions: %s' % (len(made), ' '.join(made)))
    print('the date and the price level are hidden by design. view one with:')
    print('  python3 bt/lab/trainer.py view %s' % made[0])
    return 0


# ─────────────────────────────────────────────────────── the chart, blind
def _ctx_for(i, bars, off):
    """History up to and including bar i. Nothing after it is touched."""
    hist = bars[max(0, i - LOOKBACK_5M):i + 1]
    for j, b in enumerate(hist):
        b['_i'] = j
    tf = {'5m': hist, '15m': L.resample(hist, 15), '1h': L.resample(hist, 60),
          '4h': L.resample(hist, 240), '1d': L.resample(hist, 1440)}
    return hist, tf


def _fmt(v, off):
    return '%.2f' % (v + off)


def _bars_in(h5, day_start):
    """How many 5m bars belong to this daily bucket - the sliver test."""
    return len([b for b in h5 if b['t'].date() == day_start.date()])


def _print_tf(name, bb, off, n):
    print()
    print('  %s  (last %d)' % (name, min(n, len(bb))))
    print('  %-11s %9s %9s %9s %9s %7s'
          % ('bar', 'open', 'high', 'low', 'close', 'range'))
    for b in bb[-n:]:
        # NEVER print a calendar date: the 4h/1d rows originally showed
        # '11-13' and that alone leaks the month, which is half of knowing
        # where in history you are. Relative day offsets instead.
        if name in ('5m', '15m', '1h'):
            lbl = b['t'].strftime('%H:%M')
        else:
            dd = (bb[-1]['t'].date() - b['t'].date()).days
            lbl = ('D-%d' % dd) if dd else 'today'
            if name == '4h':
                lbl = '%s %02dh' % (lbl, b['t'].hour)
        print('  %-11s %9s %9s %9s %9s %7.2f'
              % (lbl, _fmt(b['o'], off), _fmt(b['h'], off),
                 _fmt(b['l'], off), _fmt(b['c'], off), b['h'] - b['l']))


def cmd_view(args):
    bars = L.load('XAUUSD', '5m')
    book, truth = _load(BOOK, {}), _load(TRUTH, {})
    s, t = book[args.id], truth[args.id]
    i, off = t['i'], t['offset']
    hist, tf = _ctx_for(i, bars, off)
    now = hist[-1]

    print('=' * 72)
    print('SESSION %s   -  BLIND. Date hidden, price level offset.' % args.id)
    print('=' * 72)
    print('  time of day %s UTC   day-of-week index %d'
          % (now['t'].strftime('%H:%M'), now['t'].weekday()))
    print('  last close  %s' % _fmt(now['c'], off))
    a5 = L.atr(tf['5m'], 14)
    a15 = L.atr(tf['15m'], 14)
    a1h = L.atr(tf['1h'], 14)
    print('  ATR(14)     5m %.2f   15m %.2f   1h %.2f'
          % (a5[-1], a15[-1], a1h[-1]))
    # A Sunday open is a 1-2 hour SLIVER, not a day. On a Monday the naive
    # 'previous bucket' showed a 10.62pt Sunday range as the prior day while
    # Friday had actually ranged 36pt - a read no trader would make. Drop
    # any bucket with fewer than 60 five-minute bars (5 hours).
    d = [x for x in tf['1d'] if x.get('v') is not None]
    full = [x for x in tf['1d'][:-1] if (x['h'] - x['l']) > 0
            and _bars_in(tf['5m'], x['t']) >= 60]
    d = (full[-1:] or tf['1d'][:-1][-1:]) + tf['1d'][-1:]
    if len(d) >= 2:
        print('  prior day   H %s  L %s   range %.2f'
              % (_fmt(d[-2]['h'], off), _fmt(d[-2]['l'], off),
                 d[-2]['h'] - d[-2]['l']))
        print('  today so far H %s  L %s  range %.2f'
              % (_fmt(d[-1]['h'], off), _fmt(d[-1]['l'], off),
                 d[-1]['h'] - d[-1]['l']))
    adrsrc = [x for x in tf['1d'][:-1]
              if _bars_in(tf['5m'], x['t']) >= 60]
    if len(adrsrc) >= 5:
        rs = [x['h'] - x['l'] for x in adrsrc[-14:]]
        print('  ADR(14)     %.2f  -> today has used %.0f%% of it'
              % (sum(rs) / len(rs),
                 100.0 * (d[-1]['h'] - d[-1]['l']) / (sum(rs) / len(rs))))
    for nm, k in (('4h', 10), ('1h', 14), ('15m', 16), ('5m', 18)):
        _print_tf(nm, tf[nm], off, k)
    print()
    print('  >>> no bar after this point exists for you. decide, in writing:')
    print('      trainer.py decide %s --side long|short --entry X --stop Y \\'
          % args.id)
    print('        --why ".." --wrong ".." --pays ".." --worth ".."')
    print('      or:  trainer.py pass %s --why ".."' % args.id)
    return 0


# ───────────────────────────────────────────────────────────── decisions
def _last_close(s, sid):
    """The decision bar's close, RAW. Used only to validate that a pending
    order sits on the correct side of the market."""
    bars = L.load('XAUUSD', '5m')
    truth = _load(TRUTH, {})
    return bars[truth[sid]['i']]['c']


def _lots(stop_pts, equity=100000.0):
    return min(RISK_PCT * equity / (stop_pts * PT), LOT_CAP)


def cmd_decide(args):
    book = _load(BOOK, {})
    s = book[args.id]
    # BUG FOUND on the FIRST rep: prices shown to me are OFFSET for
    # blindness, so what I type is a display price while the bars are raw.
    # Storing the display price put the stop 196 points through the floor
    # and 'stopped' the trade on bar one. Convert here, once, and keep every
    # stored level in RAW coordinates.
    args.entry = round(args.entry - s['offset'], 4)
    args.stop = round(args.stop - s['offset'], 4)
    if s['decision']:
        print('already decided'); return 1
    stop_pts = abs(args.entry - args.stop)
    if stop_pts <= 0:
        print('stop must differ from entry'); return 1
    side = 1 if args.side == 'long' else -1
    if (args.stop >= args.entry) if side > 0 else (args.stop <= args.entry):
        print('stop is on the wrong side of the market'); return 1
    lots = _lots(stop_pts)
    trig = getattr(args, 'trigger', 'market') or 'market'
    # A limit must sit on the side price would have to COME BACK to, and a
    # stop-entry on the side it must break THROUGH. Getting this backwards
    # silently fills at a price the market never offered.
    if trig == 'limit' and ((args.entry > _last_close(s, args.id))
                            if side > 0 else
                            (args.entry < _last_close(s, args.id))):
        print('a %s limit must be BELOW the last close for a long / ABOVE '
              'for a short' % args.side); return 1
    if trig == 'stop' and ((args.entry < _last_close(s, args.id))
                           if side > 0 else
                           (args.entry > _last_close(s, args.id))):
        print('a %s stop-entry must be ABOVE the last close for a long / '
              'BELOW for a short' % args.side); return 1
    s['decision'] = {
        'side': side, 'entry': args.entry, 'stop': args.stop,
        'stop_pts': stop_pts, 'lots': round(lots, 2),
        'risk_usd': round(lots * stop_pts * PT, 2),
        'trigger': trig,
        # stored in 5m BARS; the flag is in MINUTES so the unit is
        # stated at the call site and cannot be guessed wrong again.
        'expire': max(1, (getattr(args, 'expire_min', 120) or 120) // 5),
        'why': args.why, 'wrong': args.wrong, 'pays': args.pays,
        'worth': args.worth,
        'at': dt.datetime.utcnow().isoformat() + 'Z'}
    s['live_stop'] = args.stop
    s['filled'] = (trig == 'market')
    if not s['filled']:
        s['state'] = 'pending'
    _save(BOOK, book)
    dd = s['decision']
    print('%s  %s %.2f lots @ %.2f  stop %.2f (%.2f pt)  risk $%s'
          % (args.id, args.side.upper(), dd['lots'],
             args.entry + s['offset'], args.stop + s['offset'],
             stop_pts, format(int(dd['risk_usd']), ',')))
    print('  3R would pay $%s   5R $%s'
          % (format(int(3 * dd['risk_usd']), ','),
             format(int(5 * dd['risk_usd']), ',')))
    if not s['filled']:
        # STATE THE ORDER'S LIFE BACK. A resting order that quietly dies is
        # indistinguishable from a setup that never came - 4 Dec 2026 I gave
        # one 15 minutes by accident and could not tell which had happened.
        print('  %s-entry RESTING for %d min (%d bars) then it dies'
              % (trig.upper(), dd['expire'] * 5, dd['expire']))
    print('  committed. now: trainer.py step %s' % args.id)
    return 0


def cmd_pass(args):
    book = _load(BOOK, {})
    s = book[args.id]
    s['decision'] = {'side': 0, 'why': args.why,
                     'at': dt.datetime.utcnow().isoformat() + 'Z'}
    s['state'] = 'passed'
    _save(BOOK, book)
    print('%s PASSED - logged and scored like any other decision' % args.id)
    return 0


# ─────────────────────────────────────────────── forward reveal, one hour
def cmd_step(args):
    bars = L.load('XAUUSD', '5m')
    book, truth = _load(BOOK, {}), _load(TRUTH, {})
    s, t = book[args.id], truth[args.id]
    if not s['decision'] or s['decision']['side'] == 0:
        print('no live position'); return 1
    if s['state'] not in ('open', 'pending'):
        print('session already %s' % s['state']); return 1
    i, off = t['i'], t['offset']
    d = s['decision']
    side, entry = d['side'], d['entry']
    a, b = i + 1 + s['steps'] * STEP_BARS, i + 1 + (s['steps'] + 1) * STEP_BARS
    chunk = bars[a:min(b, len(bars))]
    if not chunk:
        print('out of data'); return 1
    # PENDING ENTRY: the order only becomes a position when the market
    # reaches my price. Until then there is no risk and no R.
    if not s.get('filled', True):
        for n, bb in enumerate(chunk):
            got = ((bb['l'] <= entry) if side > 0 else (bb['h'] >= entry)) \
                if d.get('trigger') == 'limit' else \
                ((bb['h'] >= entry) if side > 0 else (bb['l'] <= entry))
            if got:
                s['filled'] = True
                s['state'] = 'open'
                s['fill_bar'] = s['steps'] * STEP_BARS + n
                s['events'].append({'fill': entry + off,
                                    't': bb['t'].strftime('%H:%M')})
                print('  *** %s FILLED at %.2f (%s)'
                      % (d.get('trigger', 'market').upper(), entry + off,
                         bb['t'].strftime('%H:%M')))
                break
        if not s.get('filled'):
            s['steps'] += 1
            waited = s['steps'] * STEP_BARS
            print('SESSION %s  step %d - order STILL UNFILLED after %d min'
                  % (args.id, s['steps'], waited * 5))
            print('  %-6s %9s %9s %9s %9s'
                  % ('bar', 'open', 'high', 'low', 'close'))
            for bb in chunk:
                print('  %-6s %9s %9s %9s %9s'
                      % (bb['t'].strftime('%H:%M'), _fmt(bb['o'], off),
                         _fmt(bb['h'], off), _fmt(bb['l'], off),
                         _fmt(bb['c'], off)))
            if waited >= d.get('expire', 24):
                s['state'] = 'expired'
                s['result_R'] = 0.0
                s['result_usd'] = 0.0
                print('  *** EXPIRED unfilled after %d min. Scored as a real'
                      % (waited * 5))
                print('      outcome: the price I wanted never came.')
            _save(BOOK, book)
            return 0
    stop = s['live_stop']
    print('SESSION %s  step %d = minutes %d-%d after entry  (stop %.2f)'
          % (args.id, s['steps'] + 1, s['steps'] * STEP_BARS * 5,
             (s['steps'] + 1) * STEP_BARS * 5, stop + off))
    print('  %-6s %9s %9s %9s %9s %8s'
          % ('bar', 'open', 'high', 'low', 'close', 'openR'))
    hit = None
    risk = d['stop_pts']
    for bb in chunk:
        r = ((entry - bb['c']) if side < 0 else (bb['c'] - entry)) / risk
        print('  %-6s %9s %9s %9s %9s %+8.2f'
              % (bb['t'].strftime('%H:%M'), _fmt(bb['o'], off),
                 _fmt(bb['h'], off), _fmt(bb['l'], off), _fmt(bb['c'], off),
                 r))
        if (bb['h'] >= stop) if side < 0 else (bb['l'] <= stop):
            hit = bb
            break
    s['steps'] += 1
    if hit is not None:
        rr = ((entry - stop) if side < 0 else (stop - entry)) / risk
        s['state'] = 'stopped'
        s['result_R'] = round(rr - COST_PTS / risk, 3)
        s['result_usd'] = round(s['result_R'] * d['risk_usd'], 2)
        print('  *** STOPPED at %.2f  ->  %+.2f R  =  $%s'
              % (stop + off, s['result_R'],
                 format(int(s['result_usd']), ',')))
    elif s['steps'] >= MAX_STEPS / (STEP_BARS / 12.0) / 12 * 96:
        pass
    last = chunk[-1]
    if s['state'] == 'open':
        mfe = max((((entry - x['l']) if side < 0 else (x['h'] - entry))
                   / risk) for x in chunk)
        print('  step high-water %+.2f R   last %+.2f R'
              % (mfe, (((entry - last['c']) if side < 0
                        else (last['c'] - entry)) / risk)))
        print('  still open. manage it or step again:')
        print('    trainer.py manage %s --stop X --why ".."' % args.id)
        print('    trainer.py exit %s --why ".."' % args.id)
        print('    trainer.py step %s' % args.id)
    _save(BOOK, book)
    return 0


def cmd_manage(args):
    book = _load(BOOK, {})
    s = book[args.id]
    d = s['decision']
    args.stop = round(args.stop - s['offset'], 4)   # display -> raw
    old = s['live_stop']
    # a stop may only move toward the market - never away. That is not a
    # rule about trading, it is the definition of a stop.
    if d['side'] > 0 and args.stop < old:
        print('refused: that widens a long stop'); return 1
    if d['side'] < 0 and args.stop > old:
        print('refused: that widens a short stop'); return 1
    s['live_stop'] = args.stop
    s['events'].append({'t': dt.datetime.utcnow().isoformat() + 'Z',
                        'move_stop': args.stop, 'why': args.why})
    _save(BOOK, book)
    print('%s stop %.2f -> %.2f'
          % (args.id, old + s['offset'], args.stop + s['offset']))
    return 0


def cmd_exit(args):
    bars = L.load('XAUUSD', '5m')
    book, truth = _load(BOOK, {}), _load(TRUTH, {})
    s, t = book[args.id], truth[args.id]
    d = s['decision']
    # ⚠ AN UNFILLED ORDER IS NOT A POSITION. This used to book a P&L from
    # the entry price against the current price on a trade that never
    # existed - 4 Dec 2026 it charged me -0.56 R / -$1,292 for pulling a
    # resting stop-entry that had never triggered. Pulling a live order is
    # a legitimate decision (its written premise died), and its honest
    # outcome is the same as an expiry: ZERO. Scored, logged, no P&L.
    if not s.get('filled'):
        s['state'] = 'cancelled'
        s['result_R'] = 0.0
        s['result_usd'] = 0.0
        s['events'].append({'t': dt.datetime.utcnow().isoformat() + 'Z',
                            'cancel': True, 'why': args.why})
        _save(BOOK, book)
        print('%s ORDER PULLED while unfilled -> 0.00 R. Never a position, '
              'so no P&L. Logged as a decision.' % args.id)
        return 0
    i = t['i'] + s['steps'] * STEP_BARS
    px = bars[min(i, len(bars) - 1)]['c']
    risk = d['stop_pts']
    r = ((d['entry'] - px) if d['side'] < 0 else (px - d['entry'])) / risk
    s['state'] = 'exited'
    s['result_R'] = round(r - COST_PTS / risk, 3)
    s['result_usd'] = round(s['result_R'] * d['risk_usd'], 2)
    s['events'].append({'t': dt.datetime.utcnow().isoformat() + 'Z',
                        'exit': px, 'why': args.why})
    _save(BOOK, book)
    print('%s EXITED at %.2f  ->  %+.2f R  =  $%s'
          % (args.id, px + t['offset'], s['result_R'],
             format(int(s['result_usd']), ',')))
    return 0


# ────────────────────────────────────────────────────────────── scoring
def cmd_score(args):
    book = _load(BOOK, {})
    done = [s for s in book.values()
            if s['state'] in ('stopped', 'exited')]
    expired = [s for s in book.values() if s['state'] == 'expired']
    # pulled while still unfilled: a real decision, zero P&L
    cancelled = [s for s in book.values()
                 if s['state'] == 'cancelled']
    pending = [s for s in book.values() if s['state'] == 'pending']
    passed = [s for s in book.values() if s['state'] == 'passed']
    live = [s for s in book.values() if s['state'] == 'open' and s['decision']]
    undec = [s for s in book.values() if not s['decision']]
    rs = [s['result_R'] for s in done]
    st = L.stats(rs)
    print('=' * 60)
    print('MY TRACK RECORD - decisions I made blind, not a backtest')
    print('=' * 60)
    print('  traded %d   passed %d   pulled %d   expired %d   pending %d   '
          'live %d   unseen %d'
          % (len(done), len(passed), len(cancelled), len(expired), len(pending), len(live),
             len(undec)))
    if rs:
        print('  total   %+.2f R' % st['tot'])
        print('  average %+.3f R per trade   win %.1f%%   t=%.2f'
              % (st['mean'], st['wr'], st['t']))
        usd = sum(s['result_usd'] for s in done)
        print('  dollars %+d   on a $100,000 account at 4%% risk' % usd)
        longs = [s['result_R'] for s in done if s['decision']['side'] > 0]
        shorts = [s['result_R'] for s in done if s['decision']['side'] < 0]
        for nm, v in (('long', longs), ('short', shorts)):
            if v:
                q = L.stats(v)
                print('    %-6s n=%2d  %+.3f R/trade  win %.0f%%'
                      % (nm, q['n'], q['mean'], q['wr']))
        print()
        print('  worst three:  ' + '  '.join(
            '%s %+.2fR' % (s['id'], s['result_R'])
            for s in sorted(done, key=lambda x: x['result_R'])[:3]))
        print('  best three:   ' + '  '.join(
            '%s %+.2fR' % (s['id'], s['result_R'])
            for s in sorted(done, key=lambda x: -x['result_R'])[:3]))
    return 0


def main(argv):
    p = argparse.ArgumentParser()
    sub = p.add_subparsers(dest='cmd')
    n = sub.add_parser('new'); n.add_argument('--n', type=int, default=10)
    n.add_argument('--seed', type=int, default=None)
    for name in ('view',):
        q = sub.add_parser(name); q.add_argument('id')
    dd = sub.add_parser('decide'); dd.add_argument('id')
    dd.add_argument('--side', choices=['long', 'short'], required=True)
    dd.add_argument('--entry', type=float, required=True)
    dd.add_argument('--stop', type=float, required=True)
    dd.add_argument('--trigger', choices=['market', 'limit', 'stop'],
                    default='market')
    dd.add_argument('--expire-min', dest='expire_min', type=int,
                    default=120, help='minutes the resting order lives (default 120). MINUTES, not bars and not hours - 4 Dec 2026 I passed 3 meaning hours, got a 15-minute order, and lost the rep.')
    for f in ('why', 'wrong', 'pays', 'worth'):
        dd.add_argument('--' + f, default='')
    pp = sub.add_parser('pass'); pp.add_argument('id')
    pp.add_argument('--why', default='')
    sp = sub.add_parser('step'); sp.add_argument('id')
    mg = sub.add_parser('manage'); mg.add_argument('id')
    mg.add_argument('--stop', type=float, required=True)
    mg.add_argument('--why', default='')
    ex = sub.add_parser('exit'); ex.add_argument('id')
    ex.add_argument('--why', default='')
    sub.add_parser('score')
    a = p.parse_args(argv)
    fn = {'new': cmd_new, 'view': cmd_view, 'decide': cmd_decide,
          'pass': cmd_pass, 'step': cmd_step, 'manage': cmd_manage,
          'exit': cmd_exit, 'score': cmd_score}.get(a.cmd)
    if not fn:
        p.print_help(); return 1
    return fn(a)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
