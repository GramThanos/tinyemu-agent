---
name: docx
description: "Create, read and edit Word documents (.docx, .dotx) with Python (python-docx): reports, letters, memos, contracts and templates, with headings, lists, tables, pictures, headers and footers, page numbers, a table of contents, links, comments and tracked changes; find and replace that keeps formatting; reading a document's text and structure. Use it whenever a Word file is the input or the deliverable. Not for PDFs, spreadsheets or slides."
---

# Word documents (.docx)

A `.docx` is a ZIP of XML parts. Here you work on it with **Python**: `python-docx`
1.2 (with `lxml` and Pillow) builds and edits documents, and this skill's scripts fill
its gaps. Scripts are in `/agent/skills/docx/scripts`:

| Script | Use |
|---|---|
| `docx_read.py FILE [--changes] [--comments] [--all] [--styles]` | The document as Markdown: read one, or review what you made |
| `docx_tools.py` | Helpers to import (below) and commands: `replace`, `accept`, `comment`, `fields` |
| `ooxml.py check FILE` / `unpack FILE DIR` / `pack DIR FILE` | Package checks; safe unpack and repack for XML-level edits |

## Where this runs

In the **bash.js** environment, `python` is Pyodide: python-docx, openpyxl,
python-pptx, pypdf, pandas, lxml and Pillow are there, and importing another of
Pyodide's packages (matplotlib, numpy) loads it. The first `python` after the page
loads takes a while (packages load); later ones are quick. There is **no pip, no
LibreOffice, no pandoc and no Word**, so:
- you can't render a document to look at it, convert it to PDF, or refresh its fields:
  check it with `docx_read.py` and `ooxml.py check`, and leave fields for Word;
- legacy `.doc`, `.rtf` and `.odt` can't be opened: ask the user for a `.docx`.

In a **VM**, check first: `python3 -c "import docx, lxml"`. If that fails, say so,
and suggest switching the chat's environment to bash.js. If the image has
LibreOffice (`soffice`), you can use it to convert files and to render.

Write each document's script to a file (in the workspace or your scratchpad) and run it
with `python script.py`. Then you can fix it and run it again. Put the outputs in
`/workspace`, where the user can download them from the Files tab.

## Creating a document

```python
import sys; sys.path.insert(0, '/agent/skills/docx/scripts')
from docx import Document
from docx.shared import Pt, Inches, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx_tools import set_page, set_column_widths, shade_cell, repeat_header, add_page_number

doc = Document()
set_page(doc, 'A4', margins=1.0)          # the default template is US Letter
normal = doc.styles['Normal'].font
normal.name, normal.size = 'Calibri', Pt(11)
for level in (1, 2):                       # each heading style has its own font and colour
    h = doc.styles[f'Heading {level}'].font
    h.name, h.color.rgb = 'Calibri', RGBColor(0x1F, 0x3A, 0x5F)

doc.core_properties.title = 'Quarterly report'
doc.add_heading('Quarterly report', level=0)        # level 0 is the Title style
doc.add_paragraph('Prepared for the board, 3 March 2026.')
doc.add_heading('Summary', level=1)
p = doc.add_paragraph('Revenue grew ')
p.add_run('12%').bold = True
p.add_run(' on the year.')
doc.add_paragraph('Costs held flat', style='List Bullet')
doc.add_paragraph('Hiring paused', style='List Bullet 2')

table = doc.add_table(rows=1, cols=3, style='Table Grid')
for cell, title in zip(table.rows[0].cells, ('Region', 'Revenue', 'Change')):
    cell.text = title
    cell.paragraphs[0].runs[0].bold = True
    shade_cell(cell, 'D9E2F3')
repeat_header(table.rows[0])
for row in [('North', '4.1', '+8%'), ('South', '3.2', '+15%')]:
    cells = table.add_row().cells
    for cell, value in zip(cells, row):
        cell.text = value
    cells[1].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
set_column_widths(table, [2.5, 1.5, 1.5])

add_page_number(doc.sections[0].footer.paragraphs[0], 'Page {PAGE} of {NUMPAGES}')
doc.save('/workspace/report.docx')
```

### python-docx pitfalls

- **Page size:** the default template is US Letter with 1" margins. Set A4 or Letter
  explicitly with `set_page`. Its `landscape=True` swaps the width and height too.
  Changing the orientation alone doesn't.
- **Use styles, not direct formatting.** Built-in style names include `Title`, `Heading
  1`–`9`, `List Bullet`, `List Bullet 2`, `List Number`, `Quote`, `Caption` and `Table
  Grid`. A style that isn't in the template raises `KeyError`. Headings must use
  `Heading N` (`add_heading`), or a table of contents won't find them.
- **Fonts:** set the font on `Normal` and on every heading style you use. Headings ship
  as Calibri Light in blue. Stick to fonts every reader has (Calibri, Arial, Cambria,
  Times New Roman, Georgia).
- **`paragraph.text = ...` and `cell.text = ...` replace every run** and lose run
  formatting. To change text inside formatted text, use `replace_text`.
- **`\n` in a run is a line break, not a new paragraph.** Call `add_paragraph` for
  each paragraph. Never type a `•` or a number by hand for a list: use a list style.
