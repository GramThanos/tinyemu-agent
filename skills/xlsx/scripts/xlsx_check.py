# SPDX-License-Identifier: GPL-3.0-or-later
"""xlsx_check.py: compute a workbook's formulas in Python, report errors, and
optionally store the results in the file.

    python xlsx_check.py FILE.xlsx [--values] [--json] [--cells A1:C5 'Sheet 2'!B4 ...]
    python xlsx_check.py FILE.xlsx --write OUT.xlsx

openpyxl saves formulas without results, and nothing here can run Excel or LibreOffice
to compute them, so until Excel opens the file every formula reads as empty (pandas,
data_only=True, previews). This script evaluates the formulas itself, with the common
functions (SUM, IF, VLOOKUP, INDEX/MATCH, SUMIFS, ROUND, NPV, PMT, dates, text, ...):

  - errors: cells whose result is #DIV/0!, #REF!, #NAME?, #VALUE!, #N/A, #NUM! or a
    circular reference (#CIRC), with the first referenced cell that holds an error;
  - not computed: formulas using a function it doesn't know (they may still be right);
  - --values  print each formula with its result;  --cells  print those cells' results
    (a range without a sheet name is on the first sheet);
  - --write OUT  save a copy with the results stored as the formulas' cached values,
    and Excel asked to recalculate on open. Pandas and previews then see numbers.

Exit 1 when any formula gives an error. A clean run means the formulas evaluate, not
that they are right: check a few results against what you expect.
"""

import calendar
import datetime
import json
import math
import posixpath
import re
import sys
import zipfile

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter, range_boundaries



class XLError(Exception):
    """An Excel error value, used both as a value and to raise one."""
    def __init__(self, code, why=''):
        super().__init__(code)
        self.code = code
        self.why = why

    def __repr__(self):
        return self.code

    def __eq__(self, other):
        return isinstance(other, XLError) and other.code == self.code

    def __hash__(self):
        return hash(self.code)


class NotComputed(Exception):
    pass


DIV0, NA, VALUE, REF, NAME, NUM = '#DIV/0!', '#N/A', '#VALUE!', '#REF!', '#NAME?', '#NUM!'
ERRORS = (DIV0, NA, VALUE, REF, NAME, NUM, '#NULL!', '#SPILL!', '#CALC!', '#GETTING_DATA')


class Range:
    def __init__(self, sheet, r1, c1, r2, c2, book):
        self.sheet, self.r1, self.c1, self.r2, self.c2, self.book = sheet, r1, c1, r2, c2, book

    @property
    def rows(self):
        return [[self.book.value(self.sheet, r, c) for c in range(self.c1, self.c2 + 1)]
                for r in range(self.r1, self.r2 + 1)]

    def flat(self):
        return [v for row in self.rows for v in row]

    @property
    def shape(self):
        return (self.r2 - self.r1 + 1, self.c2 - self.c1 + 1)



# ---- tokenizer and parser -----------------------------------------------------------

TOKEN = re.compile(r'''
    (?P<ws>\s+)
  | (?P<str>"(?:[^"]|"")*")
  | (?P<err>\#(?:DIV/0!|N/A|VALUE!|REF!|NAME\?|NUM!|NULL!|SPILL!|CALC!))
  | (?P<ref>(?:(?:'(?:[^']|'')+'|[A-Za-z0-9_.À-￿]+)!)?
            (?:\$?[A-Za-z]{1,3}\$?\d+(?::\$?[A-Za-z]{1,3}\$?\d+)?|\$?[A-Za-z]{1,3}:\$?[A-Za-z]{1,3}|\$?\d+:\$?\d+)
            (?![A-Za-z0-9_(.]))
  | (?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<func>[A-Za-z_][A-Za-z0-9_.]*(?=\())
  | (?P<name>[A-Za-z_\\][A-Za-z0-9_.]*)
  | (?P<op><>|<=|>=|[-+*/^&=<>%(),:;{}])
''', re.X)


def tokenize(src):
    pos, out = 0, []
    while pos < len(src):
        m = TOKEN.match(src, pos)
        if not m:
            hint = " (a sheet name with spaces or symbols must be quoted: 'My Sheet'!A1)" if '!' in src[pos:] else ''
            raise SyntaxError(f'cannot read the formula at {src[pos:pos + 15]!r}{hint}')
        if m.lastgroup != 'ws':
            out.append((m.lastgroup, m.group()))
        pos = m.end()
    return out



