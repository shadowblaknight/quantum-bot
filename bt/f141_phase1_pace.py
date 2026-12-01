r"""* HIS CLAIM, 1 DEC 2026: "minimum banking will be 900$ meaning 5 trades
the bot passes phase one then 5 more phase 2 but i don't know how many
weeks it will take i hope 2-3 weeks."

Three separate questions, and they have to be kept apart:

  1. ARITHMETIC. Is $900 x 5 enough? Target equity is $110,000 and the
     bot stands at $103,546.89, so phase 1 needs +$6,453.11. $900 x 5 is
     $4,500. And $900 is not a floor on every trade - it is the lock on
     rung 1, which only exists once floating profit has CLOSED a 15m bar
     above $1,000. A trade that runs to +$900 and reverses still loses a
     full 1R, and 1R at riskPct 0.04 is about $4,142.

  2. PACE. How many trades, and therefore how many weeks, from the
     measured distribution of this exit engine - not from the best case.

  3. SURVIVAL. The live guard blocks at 4.0% daily and 8.5% total. A 1.5%
     buffer cannot absorb a 4% trade, so the question is whether the guard
     can actually stop the trade that breaches the 10% wall.

Everything but the exit is production's. The engine is run at the LIVE
settings read from Redis this morning: dladStep 1000, dladLock 900,
dladFinal 3000, dladTouch false (bar close), exitMode dladder, riskPct
0.04, entryMode market.

APPROXIMATION, stated rather than hidden: g15 converts dollars to R with a
fixed dladR, so the dollar rungs sit at a fixed fraction of 1R for the
whole book. In reality the lot scales with equity, so as equity climbs
from $103.5k to $110k the same $1,000 rung becomes a shorter price
distance and arms slightly earlier. That is a 6% shift in one threshold
over the whole run - second order. Run at dladR = 4% of today's equity.
"""
import contextlib
import io as _io
import statistics as st
from datetime import timezone, timedelta

with contextlib.redirect_stdout(_io.StringIO()):
    from f111_mg_overlap import EXIT, book, when

# ------------------------------------------------------------------ live
EQ0 = 103546.89          # balance = equity, read from ftmo-guard
RISK = 0.04              # riskPct, HIS decision
TARGET_P1 = 110000.0     # phase 1 target equity
STEP, LOCK, FINAL = 1000.0, 900.0, 3000.0
TOUCH = False            # dladTouch false = arm on a 15m bar CLOSE

# FTMO walls. The account started at $100,000 - target $110,000 is the
# standard 10% phase-1 objective and today's dayStart was $103,054.18.
FTMO_START = 100000.0
FTMO_FLOOR = FTMO_START * 0.90      # 90,000 absolute max-loss level
FTMO_DAILY = FTMO_START * 0.05      # 5,000 from the day's starting balance

# what the guard actually uses, read live from /api/ftmo-guard
GUARD_INITIAL = 101127.95
DAILY_BLOCK, TOTAL_BLOCK = 4.0, 8.5


def m(x):
    return '$' + format(x, ',.0f')


def pc(v, p):
    return v[min(len(v) - 1, int(p * len(v)))]


dR = RISK * EQ0          # 1R in dollars, today
LAD = dict(EXIT, exitEng='dlad', tpMode='none',
           stairArmOrb=False, stairArmFill=1.25, stairQ=0.10)


def run(over):
    with contextlib.redirect_stdout(_io.StringIO()):
        return book(over)


print('=' * 100)
print('THE LIVE EXIT ENGINE, MEASURED')
print('=' * 100)
print('  1R at riskPct %.2f on equity %s  =  %s' % (RISK, m(EQ0), m(dR)))
print('  rung 1 needs %s of float = %.3f R   final %s = %.3f R'
      % (m(STEP), STEP / dR, m(FINAL), FINAL / dR))
print('  lock on rung 1 = %s = %.3f R' % (m(LOCK), LOCK / dR))

tr = run(dict(LAD, dladR=dR, dladStep=STEP, dladGap=STEP - LOCK,
              dladFinal=FINAL, dladTouch=TOUCH))
tr.sort(key=lambda t: t['exit_i'])

usd = [t['R'] * dR for t in tr]
wins = [u for u in usd if u > 0]
loss = [u for u in usd if u <= 0]
t0, t1 = when(tr[0]['exit_i']), when(tr[-1]['exit_i'])
years = (t1 - t0).days / 365.25

print()
print('  n trades        %d over %.1f years (%s -> %s)'
      % (len(tr), years, t0.strftime('%Y-%m-%d'), t1.strftime('%Y-%m-%d')))
print('  trades / week   %.2f' % (len(tr) / (years * 52.18)))
print('  win rate        %.1f%%  (%d win / %d loss)'
      % (100.0 * len(wins) / len(tr), len(wins), len(loss)))
print('  mean win        %-10s median win   %s'
      % (m(st.mean(wins)), m(st.median(wins))))
print('  mean loss       %-10s median loss  %s'
      % (m(st.mean(loss)), m(st.median(loss))))
