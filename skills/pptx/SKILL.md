---
name: pptx
description: "Create, read and edit PowerPoint presentations (.pptx, .potx) with Python (python-pptx): decks, pitch decks and reports as slides, with layouts, text, tables, native charts, pictures and speaker notes; filling templates; duplicating, deleting and reordering slides; reading a deck's text, notes and chart data. Use it whenever a slide deck is the input or the deliverable. Not for Word documents, spreadsheets or PDFs."
---

# PowerPoint presentations (.pptx)

Here you work on decks with **Python**: `python-pptx` 1.0 (with lxml and Pillow), plus
this skill's scripts in `/agent/skills/pptx/scripts`:

| Script | Use |
|---|---|
| `pptx_read.py DECK [--shapes] [--layouts]` | Every slide's text, tables, charts, pictures and notes; shape positions; the layouts |
| `pptx_check.py DECK` | Package checks, plus a layout lint: off-slide shapes, likely text overflow, overlaps, empty placeholders, leftover text |
| `pptx_tools.py` | Helpers to import (`new_deck`, `duplicate_slide`, `delete_slide`, `move_slide`, `replace_text`, `set_notes`), and commands for the same |
| `ooxml.py check/unpack/pack` | Package checks; unpack and repack for XML edits |

## Where this runs

In the **bash.js** environment, `python` is Pyodide with python-pptx, Pillow and lxml.
Importing matplotlib or numpy loads them. The first `python` after the page loads takes
a while. There is **no LibreOffice, no PowerPoint, no Node and no pip**. Nothing can
render a slide here, and you can't look at images, so `pptx_check.py` and
`pptx_read.py` are how you check a deck. Lay slides out on a grid you compute, not by
eye. In a **VM**, check `python3 -c "import pptx"` first. If that fails, suggest the
bash.js environment.

Write the deck's script to a file and run it with `python`, so you can fix it and run
it again. Put outputs in `/workspace`.

## Creating a deck

```python
import sys; sys.path.insert(0, '/agent/skills/pptx/scripts')
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
from pptx.chart.data import CategoryChartData
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx_tools import new_deck, set_notes, fill, line

prs = new_deck()                     # 13.33 x 7.5 in, layouts stretched to fit
TITLE, CONTENT, SECTION, TITLE_ONLY, BLANK = 0, 1, 2, 5, 6   # python-pptx's default layouts
INK, ACCENT, MUTED = RGBColor(0x1B, 0x26, 0x3B), RGBColor(0xE0, 0x7A, 0x5F), RGBColor(0x6B, 0x72, 0x80)

s = prs.slides.add_slide(prs.slide_layouts[TITLE])
s.shapes.title.text = 'Q3 results'
s.placeholders[1].text = 'Board meeting, 14 October'

s = prs.slides.add_slide(prs.slide_layouts[TITLE_ONLY])
s.shapes.title.text = 'Revenue grew in every region'
data = CategoryChartData()
data.categories = ['North', 'South', 'East']
data.add_series('Q3 (EUR m)', (4.1, 3.2, 2.7))
gf = s.shapes.add_chart(XL_CHART_TYPE.COLUMN_CLUSTERED, Inches(0.6), Inches(1.6), Inches(7.6), Inches(5.2), data)
chart = gf.chart
chart.has_legend = False
chart.plots[0].has_data_labels = True
chart.plots[0].data_labels.number_format = '0.0'
chart.plots[0].data_labels.number_format_is_linked = False
chart.series[0].format.fill.solid(); chart.series[0].format.fill.fore_color.rgb = ACCENT
box = s.shapes.add_textbox(Inches(8.6), Inches(1.6), Inches(4.1), Inches(5.2))
tf = box.text_frame; tf.word_wrap = True
tf.text = '+12%'; tf.paragraphs[0].runs[0].font.size = Pt(60); tf.paragraphs[0].runs[0].font.bold = True
p = tf.add_paragraph(); p.text = 'on the year, led by the North'; p.runs[0].font.size = Pt(18)
set_notes(s, 'North grew fastest because of the new distributor.')
prs.save('/workspace/q3.pptx')
```

### python-pptx pitfalls

- **The default template is 4:3** (10 x 7.5 in). A bare `Presentation()` with its
  width changed keeps every layout's placeholders in the left 10 inches. Use
  `new_deck()`. With a template the user gives you, keep its size and layouts.
- **Layouts are picked by index** in the template. In python-pptx's default template:
  0 Title, 1 Title and Content, 2 Section Header, 3 Two Content, 4 Comparison, 5 Title
  Only, 6 Blank, 7 Content with Caption, 8 Picture with Caption. For another template,
  run `pptx_read.py template.pptx --layouts` to see them.
