---
name: pdf
description: "Read, create and change PDF files with Python: extract text (with positions), metadata, links and images; merge, split, rotate, crop, reorder, watermark, stamp, encrypt and decrypt; fill PDF forms, with fields or without; create PDFs (reports, letters, invoices, tables) from Python or from Markdown with the bundled pure-Python writer; charts as PDF with matplotlib. Use it whenever a PDF is the input or the deliverable."
---

# PDF files

Scripts are in `/agent/skills/pdf/scripts`:

| Script | Use |
|---|---|
| `pdf_read.py FILE [--pages 1-3] [--layout] [--positions]` | Metadata, pages, fields, links, images, and each page's text, optionally with positions |
| `pdf_forms.py fields\|fill\|overlay ...` | List a form's fields, fill them, or write text onto a form that has none |
| `pdfgen.py` | Create PDFs: a flowing `Document` (headings, paragraphs, lists, tables, pictures, page numbers), a `Canvas` for exact placement, and `pdfgen.py md IN.md OUT.pdf` |
| `pdf_aes.py` | `enable_aes()`: AES encryption and decryption in Pyodide (see below) |

## Where this runs

In the **bash.js** environment, `python` is Pyodide with **pypdf** 7, Pillow and lxml.
Importing matplotlib, numpy or cryptography loads them. The first `python` after the
page loads takes a while. There is **no reportlab, fpdf, pdfplumber, PyMuPDF, poppler
(`pdftotext`, `pdftoppm`), qpdf, LibreOffice, OCR or pip**. That means:
- **creating** a PDF is `pdfgen.py` (or matplotlib for charts and figures);
- **text extraction** is pypdf. It reads text a PDF holds, not text in pictures: a
  scanned page has none, and there is no OCR here. Say so;
- you **can't render** a page to an image, or look at one. Check PDFs by their text
  and positions (`pdf_read.py`);
- **Word, Excel or PowerPoint to PDF** can't be done here. Build the PDF directly from
  the same content instead, or tell the user to export it from Office.

In a **VM**, check `python3 -c "import pypdf"` first. If that fails, suggest the
bash.js environment. If the image has poppler or qpdf, they work there too.

**Encrypted PDFs:** Pyodide loads a package only when *your script* names it, and pypdf
chooses its AES library the first time it is imported. Python stays loaded between
commands, so an earlier run may have fixed that choice to "none". Every script that
encrypts, or opens an AES-encrypted PDF, starts like this:

```python
import cryptography
import sys; sys.path.insert(0, '/agent/skills/pdf/scripts')
from pdf_aes import enable_aes
enable_aes()
```

`pdf_read.py` does this itself.

## Reading

```bash
python /agent/skills/pdf/scripts/pdf_read.py in.pdf --pages 1-5
python /agent/skills/pdf/scripts/pdf_read.py in.pdf --layout      # keeps columns and tables apart
python /agent/skills/pdf/scripts/pdf_read.py in.pdf --positions   # x, y, size, font of each piece
```

There is no table extractor. For a table, use `--layout` (columns line up) or
`--positions` (group by y for rows and by x for columns), and build rows in Python.
Check a few rows against the text.

## Changing PDFs with pypdf

```python
from pypdf import PdfReader, PdfWriter

# merge
w = PdfWriter()
for f in ['a.pdf', 'b.pdf']:
    w.append(f)                       # or w.append(f, pages=(0, 3)) for pages 1-3
w.write('merged.pdf')

# split, reorder, rotate, delete
r = PdfReader('in.pdf')
w = PdfWriter()
for i in [2, 0, 1]:                   # 0-based page order
    w.add_page(r.pages[i])
w.pages[0].rotate(90)                 # clockwise, multiples of 90
w.write('out.pdf')

# crop: change what is shown, in points from the bottom-left
p = w.pages[1]; p.cropbox.lower_left = (36, 36); p.cropbox.upper_right = (576, 756)

# metadata, bookmarks
w.add_metadata({'/Title': 'Annual report', '/Author': 'Finance'})
w.add_outline_item('Chapter 2', 4)    # page index

# encrypt / decrypt (after enable_aes(), see above)
w.encrypt(user_password='read', owner_password='owner', algorithm='AES-256')
r = PdfReader('secret.pdf'); r.decrypt('password')
```

Keep the original: write to a new file, then check it with `pdf_read.py`: the page
count, and the text of the pages you changed.

### Stamps, watermarks, headers on existing pages

