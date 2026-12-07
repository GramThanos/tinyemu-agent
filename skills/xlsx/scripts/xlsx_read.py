# SPDX-License-Identifier: GPL-3.0-or-later
"""xlsx_read.py: what is in a workbook, with cell coordinates, to read it or plan edits.

    python xlsx_read.py FILE.xlsx [--sheet NAME] [--range A1:H40] [--formulas] [--max-rows N]

For each sheet: its size, frozen panes, merged ranges, tables, data validations and
charts, then a grid of its cells under their column letters and row numbers. Values
are what the file stores; --formulas shows each formula with the value saved with it
("=SUM(B2:B9) -> 1200", or "-> ?" when the file holds none, as after openpyxl wrote it:
run xlsx_check.py to compute them). Long text is cut at 40 characters.
Reads .xlsx, .xlsm, .xltx and .xltm; for .csv use pandas.
"""

import sys

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter, range_boundaries

CUT = 40


def fmt(v):
    if v is None:
        return ''
    if isinstance(v, float):
        v = int(v) if v.is_integer() and abs(v) < 1e15 else round(v, 6)
    s = str(v).replace('\n', '\\n').replace('|', '\\|')
    return s if len(s) <= CUT else s[:CUT - 1] + '…'


def formula_text(v):
    if isinstance(v, str) and v.startswith('='):
        return v
    t = getattr(v, 'text', None)
    return t if isinstance(t, str) else None


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    path, args = argv[0], argv[1:]

    def opt(name, default=None):
        return args[args.index(name) + 1] if name in args else default

    only, want, max_rows = opt('--sheet'), opt('--range'), int(opt('--max-rows', '200'))
    show_f = '--formulas' in args
    keep_vba = path.lower().endswith(('.xlsm', '.xltm'))
    wb_f = load_workbook(path, keep_vba=keep_vba)
    wb_v = load_workbook(path, data_only=True, keep_vba=keep_vba)
    print(f'{path}: sheets {", ".join(repr(ws.title) for ws in wb_f.worksheets)}')
    names = list(wb_f.defined_names.keys()) if hasattr(wb_f.defined_names, 'keys') else []
    if names:
        print('defined names: ' + ', '.join(f'{n} = {wb_f.defined_names[n].attr_text}' for n in names))
    for ws in wb_f.worksheets:
        if only and ws.title != only:
            continue
        wv = wb_v[ws.title]
        print(f'\n## {ws.title}  ({ws.dimensions}, {ws.max_row} rows x {ws.max_column} columns'
              f'{", hidden" if ws.sheet_state != "visible" else ""})')
        if ws.freeze_panes:
            print(f'frozen at {ws.freeze_panes}')
        if ws.merged_cells.ranges:
            print('merged: ' + ', '.join(str(r) for r in ws.merged_cells.ranges))
        for t in ws.tables.values():
            print(f'table {t.displayName}: {t.ref}')
        for dv in ws.data_validations.dataValidation:
            print(f'validation {dv.sqref}: {dv.type} {dv.formula1 or ""}')
        for ch in getattr(ws, '_charts', []):
            print(f'chart: {type(ch).__name__}')
        if ws.max_row == 1 and ws.max_column == 1 and ws['A1'].value is None:
            print('(empty)')
            continue
        if want:
            c1, r1, c2, r2 = range_boundaries(want)
        else:
            c1, r1, c2, r2 = 1, 1, ws.max_column, min(ws.max_row, max_rows)
        cols = range(c1, c2 + 1)
        print('| row | ' + ' | '.join(get_column_letter(c) for c in cols) + ' |')
        print('|---|' + '---|' * len(cols))
        for r in range(r1, r2 + 1):
            cells = []
            for c in cols:
                v = ws.cell(row=r, column=c).value
                f = formula_text(v)
                if f is not None:
                    cached = wv.cell(row=r, column=c).value
                    cells.append(f'{fmt(f)} -> {"?" if cached is None else fmt(cached)}' if show_f
                                 else ('?' if cached is None else fmt(cached)))
                else:
                    cells.append(fmt(v))
            if any(cells):
                print(f'| {r} | ' + ' | '.join(cells) + ' |')
        if not want and ws.max_row > max_rows:
            print(f'... {ws.max_row - max_rows} more rows (--max-rows or --range to see them)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
