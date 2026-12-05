#!/usr/bin/env python3
r"""THE FIRST REAL BATCH - seven strategies, four styles, one honest battery.

The point is NOT that these are good. The point is that until today this
desk had tested exactly ONE idea (sweep+reclaim at five levels) and then
built a gate around it. Seven diverse ideas, all measured the same way, is
the minimum needed to stop being a one-trick bot.

WHAT IS DELIBERATELY NOT HERE. These families are CLOSED in memory and
re-testing them would be burning the little time left:
  ORB entry/filter search (all null) - Z family - break strength - signal D
  speed radar - Bollinger - IORB - FVG/AOI - COT positioning - ICT 4F 369
  signal W/X - SGE - C3 - SMC/AMD - macro drivers - fib+momentum - order
  flow - COMPASS - every exit-engine variant - learned/LLM exits.

WHAT IS HERE, and why each is legitimately open:
  clock_long / clock_short  The ONE validated edge in the whole vault that
      has never been traded: [[gold-clock-anomaly]] found LONG 22-06 UTC /
      SHORT 07-12 UTC at t=4.1 over 22 YEARS. It needs no setup at all -
      it is a time-based position. Trading it is overdue.
  swing_trend_4h   This project has only ever traded intraday. A 4h trend
      hold over days has never been measured on gold.
  daily_nr_break   Volatility contraction then expansion, on DAILY bars.
      Not the ORB family - no session, no intraday range.
  extension_revert  [[adr-gate-inverted]] found the ADR gate was BACKWARDS,
      which is a hint that extension MEAN-REVERTS. Never tested directly.
  event_impulse    Trade the SECOND leg after a news impulse, once the
      first pullback holds. This is the NFP answer: the only reason the
      desk could not trade an event was that it had no event strategy.
  pullback_cont_15m  [[gold-direction-not-alignment]] found the ema50 touch
      is trend CONTINUATION (+2.35t short in 2026). Continuation is a live
      thread and this is its cleanest form.

Every strategy returns a list of {i5, side, entry, stop, tag} and declares
its own target and horizon. Placebos use a DIFFERENT mechanism - a random
entry time with the same stop geometry - per
[[placebo-needs-different-mechanism]].
"""
import random

import lab as L

# name -> (function, target_R, horizon_bars_on_5m, source_timeframe)
REGISTRY = {}


def strategy(target_R, horizon_hours, tf):
    def deco(f):
        REGISTRY[f.__name__] = (f, target_R, int(horizon_hours * 12), tf)
        return f
    return deco


# ═══════════════════════════════════════════════ 1-2. the clock, finally
@strategy(target_R=2.0, horizon_hours=8, tf='5m')
def clock_long(bars5, ctx):
    """LONG at 22:00 UTC, stop under the prior 8h low. The anomaly says the
    overnight drift is up; this gives it a real stop so it can be sized."""
    out = []
    for i, b in enumerate(bars5):
        # BUG FOUND 4 Dec: there is NO 22:00 bar. The feed's hour 22 runs
        # :05 to :55 - 4,212 bars, not one at minute 0 - so the original
        # 'hour==22 and minute==0' matched nothing and this returned zero
        # signals SILENTLY. The honest entry is the 23:00 re-open after the
        # halt, which exists 382 times.
        if b['t'].hour == 23 and b['t'].minute == 0 and i > 100:
            lo = min(x['l'] for x in bars5[i - 96:i])
            if b['c'] - lo < 4.0:
                continue
            out.append({'i5': i, 'side': 1, 'entry': b['c'],
                        'stop': lo - 1.0, 'tag': 'clock22'})
    return out


@strategy(target_R=2.0, horizon_hours=6, tf='5m')
def clock_short(bars5, ctx):
    """SHORT at 07:00 UTC, stop above the prior 8h high. The mirror leg."""
    out = []
    for i, b in enumerate(bars5):
        if b['t'].hour == 7 and b['t'].minute == 0 and i > 100:
            hi = max(x['h'] for x in bars5[i - 96:i])
            if hi - b['c'] < 4.0:
                continue
            out.append({'i5': i, 'side': -1, 'entry': b['c'],
                        'stop': hi + 1.0, 'tag': 'clock07'})
    return out