Make the stamp with `pdfgen.Canvas` at the page's size, then merge it onto each page:

```python
import io, sys; sys.path.insert(0, '/agent/skills/pdf/scripts')
from pdfgen import Canvas
from pypdf import PdfReader, PdfWriter
w = PdfWriter(clone_from='in.pdf')
for i, page in enumerate(w.pages, 1):
    width, height = float(page.mediabox.width), float(page.mediabox.height)
    c = Canvas(size=(width, height))
    c.text(width / 2, 20, f'Confidential - page {i} of {len(w.pages)}', size=8, color='888888', align='center')
    page.merge_page(PdfReader(io.BytesIO(c.to_bytes())).pages[0])   # over the content
w.write('stamped.pdf')
```

For a watermark *under* the content, use `page.merge_page(stamp, over=False)`.

## Forms

1. `python pdf_forms.py fields form.pdf` lists the fillable fields: name, kind, page,
   position, current value, and the options of checkboxes, radio groups and lists.
2. If there are fields, write `values.json` (`{"Name": "Jane Doe", "Agree": true,
   "Country": "France"}`) and run `python pdf_forms.py fill form.pdf values.json
   out.pdf` (`--flatten` to make the result non-editable). Use the exact names and
   options it listed. Then run `fields out.pdf` again to check every value.
3. If there are none (a flat form), find where each answer goes with `pdf_read.py
   form.pdf --positions`: a label's x, y tell you where to write, just to its right on
   the same baseline, or below it for a box. Write `text.json` and run `pdf_forms.py
   overlay form.pdf text.json out.pdf`. Check it with `--positions`: each answer should
   sit next to its label, not on it. Leave enough room: 10 pt Helvetica is about 5 pt
   per character.

Never invent an answer the user didn't give. Leave the field empty and list what's
missing.

## Creating PDFs

From Markdown, the quickest way to a clean document:

```bash
python /agent/skills/pdf/scripts/pdfgen.py md report.md report.pdf --size A4 --title "Report" --author "Name"
```

It understands headings, paragraphs, `-` and `1.` lists (nested by two spaces),
`**bold**`, `*italic*`, `` `code` ``, `[links](https://...)`, pipe tables (with `:--:`
alignment), fenced code, `---`, `> quotes`, `![caption](image.png)` and
`<!-- pagebreak -->`. Page numbers are added unless `--no-page-numbers`.

From Python, for full control:

```python
import sys; sys.path.insert(0, '/agent/skills/pdf/scripts')
from pdfgen import Document
doc = Document(size='Letter', font='Times', font_size=11, title='Invoice 1042', accent='7A1F3A')
doc.heading('Invoice 1042', 1)
doc.paragraph('**Bill to:** Acme Ltd, 1 High St, Springfield')
doc.table([['Item', 'Qty', 'Price'], ['Consulting', '10', '1,200.00'], ['**Total**', '', '**1,200.00**']],
          widths=[4, 1, 1.5], align=['left', 'right', 'right'])
doc.save('/workspace/invoice-1042.pdf')
```

`Document` flows content onto pages: it breaks pages, repeats a table's header row,
keeps headings with what follows, and adds "Page n of m" footers. `doc.c` is its
`Canvas`, for drawing at exact positions (`doc.c.text`, `rect`, `line`, `image`,
`link`). Points run from the page's bottom-left, 72 to the inch. A4 is 595 x 842 and
Letter is 612 x 792.

Fonts are the PDF standard ones: Helvetica, Times and Courier, each with bold, italic
and bold italic. Their text is **Western European only** (Windows-1252: accents, €,
curly quotes, dashes, bullets). Any other character prints as `?`, with a warning. For
Greek, Cyrillic, CJK and the like, make the document with matplotlib, which embeds
DejaVu Sans:

```python
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.backends.backend_pdf import PdfPages
with PdfPages('/workspace/out.pdf') as pdf:
    fig = plt.figure(figsize=(8.27, 11.69))      # A4 in inches
    fig.text(0.1, 0.9, 'Αναφορά', fontsize=20)
    pdf.savefig(fig); plt.close(fig)
```

matplotlib is also how you make charts: save a figure as PNG at `dpi=200` and
`doc.image(...)` it, or save it as its own PDF page and merge it in with pypdf.

## Check before you deliver

Run `pdf_read.py out.pdf` and read it: the page count, the text in the right order, no
`?` where a character should be, the tables complete, and the page numbers right. For
forms, run `pdf_forms.py fields out.pdf`. Say what you couldn't check (how it looks).