class Parser:
    """Excel's precedence: comparison < & < + - < * / < ^ < % < unary minus."""
    def __init__(self, tokens):
        self.t, self.i = tokens, 0

    def peek(self):
        return self.t[self.i] if self.i < len(self.t) else (None, None)

    def take(self, value=None):
        tok = self.peek()
        if value is not None and tok[1] != value:
            raise SyntaxError(f'expected {value!r}, found {tok[1]!r}' if tok[1] else f'missing {value!r}')
        if tok[0] is None:
            raise SyntaxError('the formula ends too early')
        self.i += 1
        return tok

    def parse(self):
        node = self.compare()
        if self.i != len(self.t):
            raise SyntaxError(f'unexpected {self.peek()[1]!r}')
        return node

    def binary(self, ops, lower):
        node = lower()
        while self.peek()[1] in ops:
            op = self.take()[1]
            node = ('bin', op, node, lower())
        return node

    def compare(self):
        return self.binary(('=', '<>', '<', '>', '<=', '>='), self.concat)

    def concat(self):
        return self.binary(('&',), self.additive)

    def additive(self):
        return self.binary(('+', '-'), self.term)

    def term(self):
        return self.binary(('*', '/'), self.power)

    def power(self):
        return self.binary(('^',), self.unary)

    def unary(self):
        if self.peek()[1] in ('-', '+'):
            op = self.take()[1]
            node = self.unary()
            return ('neg', node) if op == '-' else node
        node = self.atom()
        while self.peek()[1] == '%':
            self.take()
            node = ('pct', node)
        return node

    def atom(self):
        kind, val = self.take()
        if kind == 'num':
            return ('lit', float(val))
        if kind == 'str':
            return ('lit', val[1:-1].replace('""', '"'))
        if kind == 'err':
            return ('lit', XLError(val))
        if kind == 'ref':
            return ('ref', val)
        if kind == 'func':
            self.take('(')
            args = []
            if self.peek()[1] != ')':
                while True:
                    args.append(('lit', None) if self.peek()[1] in (',', ')') else self.compare())
                    if self.peek()[1] == ',':
                        self.take()
                        continue
                    break
            self.take(')')
            return ('call', val.upper(), args)
        if kind == 'name':
            if val.upper() in ('TRUE', 'FALSE'):
                return ('lit', val.upper() == 'TRUE')
            return ('name', val)
        if val == '(':
            node = self.compare()
            self.take(')')
            return node
        if val == '{':
            rows, row = [], []
            while True:
                tok = self.peek()
                if tok[1] == '}':
                    self.take()
                    break
                if tok[1] in (',', ';'):
                    self.take()
                    if tok[1] == ';':
                        rows.append(row)
                        row = []
                    continue
                row.append(self.unary())
            rows.append(row)
            return ('array', rows)
        raise SyntaxError(f'unexpected {val!r}')


# ---- values -----------------------------------------------------------------------------

EPOCH = datetime.datetime(1899, 12, 30)


def to_serial(v):
    if isinstance(v, datetime.datetime):
        return (v - EPOCH).total_seconds() / 86400
    if isinstance(v, datetime.date):
        return float((v - EPOCH.date()).days)
    if isinstance(v, datetime.time):
        return (v.hour * 3600 + v.minute * 60 + v.second) / 86400
    return v


def from_serial(n):
    return EPOCH + datetime.timedelta(days=float(n))


def is_number(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)



def num(v):
    if isinstance(v, Range):
        v = scalar(v)
    if isinstance(v, XLError):
        raise v
    if v is None:
        return 0.0
    if isinstance(v, bool):
        return 1.0 if v else 0.0
    v = to_serial(v)
    if is_number(v):
        return float(v)
    if isinstance(v, str):
        s = v.strip().replace(',', '')
        try:
            return float(s[:-1]) / 100 if s.endswith('%') else float(s)
        except ValueError:
            raise XLError(VALUE, f'{v!r} is not a number')
    raise XLError(VALUE)


def text(v):
    if isinstance(v, Range):
        v = scalar(v)
    if isinstance(v, XLError):
        raise v
    if v is None:
        return ''
    if isinstance(v, bool):
        return 'TRUE' if v else 'FALSE'
    v = to_serial(v)
    if is_number(v):
        v = float(v)
        return str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    return str(v)


def truth(v):
    if isinstance(v, Range):
        v = scalar(v)
    if isinstance(v, XLError):
        raise v
    if isinstance(v, str):
        if v.upper() in ('TRUE', 'FALSE'):
            return v.upper() == 'TRUE'
        raise XLError(VALUE)
    return bool(num(v))


def scalar(v):
    """A range used where one value is wanted: its only cell (implicit intersection is not modelled)."""
    if isinstance(v, Range):
        if v.shape == (1, 1):
            return v.rows[0][0]
        raise XLError(VALUE, 'a range where one value was wanted')
    if isinstance(v, list):
        return v[0][0] if v and v[0] else None
    return v


def cells_of(a):
    if isinstance(a, Range):
        return a.flat()
    if isinstance(a, list):
        return [x for row in a for x in row]
    return [a]


def values(args):
    """Numbers for SUM-like functions: ranges give their numbers; direct arguments are coerced."""
    out = []
    for a in args:
        if isinstance(a, (Range, list)):
            for v in cells_of(a):
                if isinstance(v, XLError):
                    raise v
                v = to_serial(v)
                if is_number(v):
                    out.append(float(v))
        elif a is not None:
            out.append(num(a))
    return out


def grid(v):
    if isinstance(v, Range):
        return v.rows
    if isinstance(v, list):
        return v
    return [[v]]



def compare_key(v):
    """Excel orders numbers < text < booleans; text compares without case."""
    v = to_serial(v)
    if v is None:
        return (0, 0.0)
    if isinstance(v, bool):
        return (2, v)
    if is_number(v):
        return (0, float(v))
    return (1, str(v).lower())


def compare(op, a, b):
    if isinstance(a, XLError):
        raise a
    if isinstance(b, XLError):
        raise b
    if a is None and isinstance(b, str):
        a = ''
    if b is None and isinstance(a, str):
        b = ''
    ka, kb = compare_key(a), compare_key(b)
    return {'=': ka == kb, '<>': ka != kb, '<': ka < kb, '>': ka > kb, '<=': ka <= kb, '>=': ka >= kb}[op]