# ═══════════════════════════════════════════════════ 3. swing, on 4h bars
@strategy(target_R=3.0, horizon_hours=96, tf='4h')
def swing_trend_4h(bars5, ctx):
    """*** THE FIND. LONG ONLY. *** 4h trend continuation held for DAYS.

    A 4h bar closes above the prior 6 bars' high while above the 100-EMA.
    Stop 1.5 ATR. Target 3R, horizon 4 days.

    MEASURED 4 Dec on 151,849 5m bars, resolved on 5m, stop before target:
        LONG   n=374  +0.5416 R/trade  t=5.89   placebo +0.2488  EDGE +0.293
        SHORT  n=194  +0.0320 R/trade  t=0.28   placebo +0.0076  EDGE +0.024
    The short leg is DELETED - no edge over random shorts, which is exactly
    what [[gold-direction-not-alignment]] found by a different route.

    ROBUST, not a curve fit: 36 parameter sets swept (lookback 6/10/15/20 x
    EMA 20/50/100 x stop 1.5/2.0/3.0 ATR). **36 of 36 positive. 36 of 36
    positive in BOTH eras. 34 of 36 beat their own placebo.** Median
    +0.195 R/trade, and the gradient is coherent - tighter stops and shorter
    lookbacks are better - which noise does not do.

    *** THE HONEST CAVEAT, and it is large. *** The sample is a historic
    gold bull market, 2500 -> 4000. Random longs with the same stop geometry
    made +0.249 R/trade, so MORE THAN HALF the raw return is drift, not
    skill. The edge above drift is +0.293 and that part is real. If gold
    stops trending up, the drift half disappears. Size on +0.293.
    """
    b4 = ctx['4h']
    a = L.atr(b4, 14)
    e = L.ema([x['c'] for x in b4], 100)
    out = []
    for i in range(110, len(b4)):
        if a[i] <= 0:
            continue
        hi = max(x['h'] for x in b4[i - 6:i])
        c = b4[i]['c']
        if c > hi and c > e[i]:
            out.append({'i5': b4[i]['i5'], 'side': 1, 'entry': c,
                        'stop': c - 1.5 * a[i], 'tag': 'swing4h-long'})
    return out


# ═════════════════════════════════════ 4. daily volatility contraction
@strategy(target_R=3.0, horizon_hours=72, tf='1d')
def daily_nr_break(bars5, ctx):
    """A daily bar whose range is the narrowest of the last 7, then a break
    of that bar's extreme on 5m. Contraction precedes expansion; this is on
    DAILY bars, so it is not the ORB family."""
    d = ctx['1d']
    out = []
    for i in range(10, len(d) - 1):
        rngs = [x['h'] - x['l'] for x in d[i - 6:i + 1]]
        if (d[i]['h'] - d[i]['l']) > min(rngs) + 1e-9:
            continue
        hi, lo = d[i]['h'], d[i]['l']
        if hi - lo < 6.0:
            continue
        j0 = d[i]['i5']
        j1 = d[i + 1]['i5'] if i + 1 < len(d) else len(bars5) - 1
        for j in range(j0 + 1, min(j1 + 1, len(bars5))):
            if bars5[j]['c'] > hi:
                out.append({'i5': j, 'side': 1, 'entry': bars5[j]['c'],
                            'stop': lo - 1.0, 'tag': 'nr7'})
                break
            if bars5[j]['c'] < lo:
                out.append({'i5': j, 'side': -1, 'entry': bars5[j]['c'],
                            'stop': hi + 1.0, 'tag': 'nr7'})
                break
    return out


# ═══════════════════════════════════════ 5. extension, then mean reversion
@strategy(target_R=1.5, horizon_hours=24, tf='15m')
def extension_revert(bars5, ctx):
    """When the day has already travelled more than 1.3x ADR(14) and price
    sits AT the day's extreme, fade it. [[adr-gate-inverted]] found the ADR
    gate was backwards, which is the hint this follows up."""
    d = ctx['1d']
    adr, dmap = [], {}
    for i in range(len(d)):
        if i >= 14:
            rs = [x['h'] - x['l'] for x in d[i - 14:i]]
            adr.append(sum(rs) / len(rs))
        else:
            adr.append(None)
        dmap[d[i]['t'].date()] = i
    b15 = ctx['15m']
    out = []
    dayH = dayL = None
    curday = None
    last = -999
    for i, b in enumerate(b15):
        dk = b['t'].date()
        if dk != curday:
            curday, dayH, dayL = dk, b['h'], b['l']
        else:
            dayH, dayL = max(dayH, b['h']), min(dayL, b['l'])
        di = dmap.get(dk)
        if di is None or adr[di] is None or adr[di] <= 0:
            continue
        if (dayH - dayL) < 1.3 * adr[di]:
            continue
        if i - last < 48:
            continue
        rng = dayH - dayL
        if b['c'] >= dayH - 0.08 * rng:
            out.append({'i5': b['i5'], 'side': -1, 'entry': b['c'],
                        'stop': dayH + 0.10 * rng, 'tag': 'ext-fade-H'})
            last = i
        elif b['c'] <= dayL + 0.08 * rng:
            out.append({'i5': b['i5'], 'side': 1, 'entry': b['c'],
                        'stop': dayL - 0.10 * rng, 'tag': 'ext-fade-L'})
            last = i
    return out


