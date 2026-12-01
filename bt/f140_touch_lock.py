r"""* HIS QUESTION, 1 DEC 2026: $800 vs $900 WITH TOUCH ARMING ON.

He rejected close-arming on principle: "why it has to wait for a candle
close that's a dollar ladder exit not a candle exit so the rule has to
respect that." He is right - his spec says "if price REACHES 1000$", which
is a touch, and the candle-close rule was imported from the staircase arm,
a different engine.

So the trigger is now TOUCH, and the question is what lock partners it.
$900 was MY number from the f136 sweep; $800 was HIS, in the original spec.
It matters because the lock IS the buffer: at a $1,000 rung, lock $900
leaves $100 of room and lock $800 leaves $200. On a touch arm the stop is
parked while price is sitting exactly at the rung, so a tight buffer is
taken out by ordinary noise - the tighter lock should be MORE fragile here,
which is the opposite of what the close-armed sweep found.

Everything except the exit is production's: entries, filters, initial stop,
slots, fees, one position, the 480-bar hold cap. Run at the LIVE final TP
($3,000) as well as the old $5,000, and both arms side by side so the cost
of honouring his spec is visible rather than asserted.
"""
import contextlib
import io as _io

import g15

with contextlib.redirect_stdout(_io.StringIO()):
    from f111_mg_overlap import EXIT, X, book

WIN_USD = 830.0
LOCKS = [700.0, 750.0, 800.0, 850.0, 900.0]
RISK = 0.04
STEP = 1000.0

LAD = dict(EXIT, exitEng='dlad', tpMode='none',
           stairArmOrb=False, stairArmFill=1.25, stairQ=0.10)
CTRL = dict(stairArmOrb=False, stairArmFill=1.25, stairQ=0.10)


def run(over):
    with contextlib.redirect_stdout(_io.StringIO()):
        return book(over)


def ddown(tr):
    eq = pk = dd = 0.0
    for t in sorted(tr, key=lambda t: t['exit_i']):
        eq += t['R']
        pk = max(pk, eq)
        dd = max(dd, pk - eq)
    return dd


def sc(tr, dR):
    win = WIN_USD / dR
    R = sum(t['R'] for t in tr)
    dd = ddown(tr)
    kinds = {}
    for t in tr:
        kinds[t['kind']] = kinds.get(t['kind'], 0) + 1
    # win-size buckets in DOLLARS, which is the shape he actually cares about
    usds = sorted(t['R'] * dR for t in tr if t['R'] > 0)
    return dict(
        n=len(tr), R=R, rt=R / len(tr) if tr else 0,
        usd=R * dR / len(tr) if tr else 0,
        W=len([t for t in tr if t['R'] >= win]),
        gb=len([t for t in tr if t.get('mfe', -9) >= win and t['R'] <= -0.90]),
        sm=len([u for u in usds if u < 500]),
        big=len([u for u in usds if u >= 2000]),
        best=max(usds) if usds else 0.0,
        dd=dd, eq=dd * RISK * 100,
        sl=100 * kinds.get('SL', 0) / max(1, len(tr)))


def line(lab, s, mark=''):
    print('  %-26s n=%3d | R %+7.2f  R/tr %+.4f  %8s/tr | wins>=$830 %3d  '
          'gave-back %2d | <$500 %3d  >=$2k %2d  best %9s | '
          'maxDD %5.2f R = %5.1f%% | SL %2.0f%%%s'
          % (lab, s['n'], s['R'], s['rt'], format(s['usd'], '+,.0f'),
             s['W'], s['gb'], s['sm'], s['big'], format(s['best'], '+,.0f'),
             s['dd'], s['eq'], s['sl'], mark))


dR = 4150.0
print('1R = $%s. $1,000 = %.4f R. Lock $800 = $200 of room, $900 = $100.'
      % (format(dR, ',.0f'), STEP / dR))

ctrl = run(CTRL)

for fin in (3000.0, 5000.0):
    for touch in (True, False):
        print('\n' + '=' * 132)
        print('=== final TP $%s   arm = %s%s'
              % (format(fin, ',.0f'),
                 'TOUCH ("if price reaches")' if touch else 'bar CLOSE',
                 '   <<< LIVE CONFIG + HIS RULE' if (fin == 3000.0 and touch)
                 else ''))
        print('=' * 132)
        line('CONTROL production stair', sc(ctrl, dR))
        print('  ' + '-' * 128)
        books = {}
        for lk in LOCKS:
            tr = run(dict(LAD, dladR=dR, dladStep=STEP, dladGap=STEP - lk,
                          dladFinal=fin, dladTouch=touch))
            books[lk] = tr
            mark = ''
            if lk == 800.0:
                mark = '   <- HIS number'
            elif lk == 900.0:
                mark = '   <- mine'
            line('lock $%.0f (give $%.0f)' % (lk, STEP - lk),
                 sc(tr, dR), mark)
        bR = max(LOCKS, key=lambda l: sum(t['R'] for t in books[l]))
        bW = max(LOCKS, key=lambda l: sc(books[l], dR)['W'])
        bD = max(LOCKS, key=lambda l: (sum(t['R'] for t in books[l])
                                       / max(1e-9, ddown(books[l]))))
        print('  ' + '-' * 128)
        print('  best R  : $%.0f (%+.2f)   best wins>=$830: $%.0f   '
              'best R/DD: $%.0f (%.2f)'
              % (bR, sum(t['R'] for t in books[bR]), bW, bD,
                 sum(t['R'] for t in books[bD]) / max(1e-9, ddown(books[bD]))))
        if fin == 3000.0 and touch:
            a, b = sc(books[800.0], dR), sc(books[900.0], dR)
            print('\n  >>> HIS QUESTION, LIVE CONFIG, TOUCH ON:')
            print('      $800  R %+7.2f  R/tr %+.4f  %8s/tr  maxDD %5.2f R '
                  '(%4.1f%%)  R/DD %.2f  wins>=$830 %3d'
                  % (a['R'], a['rt'], format(a['usd'], '+,.0f'), a['dd'],
                     a['eq'], a['R'] / max(1e-9, a['dd']), a['W']))
            print('      $900  R %+7.2f  R/tr %+.4f  %8s/tr  maxDD %5.2f R '
                  '(%4.1f%%)  R/DD %.2f  wins>=$830 %3d'
                  % (b['R'], b['rt'], format(b['usd'], '+,.0f'), b['dd'],
                     b['eq'], b['R'] / max(1e-9, b['dd']), b['W']))
            print('      delta  %+.2f R  =  %s over the book, %s per trade'
                  % (a['R'] - b['R'],
                     format((a['R'] - b['R']) * dR, '+,.0f'),
                     format(a['usd'] - b['usd'], '+,.0f')))