def criterion(c):
    """A SUMIF/COUNTIF criterion as a test."""
    c = scalar(c)
    if isinstance(c, str):
        m = re.match(r'^(<>|>=|<=|=|<|>)?(.*)$', c, re.S)
        op, rest = m.group(1) or '=', m.group(2)
        try:
            target = float(rest.replace(',', ''))
        except ValueError:
            target = rest
        if isinstance(target, str) and op in ('=', '<>') and any(ch in target for ch in '*?'):
            pat = re.compile('^' + ''.join('.*' if ch == '*' else '.' if ch == '?' else re.escape(ch)
                                           for ch in target) + '$', re.I | re.S)
            hit = lambda v: isinstance(v, str) and bool(pat.match(v))
            return hit if op == '=' else (lambda v: not hit(v))
        if target == '':
            blank = lambda v: v is None or v == ''
            return blank if op == '=' else (lambda v: not blank(v))

        def test(v):
            if isinstance(v, XLError):
                return False
            if isinstance(target, float):
                v = to_serial(v)
                if not is_number(v):
                    return op == '<>'
            elif v is None:
                v = ''
            return compare(op, v, target)
        return test
    return lambda v: not isinstance(v, XLError) and v is not None and compare('=', v, c)


# ---- functions ----------------------------------------------------------------------------

F = {}


def fn(*names, lazy=False):
    def deco(f):
        for n in names:
            F[n] = (f, lazy)
        return f
    return deco


def _mean(v):
    if not v:
        raise XLError(DIV0)
    return sum(v) / len(v)


fn('SUM')(lambda *a: sum(values(a)))
fn('AVERAGE')(lambda *a: _mean(values(a)))
fn('MIN')(lambda *a: min(values(a), default=0.0))
fn('MAX')(lambda *a: max(values(a), default=0.0))
fn('COUNT')(lambda *a: float(sum(1 for x in a for v in cells_of(x) if is_number(to_serial(v)))))
fn('COUNTA')(lambda *a: float(sum(1 for x in a for v in cells_of(x) if v is not None and v != '')))
fn('COUNTBLANK')(lambda r: float(sum(1 for v in cells_of(r) if v is None or v == '')))
fn('PRODUCT')(lambda *a: math.prod(values(a)))



@fn('SUMPRODUCT')
def _sumproduct(*a):
    gs = [grid(x) for x in a]
    shape = (len(gs[0]), len(gs[0][0]))
    if any((len(g), len(g[0])) != shape for g in gs):
        raise XLError(VALUE, 'SUMPRODUCT ranges differ in size')
    total = 0.0
    for i in range(shape[0]):
        for j in range(shape[1]):
            p = 1.0
            for g in gs:
                v = to_serial(g[i][j])
                if isinstance(v, XLError):
                    raise v
                p *= float(v) if is_number(v) else (1.0 if v is True else 0.0)
            total += p
    return total


def _pairs(args):
    if len(args) % 2:
        raise XLError(VALUE, 'criteria come in range, criterion pairs')
    return [(args[i], criterion(args[i + 1])) for i in range(0, len(args), 2)]


def _mask(pairs):
    shape, mask = None, None
    for rng, test in pairs:
        if not isinstance(rng, Range):
            raise XLError(VALUE, 'a criteria range must be a range')
        if shape is not None and rng.shape != shape:
            raise XLError(VALUE, 'criteria ranges differ in size')
        shape = rng.shape
        hits = [test(v) for v in rng.flat()]
        mask = hits if mask is None else [m and h for m, h in zip(mask, hits)]
    return mask


def _numbers_where(rng, mask):
    out = []
    for v, m in zip(rng.flat(), mask):
        if m:
            v = to_serial(v)
            if isinstance(v, XLError):
                raise v
            if is_number(v):
                out.append(float(v))
    return out


def _like(rng, shape_of):
    """A range the size of shape_of, starting where rng starts (how Excel reads SUMIF's sum range)."""
    return Range(rng.sheet, rng.r1, rng.c1, rng.r1 + shape_of.shape[0] - 1, rng.c1 + shape_of.shape[1] - 1, rng.book)


def _where(rng, crit, other):
    target = _like(other, rng) if isinstance(other, Range) else rng
    return _numbers_where(target, _mask([(rng, criterion(crit))]))


fn('SUMIF')(lambda rng, crit, s=None: sum(_where(rng, crit, s)))
fn('AVERAGEIF')(lambda rng, crit, s=None: _mean(_where(rng, crit, s)))
fn('SUMIFS')(lambda s, *a: sum(_numbers_where(s, _mask(_pairs(a)))))
fn('AVERAGEIFS')(lambda s, *a: _mean(_numbers_where(s, _mask(_pairs(a)))))
fn('COUNTIF')(lambda rng, crit: float(sum(_mask([(rng, criterion(crit))]))))
fn('COUNTIFS')(lambda *a: float(sum(_mask(_pairs(a)))))
fn('MAXIFS', '_XLFN.MAXIFS')(lambda s, *a: max(_numbers_where(s, _mask(_pairs(a))), default=0.0))
fn('MINIFS', '_XLFN.MINIFS')(lambda s, *a: min(_numbers_where(s, _mask(_pairs(a))), default=0.0))



@fn('IF', lazy=True)
def _if(ev, cond, yes=('lit', True), no=('lit', False)):
    return ev(yes) if truth(ev(cond)) else ev(no)


def _try(ev, node):
    """A value, or the error it raises, as a value."""
    try:
        return scalar(ev(node))
    except XLError as e:
        return e