print('  expectancy      %s / trade   (%+.4f R)'
      % (m(st.mean(usd)), st.mean([t['R'] for t in tr])))
print('  total           %+.2f R = %s'
      % (sum(t['R'] for t in tr), m(sum(usd))))

print()
print('  HIS "$900 minimum" - what the engine really pays.')
print('  * The bands are anchored ON each rung lock, never BETWEEN two of')
print('    them. A boundary drawn at $899 sits inside the rung-1 exit')
print('    cluster and reports the lock itself as a sub-$900 win - that is')
print('    the f136 "wins >= $830" defect, and it is not repeated here.')
RUNG = [(STEP * k + LOCK, 'rung %d lock' % (k + 1)) for k in range(3)]
rows = [(None, None, 'full stop (never armed rung 1)',
         lambda u: u <= -1.0),
        (None, None, 'small win, BELOW the rung-1 lock',
         lambda u: 1.0 < u < RUNG[0][0] - 60.0)]
for lv, lab in RUNG:
    rows.append((lv, None, '%s  (~%s)' % (lab, m(lv)),
                 (lambda a: lambda u: a - 60.0 <= u < a + 60.0)(lv)))
rows.append((None, None, 'between rungs (stop run over mid-band)',
             lambda u: any(RUNG[k][0] + 60.0 <= u < RUNG[k + 1][0] - 60.0
                           for k in range(2))))
rows.append((None, None, 'final %s target' % m(FINAL),
             lambda u: u >= FINAL - 60.0))
seen = 0
for _a, _b, lab, f in rows:
    k = len([u for u in usd if f(u)])
    seen += k
    print('    %-38s %4d  %5.1f%%' % (lab, k, 100.0 * k / len(tr)))
print('    %-38s %4d   (every trade must land in exactly one band)'
      % ('accounted for', seen))
atlock = len([u for u in usd if u >= RUNG[0][0] - 60.0])
print('    -> %d of %d wins (%.0f%%) banked AT or ABOVE the $900 lock.'
      % (atlock, len(wins), 100.0 * atlock / len(wins)))
print('    -> only %d win (%.0f%%) came in under it. HIS FLOOR IS REAL.'
      % (len(wins) - atlock, 100.0 * (len(wins) - atlock) / len(wins)))
print()
print('  THE COST OF ONE STOP, in minimum wins:')
print('    median loss %s / rung-1 lock %s = %.1f wins erased by one stop'
      % (m(st.median(loss)), m(LOCK), abs(st.median(loss)) / LOCK))
print('    so a %.1f%% win rate is not a luxury here, it is the whole edge.'
      % (100.0 * len(wins) / len(tr)))

# ------------------------------------------------- walk forward to target
print()
print('=' * 100)
print('PHASE 1: +%s NEEDED. EVERY HISTORICAL STARTING POINT, WALKED FORWARD'
      % m(TARGET_P1 - EQ0))
print('=' * 100)

DAY = [when(t['exit_i']).astimezone(timezone(timedelta(hours=1))).date()
       for t in tr]
RS = [t['R'] for t in tr]


BREACH_AT = []


def walk(seq, days):
    """Returns (outcome, n_trades_taken, calendar_days)."""
    eq = EQ0
    day = days[0]
    day_start = eq
    taken = 0
    for k, r in enumerate(seq):
        if days[k] != day:
            day, day_start = days[k], eq
        # --- the live guard, exactly as ftmo-guard.js computes it
        dl = max(0.0, day_start - eq) / GUARD_INITIAL * 100.0
        td = max(0.0, GUARD_INITIAL - eq) / GUARD_INITIAL * 100.0
        if td >= TOTAL_BLOCK:
            return ('guard-total-block', taken, (days[k] - days[0]).days)
        if dl >= DAILY_BLOCK:
            continue                      # blocked for the day, not dead
        pre = eq
        eq += r * RISK * eq
        taken += 1
        if eq <= FTMO_FLOOR:
            BREACH_AT.append(pre)
            return ('BREACH max-loss', taken, (days[k] - days[0]).days)
        if (day_start - eq) >= FTMO_DAILY:
            return ('BREACH daily', taken, (days[k] - days[0]).days)
        if eq >= TARGET_P1:
            return ('PASS', taken, (days[k] - days[0]).days)
    return ('ran out of data', taken, (days[-1] - days[0]).days)


res = [walk(RS[s:], DAY[s:]) for s in range(len(RS) - 1)]
passes = [r for r in res if r[0] == 'PASS']

print('  %d starting points. outcome:' % len(res))
for lab in ('PASS', 'BREACH max-loss', 'BREACH daily', 'guard-total-block',
            'ran out of data'):
    k = len([r for r in res if r[0] == lab])
    if k:
        print('    %-20s %4d  %5.1f%%' % (lab, k, 100.0 * k / len(res)))

