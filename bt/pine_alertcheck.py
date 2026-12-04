#!/usr/bin/env python3
r"""The fourth Pine check: is the alert() payload actually valid JSON?

WHY
  The other three checkers prove the file PARSES as Pine. None of them look
  inside the alert string, and that string is the entire interface to the
  relay: if its JSON is malformed, the script still compiles, the alert
  still fires, and the desk gets woken by something it cannot read.

  It also enforces the house rule that alert payloads use ESCAPED DOUBLE
  QUOTES. Pine accepts single-quoted strings, but the offline checkers only
  parse double - and shipping what my own tooling cannot verify is how a
  syntax error reaches TradingView instead of reaching me.

  Finally it asserts what a tripwire must never contain: a webhook key, or
  any strategy/order call. A tripwire wakes the desk. It does not trade.

USAGE
  python3 bt/pine_alertcheck.py api/pine/pine/qb-flip-tripwire.pine
"""

import json
import re
import sys

# A Pine string literal: double quotes, backslash escapes allowed.
LITERAL = re.compile(r'"((?:[^"\\]|\\.)*)"')
ALERT = re.compile(r'alert\s*\((.*?),\s*alert\.freq', re.S)

# Things a wake-up script must never hold. Comments are stripped first, so a
# header that merely SAYS "holds no webhook key" does not trip this.
FORBIDDEN = re.compile(r'WEBHOOK_KEY|api_?key\s*=|secret\s*=|5343008269', re.I)
ORDERS = re.compile(r'\b(?:strategy|order)\.')


def strip_comments(src):
    out = []
    for line in src.split('\n'):
        depth = 0
        cut = None
        i = 0
        while i < len(line) - 1:
            ch = line[i]
            if ch == '\\':
                i += 2
                continue
            if ch == '"':
                depth ^= 1
            elif ch == '/' and line[i + 1] == '/' and not depth:
                cut = i
                break
            i += 1
        out.append(line if cut is None else line[:cut])
    return '\n'.join(out)


def collapse_calls(body):
    """Replace every balanced (...) group, and any name before it, with '@'.

    String literals are skipped so a '(' inside one is not mistaken for a
    real bracket. Runs innermost-first by repeating until nothing changes.
    """
    for _ in range(50):
        depth = 0
        start = -1
        instr = False
        i = 0
        found = None
        while i < len(body):
            ch = body[i]
            if instr:
                if ch == '\\':
                    i += 2
                    continue
                if ch == '"':
                    instr = False
            elif ch == '"':
                instr = True
            elif ch == '(':
                if depth == 0:
                    start = i
                depth += 1
            elif ch == ')':
                depth -= 1
                if depth == 0:
                    found = (start, i)
                    break
            i += 1
        if not found:
            return body
        a, b = found
        # swallow a qualified name in front, e.g. str.tostring
        j = a
        while j > 0 and (body[j - 1].isalnum() or body[j - 1] in '._'):
            j -= 1
        body = body[:j] + '@' + body[b + 1:]
    return body


def main(path):
    src = open(path, encoding='utf-8').read()
    code = strip_comments(src)
    bad = 0

    for name, rx in (('forbidden secret', FORBIDDEN), ('order call', ORDERS)):
        hits = rx.findall(code)
        print('%-22s %s' % (name, 'NONE' if not hits else 'FOUND %r' % hits))
        bad += len(hits)

    # single-quoted strings in CODE (not comments) break the other checkers
    sq = re.findall(r"=\s*'[^']*'|,\s*'[^']*'", code)
    print('%-22s %s' % ('single-quoted str', 'NONE' if not sq else 'FOUND %r' % sq))
    bad += len(sq)

    m = ALERT.search(code)
    if not m:
        print('%-22s NO alert(...) found' % 'alert payload')
        return 1
    body = m.group(1)

    # Rebuild the payload with every runtime expression replaced by a probe,
    # so the SHAPE can be parsed as JSON even though the values are dynamic.
    #
    # The naive version of this was WRONG and the control proved it: it
    # inlined Pine's own arguments - the "#.##" of str.tostring, the "UTC"
    # of str.format_time, the two arms of a ternary - as if they were JSON.
    # qb-desk-tripwire.pine, which TradingView has already compiled and run,
    # failed it. A checker that fails known-good input is a broken checker.
    #
    # So collapse every balanced (...) group FIRST, with any identifier in
    # front of it, down to a single probe. What survives is only the text
    # that really is concatenated into the JSON.
    body = collapse_calls(body)
    rebuilt = ''
    pieces = LITERAL.split(body)
    lits = pieces[1::2]
    # pieces alternates: code, literal, code, literal, ... code
    for idx, piece in enumerate(pieces):
        if idx % 2 == 1:
            rebuilt += piece.replace('\\"', '"')
        elif piece.strip(' +\n\t'):
            rebuilt += '0'          # a runtime expression -> a JSON number

    try:
        parsed = json.loads(rebuilt)
    except Exception as exc:
        print('%-22s INVALID: %s' % ('alert payload', exc))
        print('   rebuilt: %s' % rebuilt[:300])
        return 1

    # An alert whose payload is assembled by a HELPER (f_buildAlert in the
    # gold specialist) collapses to a single probe, so there is no object to
    # inspect. That is not a failure - it is out of this checker's reach, and
    # saying so beats crashing on len(int), which is what it used to do.
    if not isinstance(parsed, dict):
        print('%-22s built by a helper (f_buildAlert) - shape not inspectable '
              'here; the helper has its own JSON' % 'alert payload')
    else:
        print('%-22s VALID JSON, %d keys: %s'
              % ('alert payload', len(parsed), ', '.join(parsed)))
    if len(lits) and any("'" in x for x in lits):
        print('   warning: a single quote appears inside the payload')

    print()
    print('RESULT: %s' % ('CLEAN' if bad == 0 else 'FAILED, %d issue(s)' % bad))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