- **Numbered lists share one counter.** Every `List Number` paragraph in the document
  continues the same 1, 2, 3. To start a second list at 1, call
  `restart_numbering(first_paragraph)`, then `continue_numbering(p, first_paragraph)`
  for each later item of that list.
- **Tables** have no borders unless you give them `style='Table Grid'` (or another table
  style). Set widths with `set_column_widths`: it sets the grid and every cell, which
  is what makes Word, LibreOffice and Google Docs agree.
- **Pictures:** `doc.add_picture(path, width=Inches(6))` takes PNG, JPEG, GIF, BMP or
  TIFF. SVG isn't supported. For a chart, draw it with matplotlib (`import matplotlib;
  matplotlib.use('Agg')`), save a PNG at `dpi=200`, and add it. Keep a picture inside
  the text width (page width less the margins).
- **Breaks and sections:** `doc.add_page_break()` breaks the page.
  `doc.add_section(WD_SECTION.NEW_PAGE)` starts a section; a landscape page in a
  portrait document needs its own section. Headers and footers belong to sections:
  `section.header.paragraphs[0]`, and `section.different_first_page_header_footer =
  True` for a title page without one.
- **Fields:** `add_page_number`, `add_field(p, 'DATE \\@ "d MMMM yyyy"')`, and
  `add_toc(p)` followed by `update_fields_on_open(doc)`. Nothing here can compute a
  field. Word fills them in when the file opens, after asking the user. Say so when you
  deliver a document with a table of contents.
- **Links:** use `add_hyperlink(paragraph, url, text)`. python-docx has no API for
  links.
- **Footnotes and text boxes** have no python-docx API. Avoid them, or write the XML
  yourself (see below).

## Reading and reviewing

```bash
python /agent/skills/docx/scripts/docx_read.py contract.docx --comments --changes
```

Read your own output the same way before you deliver it. Check that the headings form
a sensible outline (`--styles` names each paragraph's style), that the tables are
complete, and that no placeholder text is left (`grep -nE 'lorem|TODO|XXX|\[insert'`).
Then run:

```bash
python /agent/skills/docx/scripts/ooxml.py check report.docx
```

## Editing a document

Open it, change it and save it under a **new name**. Then compare `docx_read.py` of the
old and new files to check that nothing else changed.

- **Find and replace:** Word splits visible text into many runs (spelling marks,
  revision ids, formatting), so a phrase often isn't in any single run. `replace_text`
  finds it across runs, in the body, tables, headers, footers and notes. It keeps the
  formatting of the phrase's first run. `doc.paragraphs` covers only the top level of
  the body, not tables or headers; `paragraphs(doc)` from docx_tools covers all of
  them.

  ```bash
  python /agent/skills/docx/scripts/docx_tools.py replace in.docx out.docx "Acme Ltd" "Acme Group plc"
  ```
- **Tracked changes (redlining):** add `--author "Name"` to `replace` (or `author=` in
  `replace_text`), and the edit becomes a deletion and an insertion the reader can
  accept or reject. `insert_text_tracked(paragraph, text, author, after_phrase=...)`
  adds tracked text. Use the name the user asks for, or "Claude". Read the result with
  `--changes`. To accept everything: `docx_tools.py accept in.docx out.docx`.
- **Comments:** `docx_tools.py comment in.docx out.docx "phrase" "comment text" --author
  "Name"`, or `comment_on(doc, phrase, text, author=...)`. Read them with `docx_read.py
  --comments`.
- **Templates (.dotx) and macro files (.docm):** `Document()` refuses them. Use
  `open_document(path)` from docx_tools (or `docx_tools.py from-template in.dotx
  out.docx`), fill the document in, and save it as `.docx`. A `.docm`'s macros don't
  survive that: say so. Most templates hold their placeholders as text: replace those
  with `replace_text`.
- **Keep the document's conventions:** use its existing styles, fonts and numbering, not
  new ones.

### XML-level edits

For what python-docx can't reach, edit the XML:

```bash
python /agent/skills/docx/scripts/ooxml.py unpack in.docx /tmp/d
# edit /tmp/d/word/document.xml (with lxml, or with the edit tool on small changes)
python /agent/skills/docx/scripts/ooxml.py pack /tmp/d out.docx
python /agent/skills/docx/scripts/ooxml.py check out.docx
```

- Parse with `lxml.etree` and write with `etree.tostring(root, xml_declaration=True,
  encoding='UTF-8', standalone=True)`. The standard library's ElementTree renames
  namespace prefixes, which Word refuses.
- Child order inside `w:pPr`, `w:rPr` and `w:tcPr` is fixed by the schema. Insert a new
  element where its siblings would have it.
- A tracked deletion is `<w:del w:id w:author w:date>` around a run whose `w:t` became
  `w:delText`. An insertion is `<w:ins ...>` around a run. Every revision id must be
  unique in the document.
- Text with leading or trailing spaces needs `xml:space="preserve"` on its `w:t`.

## Writing a good document

- Follow the user's structure and wording when they give one. Otherwise, lead with the
  point, use headings a reader can skim, and keep paragraphs short.
- Use one body font at 10.5–12 pt, headings in a clear size ladder, and consistent
  spacing (`paragraph_format.space_after = Pt(6)` on `Normal`).
- Put numbers in tables, right-aligned, with units in the header.
- Give the document a title, set `core_properties.title` and `author` (the user's
  name if they gave it), and add page numbers when it runs past two pages.