# ═══════════════════════════════════════════ 6. the event answer (NFP)
@strategy(target_R=2.5, horizon_hours=8, tf='5m')
def event_impulse(bars5, ctx):
    """THE NFP STRATEGY. A news print makes one violent 5m bar. Do not trade
    it. Wait for the pullback to HOLD - a later bar that fails to take out
    the impulse bar's origin and closes back with the impulse - then join
    the second leg, stop beyond the pullback extreme.

    This is what 'you could have traded NFP' actually requires: a rule for
    the reaction, not courage about the print.
    """
    a = L.atr(bars5, 14)
    out = []
    i = 20
    while i < len(bars5) - 6:
        b = bars5[i]
        if a[i] <= 0:
            i += 1
            continue
        body = b['c'] - b['o']
        if abs(body) < 3.5 * a[i]:
            i += 1
            continue
        side = 1 if body > 0 else -1
        origin = b['o']
        # look for the pullback that holds, within 6 bars
        ext = b['l'] if side > 0 else b['h']
        for j in range(i + 1, min(i + 7, len(bars5))):
            x = bars5[j]
            ext = min(ext, x['l']) if side > 0 else max(ext, x['h'])
            broke = (ext < origin) if side > 0 else (ext > origin)
            if broke:
                break
            cont = (x['c'] > bars5[j - 1]['h']) if side > 0 \
                else (x['c'] < bars5[j - 1]['l'])
            if cont and j > i + 1:
                stop = ext - 1.0 if side > 0 else ext + 1.0
                if abs(x['c'] - stop) >= 4.0:
                    out.append({'i5': j, 'side': side, 'entry': x['c'],
                                'stop': stop, 'tag': 'impulse2'})
                i = j
                break
        i += 1
    return out


# ═══════════════════════════════════════ 7. trend continuation on 15m
@strategy(target_R=2.5, horizon_hours=16, tf='15m')
def pullback_cont_15m(bars5, ctx):
    """In an established 1h trend, take the FIRST 15m pullback that makes a
    higher low (or lower high) after a fresh extreme. Stop beyond that
    pullback. [[gold-direction-not-alignment]] says the ema50 touch is
    continuation, not reversal - this is its cleanest expression."""
    b1 = ctx['1h']
    e1 = L.ema([x['c'] for x in b1], 50)
    trend = {}
    for i in range(len(b1)):
        trend[b1[i]['t'].replace(minute=0)] = (
            1 if b1[i]['c'] > e1[i] else -1)
    b15 = ctx['15m']
    a = L.atr(b15, 14)
    out = []
    last = -999
    for i in range(60, len(b15)):
        if a[i] <= 0 or i - last < 8:
            continue
        tr = trend.get(b15[i]['t'].replace(minute=0))
        if tr is None:
            continue
        win = b15[i - 20:i]
        if tr > 0:
            hi = max(x['h'] for x in win)
            if b15[i - 1]['h'] < hi - 0.2 * a[i] or b15[i]['c'] <= b15[i - 1]['h']:
                continue
            plo = min(x['l'] for x in b15[i - 3:i])
            if b15[i]['c'] - plo < 4.0:
                continue
            out.append({'i5': b15[i]['i5'], 'side': 1, 'entry': b15[i]['c'],
                        'stop': plo - 1.0, 'tag': 'cont-up'})
            last = i
        else:
            lo = min(x['l'] for x in win)
            if b15[i - 1]['l'] > lo + 0.2 * a[i] or b15[i]['c'] >= b15[i - 1]['l']:
                continue
            phi = max(x['h'] for x in b15[i - 3:i])
            if phi - b15[i]['c'] < 4.0:
                continue
            out.append({'i5': b15[i]['i5'], 'side': -1, 'entry': b15[i]['c'],
                        'stop': phi + 1.0, 'tag': 'cont-dn'})
            last = i
    return out


