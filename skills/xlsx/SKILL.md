---
name: xlsx
description: "Create, read, edit and check Excel workbooks (.xlsx, .xlsm, .xltx) and turn CSV or TSV data into them, with Python (openpyxl, pandas, XlsxWriter): formulas, formatting, number formats, charts, tables, validation, financial models; reading a workbook's cells and formulas; computing and checking formulas without Excel. Use it whenever a spreadsheet file is the input or the deliverable. Not for Word documents, slides or PDFs."
---

# Excel workbooks (.xlsx)

| Task | Tool |
|---|---|
| Create or edit with formulas and formatting | `openpyxl` |
| Data in and out in bulk; CSV/TSV | `pandas` (`read_csv`, `read_excel`, `to_excel`) |
| A big new workbook, or charts openpyxl can't make | `xlsxwriter` (writes only; it can't open a file) |
| See what a workbook holds, by cell | `python /agent/skills/xlsx/scripts/xlsx_read.py FILE [--formulas] [--sheet S] [--range A1:H40]` |
| Compute and check the formulas | `python /agent/skills/xlsx/scripts/xlsx_check.py FILE [--values] [--write OUT]` |
| Package check | `python /agent/skills/xlsx/scripts/ooxml.py check FILE` |

## Where this runs

In the **bash.js** environment, `python` is Pyodide with openpyxl 3.1, XlsxWriter,
pandas, numpy and lxml; importing matplotlib loads it. The first `python` after the
page loads takes a while. There is **no pip, no LibreOffice and no Excel**, so nothing
can recalculate a workbook the way Excel does. `xlsx_check.py` computes the formulas
itself, and Excel recalculates them when it opens the file. In a **VM**, check
`python3 -c "import openpyxl"` first. If that fails, suggest the bash.js environment.

Write each workbook's script to a file and run it with `python`, so you can fix it and
run it again. Put the outputs in `/workspace`.

## Every workbook you deliver

- **Formulas, not pasted results.** Write `ws['B10'] = '=SUM(B2:B9)'`, not a number you
  computed in Python, so the sheet still works when its inputs change. Compute in
  Python only what the sheet must not recalculate.
- **Zero formula errors.** Run `xlsx_check.py` and fix every error it reports. An error
  you think was there before you: open the original and look at the same cell. An
  inherited error looks the same as one you made.
- **Check results, not just errors.** A clean run means the formulas evaluate, not that
  they're right. Before you fill a block, write two or three formulas and compare
  their results (`--values`, or `--cells B10:D12`) with what you expect. An off-by-one
  range gives no error.
- **Store the results** with `xlsx_check.py out.xlsx --write out.xlsx` (it may write
  over its input) when anyone or anything will read the file before Excel recalculates
  it: pandas, a preview, Google Sheets' import, or a person opening it on a phone.
  openpyxl saves formulas without results, so those all show blanks. The file also asks
  Excel to recalculate on open.
- **Follow the user's spec literally:** their sheet names, headers, layout and formulas.
- **Say where every number comes from.** Put a note beside a hard-coded input or an
  assumption, or a cell comment, with the source if there is one. Mark numbers the user
  gave as such.
- **Match an existing file's conventions** when editing: its fonts, colours, number
  formats and where inputs go. They override everything here. Write only to its input
  cells, and leave its formulas alone.

## Writing with openpyxl

```python
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side
from openpyxl.utils import get_column_letter

wb = Workbook()
ws = wb.active
ws.title = 'Revenue'
ws.append(['Region', 'Q1', 'Q2', 'Total'])
for row in [('North', 120, 135), ('South', 90, 110)]:
    ws.append(row)
for r in range(2, ws.max_row + 1):
    ws[f'D{r}'] = f'=SUM(B{r}:C{r})'
last = ws.max_row
ws[f'A{last + 1}'] = 'Total'
for col in 'BCD':
    ws[f'{col}{last + 1}'] = f'=SUM({col}2:{col}{last})'

bold = Font(name='Arial', bold=True)
for cell in ws[1]:
    cell.font = bold
    cell.fill = PatternFill('solid', fgColor='D9E2F3')
for row in ws.iter_rows(min_row=2, min_col=2):
    for cell in row:
        cell.number_format = '#,##0;(#,##0);-'
ws.freeze_panes = 'A2'
for i, width in enumerate([18, 12, 12, 12], start=1):
    ws.column_dimensions[get_column_letter(i)].width = width
wb.save('/workspace/revenue.xlsx')
```

Then:

```bash
python /agent/skills/xlsx/scripts/xlsx_check.py /workspace/revenue.xlsx --values --write /workspace/revenue.xlsx
```

### openpyxl pitfalls