@fn('IFERROR', lazy=True)
def _iferror(ev, val, alt):
    v = _try(ev, val)
    return ev(alt) if isinstance(v, XLError) else v


@fn('IFNA', '_XLFN.IFNA', lazy=True)
def _ifna(ev, val, alt):
    v = _try(ev, val)
    if isinstance(v, XLError):
        if v.code == NA:
            return ev(alt)
        raise v
    return v


@fn('IFS', '_XLFN.IFS', lazy=True)
def _ifs(ev, *a):
    for i in range(0, len(a) - 1, 2):
        if truth(ev(a[i])):
            return ev(a[i + 1])
    raise XLError(NA, 'no IFS condition was true')


@fn('SWITCH', '_XLFN.SWITCH', lazy=True)
def _switch(ev, expr, *a):
    v = scalar(ev(expr))
    for i in range(0, len(a) - 1, 2):
        if compare('=', v, scalar(ev(a[i]))):
            return ev(a[i + 1])
    if len(a) % 2:
        return ev(a[-1])
    raise XLError(NA, 'no SWITCH case matched')


fn('ISERROR', 'ISERR', lazy=True)(lambda ev, v: isinstance(_try(ev, v), XLError))
fn('ISNA', lazy=True)(lambda ev, v: _try(ev, v) == XLError(NA))
fn('AND')(lambda *a: all(truth(v) for x in a for v in cells_of(x) if v is not None))
fn('OR')(lambda *a: any(truth(v) for x in a for v in cells_of(x) if v is not None))
fn('NOT')(lambda v: not truth(v))
fn('ISBLANK')(lambda v: scalar(v) is None)
fn('ISNUMBER')(lambda v: is_number(to_serial(scalar(v))))
fn('ISTEXT')(lambda v: isinstance(scalar(v), str))


def _round(x, digits, mode):
    x, d = num(x), int(num(digits))
    f = 10.0 ** d
    a = abs(x) * f
    if mode == 'up':
        r = math.ceil(a - 1e-9)
    elif mode == 'down':
        r = math.floor(a + 1e-9)
    else:
        r = math.floor(a + 0.5 + 1e-9)   # half away from zero
    return math.copysign(r / f, x)


def _pow(a, b):
    try:
        r = a ** b
    except ZeroDivisionError:
        raise XLError(DIV0)
    if isinstance(r, complex):
        raise XLError(NUM)
    return float(r)


def _positive(f, strict=True):
    def g(x, *rest):
        x = num(x)
        if x < 0 or (strict and x == 0):
            raise XLError(NUM)
        return f(x, *rest)
    return g


def _mod(a, b):
    a, b = num(a), num(b)
    if b == 0:
        raise XLError(DIV0)
    return a - b * math.floor(a / b)


def _step(x, s, op):
    x, s = num(x), num(s)
    return 0.0 if s == 0 else op(x / s) * s