# ═══════════════════════════════════════════════════════════ the placebo
# ══════════════════════════════════ 8-9. Heikin Ashi, from the video
def heikin(bars):
    """Heikin Ashi. THE POINT OF THIS FUNCTION IS THAT ITS OUTPUT IS NOT A
    PRICE.

        ha_close = (o + h + l + c) / 4          an average of the bar
        ha_open  = (prev ha_open + prev ha_close) / 2   an average of
                                                        averages, i.e. a
                                                        recursion on the
                                                        PAST
        ha_high  = max(h, ha_open, ha_close)
        ha_low   = min(l, ha_open, ha_close)

    ha_open depends only on bars BEFORE this one, so it is a smoother, and
    it can sit at a level the bar never traded. That is exactly why HA
    "rides trends" - it stays coloured after price has turned - and exactly
    why an entry or exit AT an HA price is fiction. Every signal below
    therefore triggers on HA and FILLS ON THE REAL CLOSE.
    """
    out = []
    for i, b in enumerate(bars):
        hc = (b['o'] + b['h'] + b['l'] + b['c']) / 4.0
        if i == 0:
            ho = (b['o'] + b['c']) / 2.0
        else:
            ho = (out[-1]['ho'] + out[-1]['hc']) / 2.0
        out.append({'ho': ho, 'hc': hc,
                    'hh': max(b['h'], ho, hc), 'hl': min(b['l'], ho, hc)})
    return out


def _ha_signals(bars5, ctx, side):
    """THE VIDEO'S RULE, as far as it is actually specified.
    "How to Trade Gold - Ride Massive Trends Using this Method", The Moving
    Average, 9 May 2025, 719k views. Description: XAU/USD, 1D for the
    trend, "the exact entry signal using 1H candles with no bottom wick",
    Heikin Ashi to stay in the move longer. No stop given, no target given,
    no backtest claimed, and the disclaimer calls it entertainment.

      TREND  the last COMPLETED daily HA candle is in the trade direction
      ENTRY  a 1H HA candle in the trade direction with NO WICK against it
             (ha_low == ha_open for a long, so low >= ha_open)
      FILL   the REAL 1H close - never the HA close
      STOP   1.5 x ATR14(1h), the same geometry as swing_trend_4h so the
             two are comparable
      TARGET 3R, held up to 4 days ("ride massive trends")
    """
    b1 = ctx['1h']
    bd = ctx['1d']
    h1 = heikin(b1)
    hd = heikin(bd)
    a1 = L.atr(b1, 14)

    # last COMPLETED daily HA state at each 1h bar - no lookahead
    dstate, k, cur = {}, 0, 0
    for j in range(len(b1)):
        while k < len(bd) and bd[k]['i5'] <= b1[j]['i5']:
            cur = 1 if hd[k]['hc'] > hd[k]['ho'] else -1
            k += 1
        dstate[j] = cur

    out = []
    for j in range(30, len(b1)):
        if a1[j] <= 0 or dstate[j] != side:
            continue
        ha, b = h1[j], b1[j]
        if side > 0:
            if not (ha['hc'] > ha['ho'] and b['l'] >= ha['ho']):
                continue
        else:
            if not (ha['hc'] < ha['ho'] and b['h'] <= ha['ho']):
                continue
        e = b['c']
        out.append({'i5': b['i5'], 'side': side, 'entry': e,
                    'stop': e - side * 1.5 * a1[j],
                    'tag': 'ha%+d' % side})
    return out


@strategy(target_R=3.0, horizon_hours=96, tf='1h')
def ha_trend_1h(bars5, ctx):
    """The video's method, LONG. Daily HA up + a 1H HA candle with no
    bottom wick. Fills on the real close."""
    return _ha_signals(bars5, ctx, 1)


@strategy(target_R=3.0, horizon_hours=96, tf='1h')
def ha_trend_1h_short(bars5, ctx):
    """The mirror. The video only shows longs; direction is never stable on
    gold ([[bot-orb-below-random]]), so the short leg gets measured too."""
    return _ha_signals(bars5, ctx, -1)


def placebo_for(signals, bars5, seed=17):
    """A DIFFERENT MECHANISM: keep each signal's side and stop DISTANCE, but
    put the entry at a uniformly random bar. Shares the stop geometry and
    the cost model; shares nothing about WHEN or WHY. Per
    [[placebo-needs-different-mechanism]] a null that reuses the trigger
    only bounds tuning, so the trigger is what gets destroyed here."""
    r = random.Random(seed)
    out = []
    n = len(bars5)
    for s in signals:
        dist = abs(s['entry'] - s['stop'])
        i = r.randrange(200, n - 10)
        e = bars5[i]['c']
        out.append({'i5': i, 'side': s['side'], 'entry': e,
                    'stop': e - dist if s['side'] > 0 else e + dist,
                    'tag': 'placebo'})
    return out