- **Reading formulas and their values takes two loads.** `load_workbook(p)` gives
  formula strings. `load_workbook(p, data_only=True)` gives the values the file last
  stored, and no formulas.
- **Never save a workbook loaded with `data_only=True`.** It has no formulas left, so
  saving it replaces every formula with its last value, for good.
- **A file openpyxl just wrote has no stored values.** `data_only=True` and pandas read
  every formula as `None`, until `xlsx_check.py --write` stores the results.
- **Merged cells:** write to the top-left cell only. The other cells of the range are
  read-only `MergedCell`s.
- **`.xlsm` loses its macros** unless you load it with `keep_vba=True` and save it
  under an `.xlsm` name.
- **Quote sheet names with spaces or symbols** in references: `='Inputs 2026'!B5`.
  Unquoted, it is an error.
- **Saving a workbook drops what openpyxl doesn't model:** shapes, text boxes, slicers,
  some charts and conditional-format extensions. Before editing an uploaded file, look
  for them: `python ooxml.py unpack in.xlsx /tmp/x`, then
  `ls /tmp/x/xl/drawings /tmp/x/xl/slicers`. If the file has them, tell the user, or
  edit the sheet XML instead.
- **Number formats are yours to set on every new formula cell:** a date shows as
  `45337` and 30% as `0.3` otherwise. Use `'yyyy-mm-dd'`, `'0.0%'`,
  `'#,##0.00'` or `'"€"#,##0'`.
- **Rich text** (part of a cell bold) is flattened unless you load with
  `rich_text=True`.
- **Column widths aren't automatic.** Set `column_dimensions[...].width` (about one
  unit per character).
- **Newer Excel functions need their prefix** in the formula text, as Excel stores them:
  `_xlfn.IFS`, `_xlfn.SWITCH`, `_xlfn.TEXTJOIN`, `_xlfn.CONCAT`, `_xlfn.MAXIFS`,
  `_xlfn.MINIFS`, `_xlfn.STDEV.S`. Without the prefix Excel shows `#NAME?`.
- **Avoid dynamic-array functions** (XLOOKUP, FILTER, SORT, UNIQUE, SEQUENCE, LET).
  openpyxl writes no spill metadata, older Excel and other apps lack them, and
  `xlsx_check.py` can't compute them. Use INDEX/MATCH, and sort, filter or
  de-duplicate in Python before writing.

### Charts

Use openpyxl's native charts (`openpyxl.chart`), not images, so the user can edit them:

```python
from openpyxl.chart import BarChart, Reference
chart = BarChart()
chart.title = 'Revenue by region'
chart.y_axis.title = 'EUR thousands'
data = Reference(ws, min_col=2, max_col=3, min_row=1, max_row=last)
chart.add_data(data, titles_from_data=True)
chart.set_categories(Reference(ws, min_col=1, min_row=2, max_row=last))
chart.width, chart.height = 18, 9
# Some Excel versions otherwise hide the axes or draw the legend over the plot:
chart.x_axis.delete = False
chart.y_axis.delete = False
chart.legend.position = 'b'
ws.add_chart(chart, 'F2')
```

Charts read the cells' values, so they show empty until the values are stored (with
`--write`) or Excel recalculates.

### Data with pandas

`pd.read_excel(path, sheet_name=None)` gives every sheet as a DataFrame. Write with
`df.to_excel(writer, sheet_name=..., index=False)` inside `pd.ExcelWriter(path,
engine='openpyxl')`, then open the file with openpyxl to format it. pandas writes values
only: add formulas afterwards with openpyxl. Clean data first: header rows, merged
title rows, totals rows mixed into the data, numbers stored as text, and dates as
strings.

## Financial models

Use these conventions unless the user or the file says otherwise:
- **Colours:** blue font for hard-coded inputs, black for formulas, green for links to
  another sheet. A light yellow fill marks key assumptions the user may change.
- **Layout:** each assumption in its own labelled cell, referenced by every formula
  that uses it (`=B5*(1+$B$2)`, never `=B5*1.05`). The same formula runs across every
  period: no one-off edits in the middle of a row. Guard divisions that can be by zero
  (`=IF(B4=0,0,B5/B4)`).
- **Numbers:** units in the header (`Revenue (EUR m)`), `#,##0;(#,##0);-` so negatives
  show in parentheses and zeros as a dash, percentages as `0.0%` stored as fractions
  (0.15, not 15), multiples as `0.0"x"`, years as text headers.

## Reading a workbook

`xlsx_read.py` shows the cells under their coordinates, so you can plan edits from it.
`--formulas` shows each formula with its stored value. For large sheets, use
`--range` or pandas. A cached value can be stale or missing. When the numbers matter,
compute them with `xlsx_check.py --cells`.