- **Placeholders are addressed by `idx`**, not by position: `slide.placeholders[1]`.
  Fill or delete every placeholder: an empty one shows "Click to add text" in
  PowerPoint. To delete one: `ph._element.getparent().remove(ph._element)`.
- **`text_frame.text = ...` and `shape.text = ...` replace all paragraphs and runs**,
  and lose their formatting. To change text inside a template, use `replace_text`, or
  set `run.text` run by run.
- **Lists:** one paragraph per item (`tf.add_paragraph()`), with `p.level = 1` for a
  sub-item. Never type `•` yourself: body placeholders bullet their paragraphs, and a
  plain text box has no bullets.
- **Text doesn't shrink to fit** unless PowerPoint does it on open. Size boxes for their
  text, or call `tf.fit_text(max_size=18)`, which needs a font file Pyodide lacks, so
  don't rely on it. Keep the text short instead: `pptx_check.py` flags likely overflow.
- **Charts are native:** `add_chart` with `CategoryChartData` (bar, column, line, pie,
  area, doughnut) or `XyChartData` (scatter). The user can edit them in PowerPoint.
  Set a title, data labels and colours explicitly: the defaults are bare. Use a picture
  (matplotlib PNG at `dpi=200`) only for what PowerPoint can't chart.
- **Pictures:** `add_picture(path, left, top, width=...)` takes PNG, JPEG, GIF, BMP or
  TIFF. Give only the width or the height to keep the aspect ratio. Set alt text:
  `pic._element.nvPicPr.cNvPr.set('descr', 'what it shows')`.
- **Colours are `RGBColor(0x1B, 0x26, 0x3B)`** or `RGBColor.from_string('1B263B')`, never
  with `#`.
- **No slide duplication in python-pptx:** use `duplicate_slide`. Charts in a duplicated
  slide stay shared with the original.
- **Speaker notes** go in `set_notes(slide, text)`, never in a text box on the slide.

## Editing a deck or filling a template

1. Read it: `pptx_read.py deck.pptx --shapes --layouts`.
2. Do the structural work first: duplicate, delete and reorder slides
   (`pptx_tools.py dup|delete|move`, or the functions). Then change the content.
3. Change the content: `replace_text` for placeholders such as `{{client}}` or
   `[Title]`, then shape by shape. A template slot you have no content for (a fourth
   team member when you have three) must go whole: delete its picture and text boxes
   too, not just its text.
4. Save under a new name, then run `pptx_read.py` and `pptx_check.py` on the result.

Legacy `.ppt` can't be opened here: ask for a `.pptx`. A `.potx` opens like a `.pptx`.
Save the result as `.pptx`.

For what python-pptx can't reach, use `ooxml.py unpack`, edit `ppt/slides/slideN.xml`
with lxml (not ElementTree, which renames namespace prefixes), `ooxml.py pack`, and
`ooxml.py check`. Keep `<a:t>` text with leading or trailing spaces as it is, and one
`<a:p>` per paragraph.

## Designing slides

- **One message per slide, stated in its title** ("Revenue grew in every region", not
  "Revenue"). Every slide gets a title.
- **Structure:** for a decision deck, put the answer first, then the support, then the
  next steps. Section slides help past about 10 slides. Plan about 1.5–2 minutes per
  slide for a talk.
- **A palette for this topic:** one dominant colour, one or two supporting ones and a
  sharp accent, defined once as constants. Use dark title and closing slides with light
  content slides, or one tone throughout. Don't default to generic blue, and don't use
  beige backgrounds unless asked.
- **Type:** titles 32–40 pt, body 16–20 pt, captions 12 pt, and nothing under 12 pt in
  a deck you make. Use fonts every machine has: Calibri, Arial, Segoe UI, Georgia,
  Cambria. Left-align body text; centre only titles and big numbers.
- **A grid:** margins of at least 0.5 in, the same gaps between blocks (0.3 or 0.5 in),
  and titles in the same place on every slide of a kind. Compute positions from the
  slide size and the grid, not by trial.
- **Something visual on most slides:** a chart, a table, a big number with a label, a
  picture, or simple shapes (cards, numbered steps, a timeline). Vary the layouts
  across the deck. No walls of bullets: keep to about six bullets of one line each.
- **Avoid** accent lines under titles, decorative stripes along an edge, low-contrast
  text (grey on colour, light on light), text over busy pictures, and centring
  paragraphs.

## Check before you deliver

```bash
python /agent/skills/pptx/scripts/pptx_check.py deck.pptx
python /agent/skills/pptx/scripts/pptx_read.py deck.pptx
```

Fix every package error and look into every layout warning. Overflow is an estimate:
when it fires, shorten the text or enlarge the box, rather than arguing with it. Read
the deck through as its audience would: titles that tell the story in order, no typos,
no leftover placeholder text, and numbers that match their source. Tell the user that
you couldn't see the slides rendered, so they should glance through them in
PowerPoint.