def _median(*a):
    v = sorted(values(a))
    if not v:
        raise XLError(NUM)
    n = len(v)
    return v[n // 2] if n % 2 else (v[n // 2 - 1] + v[n // 2]) / 2


def _kth(r, k, reverse):
    v = sorted(values([r]), reverse=reverse)
    k = int(num(k))
    if not 1 <= k <= len(v):
        raise XLError(NUM)
    return v[k - 1]


def _rank(x, r, order=0.0):
    x, v = num(x), values([r])
    if x not in v:
        raise XLError(NA)
    return float(1 + sum(1 for y in v if (y < x if num(order) else y > x)))


def _stdev(a, sample):
    v = values(a)
    n = len(v) - (1 if sample else 0)
    if n <= 0:
        raise XLError(DIV0)
    m = sum(v) / len(v)
    return math.sqrt(sum((x - m) ** 2 for x in v) / n)


fn('ROUND')(lambda x, d=0.0: _round(x, d, 'near'))
fn('ROUNDUP')(lambda x, d=0.0: _round(x, d, 'up'))
fn('ROUNDDOWN', 'TRUNC')(lambda x, d=0.0: _round(x, d, 'down'))
fn('INT')(lambda x: float(math.floor(num(x))))
fn('ABS')(lambda x: abs(num(x)))
fn('SIGN')(lambda x: float((num(x) > 0) - (num(x) < 0)))
fn('MOD')(_mod)
fn('POWER')(lambda a, b: _pow(num(a), num(b)))
fn('SQRT')(_positive(math.sqrt, strict=False))
fn('EXP')(lambda a: math.exp(num(a)))
fn('LN')(_positive(math.log))
fn('LOG10')(_positive(math.log10))
fn('LOG')(_positive(lambda x, b=10.0: math.log(x, num(b))))
fn('PI')(lambda: math.pi)
fn('CEILING', 'CEILING.MATH', '_XLFN.CEILING.MATH')(lambda x, s=1.0: _step(x, s, math.ceil))
fn('FLOOR', 'FLOOR.MATH', '_XLFN.FLOOR.MATH')(lambda x, s=1.0: _step(x, s, math.floor))
fn('MEDIAN')(_median)
fn('LARGE')(lambda r, k: _kth(r, k, True))
fn('SMALL')(lambda r, k: _kth(r, k, False))
fn('RANK', 'RANK.EQ', '_XLFN.RANK.EQ')(_rank)
fn('STDEV', 'STDEV.S', '_XLFN.STDEV.S')(lambda *a: _stdev(a, True))
fn('STDEVP', 'STDEV.P', '_XLFN.STDEV.P')(lambda *a: _stdev(a, False))


# lookups
def _lookup_index(needle, items, mode):
    needle = scalar(needle)
    if isinstance(needle, XLError):
        raise needle
    if mode == 0:
        if isinstance(needle, str) and any(c in needle for c in '*?'):
            test = criterion(needle)
        else:
            test = lambda v: v is not None and compare('=', v, needle)
        for i, v in enumerate(items):
            if not isinstance(v, XLError) and test(v):
                return i
        raise XLError(NA, f'{needle!r} not found')
    best = None
    for i, v in enumerate(items):
        if v is None or isinstance(v, XLError) or compare_key(v)[0] != compare_key(needle)[0]:
            continue
        if (mode == 1 and compare('<=', v, needle)) or (mode == -1 and compare('>=', v, needle)):
            best = i
        else:
            break
    if best is None:
        raise XLError(NA, f'{needle!r} not found')
    return best



@fn('MATCH')
def _match(needle, rng, mode=1.0):
    return float(_lookup_index(needle, cells_of(rng), int(num(mode))) + 1)


@fn('INDEX')
def _index(rng, row=0.0, col=None):
    g = grid(rng)
    r = int(num(row))
    c = int(num(col)) if col is not None else 0
    if len(g) == 1 and col is None:
        r, c = 1, r
    elif len(g[0]) == 1 and col is None:
        c = 1
    if r < 0 or c < 0 or r > len(g) or c > len(g[0]):
        raise XLError(REF, 'INDEX outside its range')
    if r == 0 or c == 0:
        raise NotComputed('INDEX of a whole row or column')
    return g[r - 1][c - 1]


def _exact(approx):
    return approx is not None and not truth(approx)


@fn('VLOOKUP')
def _vlookup(needle, rng, col, approx=True):
    g, c = grid(rng), int(num(col))
    if not 1 <= c <= len(g[0]):
        raise XLError(REF, 'VLOOKUP column outside its table')
    return g[_lookup_index(needle, [row[0] for row in g], 0 if _exact(approx) else 1)][c - 1]


@fn('HLOOKUP')
def _hlookup(needle, rng, row, approx=True):
    g, r = grid(rng), int(num(row))
    if not 1 <= r <= len(g):
        raise XLError(REF, 'HLOOKUP row outside its table')
    return g[r - 1][_lookup_index(needle, g[0], 0 if _exact(approx) else 1)]


@fn('CHOOSE')
def _choose(i, *a):
    i = int(num(i))
    if not 1 <= i <= len(a):
        raise XLError(VALUE)
    return a[i - 1]


fn('ROWS')(lambda r: float(len(grid(r))))
fn('COLUMNS')(lambda r: float(len(grid(r)[0])))


# text
def _substitute(s, old, new, which=None):
    s, old, new = text(s), text(old), text(new)
    if which is None:
        return s.replace(old, new)
    idx = -1
    for _ in range(int(num(which))):
        idx = s.find(old, idx + 1)
        if idx < 0:
            return s
    return s[:idx] + new + s[idx + len(old):]


def _find(needle, hay, start=1.0, fold=False):
    h, n = text(hay), text(needle)
    if fold:
        h, n = h.lower(), n.lower()
    i = h.find(n, int(num(start)) - 1)
    if i < 0:
        raise XLError(VALUE, f'{text(needle)!r} not found')
    return float(i + 1)


def _mid(s, start, n):
    start = int(num(start))
    if start < 1:
        raise XLError(VALUE)
    return text(s)[start - 1:start - 1 + int(num(n))]


def _right(s, n=1.0):
    s, n = text(s), int(num(n))
    return s[len(s) - n:] if n else ''


def _textjoin(sep, skip, *a):
    items = [text(v) for x in a for v in cells_of(x)]
    if truth(skip):
        items = [s for s in items if s != '']
    return text(sep).join(items)


@fn('TEXT')
def _text(v, fmt):
    f = text(fmt).replace('"', '')
    m = re.fullmatch(r'([$€£]?)(#,##)?0(\.0+)?(%?)', f)
    if not m:
        raise NotComputed(f'TEXT with format {f!r}')
    cur, comma, dec, pct = m.groups()
    x = num(v) * (100 if pct else 1)
    digits = len(dec) - 1 if dec else 0
    return cur + (f'{x:,.{digits}f}' if comma else f'{x:.{digits}f}') + pct


fn('CONCATENATE', 'CONCAT', '_XLFN.CONCAT')(lambda *a: ''.join(text(v) for x in a for v in cells_of(x)))
fn('TEXTJOIN', '_XLFN.TEXTJOIN')(_textjoin)
fn('LEFT')(lambda s, n=1.0: text(s)[:int(num(n))])
fn('RIGHT')(_right)
fn('MID')(_mid)
fn('LEN')(lambda s: float(len(text(s))))
fn('UPPER')(lambda s: text(s).upper())
fn('LOWER')(lambda s: text(s).lower())
fn('PROPER')(lambda s: text(s).title())
fn('TRIM')(lambda s: re.sub(' +', ' ', text(s).strip(' ')))
fn('SUBSTITUTE')(_substitute)
fn('REPT')(lambda s, n: text(s) * int(num(n)))
fn('FIND')(lambda n, h, s=1.0: _find(n, h, s))
fn('SEARCH')(lambda n, h, s=1.0: _find(n, h, s, fold=True))
fn('VALUE')(lambda s: num(s))
fn('EXACT')(lambda a, b: text(a) == text(b))



# dates
def _ym(y, m):
    y += (m - 1) // 12
    return y, (m - 1) % 12 + 1


@fn('DATE')
def _date(y, m, d):
    y, m = _ym(int(num(y)), int(num(m)))
    return to_serial(datetime.datetime(y, m, 1)) + int(num(d)) - 1


def _months(v, months, end):
    d = from_serial(num(v))
    y, m = _ym(d.year, d.month + int(num(months)))
    last = calendar.monthrange(y, m)[1]
    return to_serial(datetime.datetime(y, m, last if end else min(d.day, last)))


@fn('WEEKDAY')
def _weekday(v, kind=1.0):
    wd = from_serial(num(v)).isoweekday() % 7 + 1   # Sunday is 1
    k = int(num(kind))
    return float((wd - 2) % 7 + 1 if k == 2 else (wd - 2) % 7 if k == 3 else wd)


fn('YEAR')(lambda v: float(from_serial(num(v)).year))
fn('MONTH')(lambda v: float(from_serial(num(v)).month))
fn('DAY')(lambda v: float(from_serial(num(v)).day))
fn('EDATE')(lambda v, m: _months(v, m, False))
fn('EOMONTH')(lambda v, m: _months(v, m, True))


# finance (Excel's sign convention: money paid out is negative)
@fn('PMT')
def _pmt(rate, n, pv, fv=0.0, when=0.0):
    rate, n, pv, fv, when = map(num, (rate, n, pv, fv, when))
    if rate == 0:
        return -(pv + fv) / n
    f = (1 + rate) ** n
    return -(rate * (pv * f + fv)) / ((1 + rate * when) * (f - 1))


@fn('FV')
def _fv(rate, n, pmt, pv=0.0, when=0.0):
    rate, n, pmt, pv, when = map(num, (rate, n, pmt, pv, when))
    if rate == 0:
        return -(pv + pmt * n)
    f = (1 + rate) ** n
    return -(pv * f + pmt * (1 + rate * when) * (f - 1) / rate)


@fn('PV')
def _pv(rate, n, pmt, fv=0.0, when=0.0):
    rate, n, pmt, fv, when = map(num, (rate, n, pmt, fv, when))
    if rate == 0:
        return -(fv + pmt * n)
    f = (1 + rate) ** n
    return -(fv + pmt * (1 + rate * when) * (f - 1) / rate) / f


@fn('NPV')
def _npv(rate, *a):
    rate = num(rate)
    return sum(v / (1 + rate) ** (i + 1) for i, v in enumerate(values(a)))


@fn('IRR')
def _irr(rng, guess=0.1):
    cash, r = values([rng]), num(guess)
    for _ in range(100):
        f = sum(c / (1 + r) ** i for i, c in enumerate(cash))
        d = sum(-i * c / (1 + r) ** (i + 1) for i, c in enumerate(cash))
        if d == 0:
            break
        step = f / d
        r -= step
        if abs(step) < 1e-10:
            return r
    raise XLError(NUM, 'IRR did not converge')



# ---- the workbook ----------------------------------------------------------------------

REF_PARTS = re.compile(r"^(?:(?P<sheet>'(?:[^']|'')+'|[^!]+)!)?(?P<a>[^:]+)(?::(?P<b>.+))?$")


class Book:
    def __init__(self, path):
        self.path = path
        self.wb = load_workbook(path)
        self.memo, self.stack, self.unknown, self.names = {}, [], {}, {}
        dn = self.wb.defined_names
        items = dn.items() if hasattr(dn, 'items') else ((d.name, d) for d in dn.definedName)
        for name, d in items:
            self.names[name.upper()] = d.attr_text
        for ws in self.wb.worksheets:
            for name, d in getattr(ws, 'defined_names', {}).items():
                self.names.setdefault(name.upper(), d.attr_text)

    def sheet_title(self, name, current):
        if name is None:
            return current
        if name.startswith("'"):
            name = name[1:-1].replace("''", "'")
        for ws in self.wb.worksheets:
            if ws.title.lower() == name.lower():
                return ws.title
        raise XLError(REF, f'no sheet named {name!r}')

    def ref(self, s, current):
        m = REF_PARTS.match(s)
        sheet = self.sheet_title(m.group('sheet'), current)
        a, b = m.group('a').replace('$', ''), (m.group('b') or '').replace('$', '')
        ws = self.wb[sheet]
        if a.isalpha() and b.isalpha():      # A:C
            return Range(sheet, 1, column_index_from_string(a), max(ws.max_row, 1), column_index_from_string(b), self)
        if a.isdigit() and b.isdigit():      # 2:5
            return Range(sheet, int(a), 1, int(b), max(ws.max_column, 1), self)
        c1, r1, c2, r2 = range_boundaries(f'{a}:{b}' if b else a)
        return Range(sheet, r1, c1, r2, c2, self)

    @staticmethod
    def formula_of(v):
        if isinstance(v, str) and v.startswith('=') and len(v) > 1:
            return v[1:]
        t = getattr(v, 'text', None)     # an ArrayFormula
        if isinstance(t, str):
            return t[1:] if t.startswith('=') else t
        if v is not None and type(v).__name__ == 'DataTableFormula':
            raise NotComputed('a data table')
        return None

    def value(self, sheet, r, c):
        key = (sheet, r, c)
        if key in self.memo:
            return self.memo[key]
        v = self.wb[sheet].cell(row=r, column=c).value
        formula = self.formula_of(v)
        if formula is None:
            if isinstance(v, str) and v in ERRORS:
                v = XLError(v)
            elif is_number(v):
                v = float(v)
            self.memo[key] = v
            return v
        if key in self.stack:
            path = ' -> '.join(f'{s}!{get_column_letter(cc)}{rr}' for s, rr, cc in self.stack + [key])
            raise XLError('#CIRC', 'circular reference: ' + path)
        self.stack.append(key)
        try:
            result = scalar(self.ev(Parser(tokenize(formula)).parse(), sheet))
        except XLError as e:
            result = e
        except RecursionError:
            result = XLError('#CIRC', 'the formulas nest too deep to follow')
        finally:
            self.stack.pop()
        if result is None:
            result = 0.0   # a formula pointing at a blank cell shows 0
        self.memo[key] = result
        return result

    def ev(self, node, sheet):
        kind = node[0]
        if kind == 'lit':
            if isinstance(node[1], XLError):
                raise node[1]
            return node[1]
        if kind == 'ref':
            return self.ref(node[1], sheet)
        if kind == 'name':
            target = self.names.get(node[1].upper())
            if target is None:
                raise XLError(NAME, f'unknown name {node[1]!r}')
            return self.ev(Parser(tokenize(target)).parse(), sheet)
        if kind == 'array':
            return [[self.ev(x, sheet) for x in row] for row in node[1]]
        if kind == 'neg':
            return -num(self.ev(node[1], sheet))
        if kind == 'pct':
            return num(self.ev(node[1], sheet)) / 100
        if kind == 'bin':
            op = node[1]
            a, b = scalar(self.ev(node[2], sheet)), scalar(self.ev(node[3], sheet))
            if op == '&':
                return text(a) + text(b)
            if op in ('=', '<>', '<', '>', '<=', '>='):
                return compare(op, a, b)
            x, y = num(a), num(b)
            if op == '/':
                if y == 0:
                    raise XLError(DIV0, 'division by zero')
                return x / y
            return {'+': lambda: x + y, '-': lambda: x - y, '*': lambda: x * y, '^': lambda: _pow(x, y)}[op]()
        if kind == 'call':
            name, args = node[1], node[2]
            if name not in F:
                self.unknown[name] = self.unknown.get(name, 0) + 1
                raise NotComputed(name)
            f, lazy = F[name]
            try:
                if lazy:
                    return f(lambda n: self.ev(n, sheet), *args)
                return f(*[self.ev(a, sheet) for a in args])
            except TypeError as e:
                raise XLError(VALUE, f'{name}: wrong number of arguments ({e})')
            except ZeroDivisionError:
                raise XLError(DIV0)
            except (OverflowError, ValueError):
                raise XLError(NUM)
        raise SyntaxError(f'cannot evaluate {node!r}')


def where_from(book, sheet, formula):
    """The first referenced cell holding an error: where a formula's error comes from."""
    try:
        tokens = tokenize(formula)
    except SyntaxError:
        return None
    for kind, val in tokens:
        if kind != 'ref':
            continue
        try:
            rng = book.ref(val, sheet)
        except XLError:
            return f'{val} (no such sheet)'
        for r in range(rng.r1, min(rng.r2, rng.r1 + 5000) + 1):
            for c in range(rng.c1, rng.c2 + 1):
                if isinstance(book.memo.get((rng.sheet, r, c)), XLError):
                    return f'{rng.sheet}!{get_column_letter(c)}{r}'
    return None


def show(v):
    if isinstance(v, XLError):
        return v.code
    if isinstance(v, float):
        return int(v) if v.is_integer() and abs(v) < 1e15 else round(v, 10)
    if isinstance(v, (datetime.date, datetime.datetime, datetime.time)):
        return v.isoformat()
    return v



def run(path, want_cells=()):
    book = Book(path)
    report = {'file': path, 'formulas': 0, 'computed': 0, 'errors': [], 'not_computed': [], 'results': []}
    for ws in book.wb.worksheets:
        for row in ws.iter_rows():
            for cell in row:
                where = f'{ws.title}!{cell.coordinate}'
                try:
                    formula = Book.formula_of(cell.value)
                except NotComputed as e:
                    report['formulas'] += 1
                    report['not_computed'].append({'cell': where, 'why': str(e)})
                    continue
                if formula is None:
                    continue
                report['formulas'] += 1
                try:
                    v = book.value(ws.title, cell.row, cell.column)
                except NotComputed as e:
                    report['not_computed'].append({'cell': where, 'formula': '=' + formula, 'why': f'uses {e}'})
                    continue
                except SyntaxError as e:
                    report['errors'].append({'cell': where, 'formula': '=' + formula, 'error': '#PARSE', 'why': str(e)})
                    continue
                report['computed'] += 1
                report['results'].append((where, '=' + formula, v))
                if isinstance(v, XLError):
                    item = {'cell': where, 'formula': '=' + formula, 'error': v.code}
                    src = where_from(book, ws.title, formula)
                    if src:
                        item['from'] = src
                    if v.why:
                        item['why'] = v.why
                    report['errors'].append(item)
    report['unknown_functions'] = dict(sorted(book.unknown.items()))
    report['cells'] = {}
    first = book.wb.worksheets[0].title
    for spec in want_cells:
        try:
            rng = book.ref(spec, first)
            report['cells'][spec] = [[show(book.value(rng.sheet, r, c)) for c in range(rng.c1, rng.c2 + 1)]
                                     for r in range(rng.r1, rng.r2 + 1)]
        except (XLError, NotComputed, SyntaxError) as e:
            report['cells'][spec] = f'cannot compute: {e}'
    return book, report


# ---- storing results ----------------------------------------------------------------------

NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
RNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
PKG_RNS = 'http://schemas.openxmlformats.org/package/2006/relationships'


def _store(c, v):
    for old in c.findall(f'{{{NS}}}v') + c.findall(f'{{{NS}}}is'):
        c.remove(old)
    if v is None:
        return
    ve = c.makeelement(f'{{{NS}}}v', {})
    c.append(ve)
    if isinstance(v, XLError):
        c.set('t', 'e')
        ve.text = v.code if v.code in ERRORS else '#VALUE!'
    elif isinstance(v, bool):
        c.set('t', 'b')
        ve.text = '1' if v else '0'
    elif is_number(v) or isinstance(v, (datetime.date, datetime.time)):
        c.attrib.pop('t', None)
        v = float(to_serial(v))
        ve.text = str(int(v)) if v.is_integer() and abs(v) < 1e15 else repr(v)
    else:
        c.set('t', 'str')
        ve.text = text(v)



def write_values(src, dst, report):
    """Copy src to dst with each computed formula's result as its cached value (<v>), and
    Excel asked to recalculate everything when it opens the file."""
    from lxml import etree
    results = {}
    for where, _f, v in report['results']:
        sheet, coord = where.rsplit('!', 1)
        results.setdefault(sheet, {})[coord] = v
    with zipfile.ZipFile(src) as z:
        names = z.namelist()
        wb = etree.fromstring(z.read('xl/workbook.xml'))
        rels = etree.fromstring(z.read('xl/_rels/workbook.xml.rels'))
        targets = {r.get('Id'): r.get('Target') for r in rels.findall(f'{{{PKG_RNS}}}Relationship')}
        sheet_parts = {}
        for s in wb.iter(f'{{{NS}}}sheet'):
            t = targets.get(s.get(f'{{{RNS}}}id'), '')
            part = t.lstrip('/') if t.startswith('/') else posixpath.normpath(posixpath.join('xl', t))
            sheet_parts[part] = s.get('name')
        calc = wb.find(f'{{{NS}}}calcPr')
        if calc is None:
            # calcPr goes after the sheets and defined names (schema order).
            calc = wb.makeelement(f'{{{NS}}}calcPr', {})
            anchor = wb.find(f'{{{NS}}}definedNames')
            if anchor is None:
                anchor = wb.find(f'{{{NS}}}sheets')
            anchor.addnext(calc)
        calc.set('fullCalcOnLoad', '1')
        out = {}
        for n in names:
            data = z.read(n)
            if n == 'xl/workbook.xml':
                data = etree.tostring(wb, xml_declaration=True, encoding='UTF-8', standalone=True)
            elif sheet_parts.get(n) in results:
                vals = results[sheet_parts[n]]
                root = etree.fromstring(data)
                for c in root.iter(f'{{{NS}}}c'):
                    if c.find(f'{{{NS}}}f') is not None and c.get('r') in vals:
                        _store(c, vals[c.get('r')])
                data = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            out[n] = data
    with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as z:
        for n in names:
            z.writestr(n, out[n])


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    path, args = argv[0], argv[1:]
    cells = []
    if '--cells' in args:
        i = args.index('--cells') + 1
        while i < len(args) and not args[i].startswith('--'):
            cells.append(args[i])
            i += 1
    _book, report = run(path, cells)
    dst = args[args.index('--write') + 1] if '--write' in args else None
    if dst:
        write_values(path, dst, report)
    if '--json' in args:
        print(json.dumps({
            'status': 'errors_found' if report['errors'] else 'success',
            'formulas': report['formulas'], 'computed': report['computed'],
            'errors': report['errors'], 'not_computed': report['not_computed'][:100],
            'unknown_functions': report['unknown_functions'], 'cells': report['cells'],
        }, indent=2, default=str))
        return 1 if report['errors'] else 0
    print(f'{path}: {report["formulas"]} formula(s), {report["computed"]} computed, '
          f'{len(report["errors"])} with errors, {len(report["not_computed"])} not computed')
    for e in report['errors'][:200]:
        extra = ''.join(f'  [{k}: {e[k]}]' for k in ('from', 'why') if k in e)
        print(f'  ERROR {e["cell"]}: {e["error"]}  {e["formula"]}{extra}')
    if len(report['errors']) > 200:
        print(f'  ... and {len(report["errors"]) - 200} more')
    if report['unknown_functions']:
        print('  not computed, functions this checker lacks (check those cells another way): '
              + ', '.join(f'{k} ({v})' for k, v in report['unknown_functions'].items()))
    for n in report['not_computed']:
        if 'formula' not in n:
            print(f'  not computed {n["cell"]}: {n["why"]}')
    if '--values' in args:
        for where, f, v in report['results']:
            print(f'  {where} {f} -> {show(v)}')
    for spec, rows in report['cells'].items():
        print(f'  {spec}:')
        for r in ([rows] if isinstance(rows, str) else rows):
            print('    ' + (r if isinstance(r, str) else '\t'.join('' if x is None else str(x) for x in r)))
    if dst:
        print(f'wrote {dst}: the computed results are stored; Excel recalculates when it opens it')
    return 1 if report['errors'] else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