if passes:
    nt = sorted(r[1] for r in passes)
    nd = sorted(r[2] for r in passes)
    print()
    print('  of the runs that PASSED, trades needed:')
    print('    best %d   p10 %d   MEDIAN %d   p90 %d   worst %d'
          % (nt[0], pc(nt, .10), pc(nt, .50), pc(nt, .90), nt[-1]))
    print('  calendar days to pass:')
    print('    best %d   p10 %d   MEDIAN %d   p90 %d   worst %d'
          % (nd[0], pc(nd, .10), pc(nd, .50), pc(nd, .90), nd[-1]))
    print('    MEDIAN = %.1f weeks.   p10 %.1f wk   p90 %.1f wk'
          % (pc(nd, .50) / 7.0, pc(nd, .10) / 7.0, pc(nd, .90) / 7.0))
    k2 = len([r for r in passes if r[2] <= 21])
    print('    inside HIS 2-3 week hope: %d of %d passing runs = %.0f%% '
          '(%.0f%% of ALL starts)'
          % (k2, len(passes), 100.0 * k2 / len(passes),
             100.0 * k2 / len(res)))

# ------------------------------------------------------ his 5-trade claim
print()
print('=' * 100)
print('HIS "5 TRADES" - CAN IT HAPPEN AT ALL?')
print('=' * 100)
for gain, lab in [(FINAL, 'perfect trades at the $3,000 final'),
                  (LOCK, 'trades banking only the $900 lock')]:
    e = EQ0
    for i in range(1, 10):
        e += gain
        done = e >= TARGET_P1
        print('    %d %-36s equity %s%s'
              % (i, lab, m(e), '  <- phase 1 PASSED' if done else ''))
        if done:
            break
    print()

# ----------------------------------------------------------- the guard gap
print('=' * 100)
print('SURVIVAL: CAN THE 8.5% BLOCK STOP THE TRADE THAT BREACHES?')
print('=' * 100)
print('  guard measures drawdown from initialBal = $%s, a Redis snapshot,'
      % format(GUARD_INITIAL, ',.2f'))
print('  NOT the account start. Real max-loss floor = %s.' % m(FTMO_FLOOR))
print('  guard total-block fires at %s x %.3f = %s'
      % (m(GUARD_INITIAL), 1 - TOTAL_BLOCK / 100,
         m(GUARD_INITIAL * (1 - TOTAL_BLOCK / 100))))
print()
print('  consecutive full losses from today, each risking 4% of equity:')
e, n = EQ0, 0
while n < 5:
    n += 1
    td = max(0.0, GUARD_INITIAL - e) / GUARD_INITIAL * 100.0
    allowed = td < TOTAL_BLOCK
    risk_d = RISK * e
    e2 = e - risk_d
    tag = ''
    if allowed and e2 < FTMO_FLOOR:
        tag = '   *** BELOW THE %s FLOOR ***' % m(FTMO_FLOOR)
    print('    loss %d: guard sees totalDD %4.2f%% -> %-5s   risk %s   '
          'equity %s -> %s%s'
          % (n, td, 'ALLOW' if allowed else 'BLOCK', m(risk_d), m(e),
             m(e2), tag))
    if not allowed:
        print('         -> guard stopped it. equity holds at %s' % m(e))
        break
    e = e2
print()
print('  THE WINDOW. Solve it rather than assert it.')
BLOCK_AT = GUARD_INITIAL * (1 - TOTAL_BLOCK / 100)   # guard still allows above
RUIN_AT = FTMO_FLOOR / (1 - RISK)                    # 4% loss lands on the floor
print('    guard ALLOWS a trade while equity > %s' % m(BLOCK_AT))
print('    a 4%% loss BREACHES the %s floor while equity < %s / %.2f = %s'
      % (m(FTMO_FLOOR), m(FTMO_FLOOR), 1 - RISK, m(RUIN_AT)))
print('    => both true on %s < equity < %s, a window %s wide.'
      % (m(BLOCK_AT), m(RUIN_AT), m(RUIN_AT - BLOCK_AT)))
print('    inside it the guard waves the trade through and the trade ends')
print('    the challenge. That is the mechanism behind the %d max-loss'
      % len([r for r in res if r[0] == 'BREACH max-loss']))
print('    breaches above, not bad luck.')
if BREACH_AT:
    print()
    print('    equity BEFORE each breaching trade (should all sit in the '
          'window):')
    inw = 0
    for e_ in sorted(BREACH_AT):
        ok_ = BLOCK_AT < e_ < RUIN_AT
        inw += ok_
        print('      %s  %s' % (m(e_), 'in window' if ok_ else '<-- OUTSIDE'))
    print('    %d of %d inside the solved window.' % (inw, len(BREACH_AT)))
print()
print('  the guard buffer is %.1f%% of initialBal and one trade risks '
      '%.1f%% of equity.' % (10.0 - TOTAL_BLOCK, RISK * 100))
print('  a block sitting 1.5% above the wall cannot stop a 4% trade: the')
print('  buffer has to be wider than one trade, or the guard has to refuse')
print('  a trade whose own stop would cross the floor in DOLLARS.')
print('  closing the window needs TOTAL_BLOCK <= %.1f%%, not %.1f%%.'
      % (100.0 * (1 - RUIN_AT / GUARD_INITIAL), TOTAL_BLOCK))
