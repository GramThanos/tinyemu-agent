# SPDX-License-Identifier: GPL-3.0-or-later
"""pptx_read.py: a presentation as Markdown, slide by slide, to read or review it.

    python pptx_read.py DECK.pptx [--shapes] [--layouts]

For each slide: its layout, the text of every shape in reading order (title first,
then top to bottom, left to right), tables as pipe tables, charts with their series,
pictures with their alt text, and the speaker notes.
  --shapes   also each shape's name, kind, position and size in inches, to plan edits
  --layouts  list the slide layouts (by index) and their placeholders, for new slides
Reads .potx and .pptm too.
"""

import sys

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER
from pptx.util import Emu

TITLES = (PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE)


def inches(v):
    return f'{Emu(v or 0).inches:.2f}'


def is_title(sh):
    return sh.is_placeholder and sh.placeholder_format.type in TITLES


def text_of(tf, indent=''):
    lines = []
    for p in tf.paragraphs:
        t = ''.join(r.text for r in p.runs) or p.text
        if not t.strip():
            continue
        lines.append(f'{indent}{"  " * p.level}- {t}' if p.level or len(tf.paragraphs) > 1 else f'{indent}{t}')
    return lines


def table_of(tbl):
    rows = [[c.text.replace('\n', ' ').replace('|', '\\|') for c in r.cells] for r in tbl.rows]
    if not rows:
        return []
    out = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * len(rows[0])]
    return out + ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]


def chart_of(ch):
    out = [f'[chart: {str(ch.chart_type).split(".")[-1].split(" ")[0].lower()}'
           + (f', "{ch.chart_title.text_frame.text}"' if ch.has_title and ch.chart_title.has_text_frame else '') + ']']
    try:
        cats = list(ch.plots[0].categories)
        out.append(f'  categories: {cats}')
    except (IndexError, ValueError, AttributeError):
        pass
    for plot in ch.plots:
        for s in plot.series:
            try:
                out.append(f'  {s.name}: {list(s.values)}')
            except (ValueError, AttributeError):
                out.append(f'  {s.name}')
    return out


def shapes_of(shapes, show, depth=0):
    out = []
    ordered = sorted(shapes, key=lambda s: (not is_title(s), round((s.top or 0) / 91440 * 2), s.left or 0))
    pad = '  ' * depth
    for sh in ordered:
        if show:
            kind = sh.shape_type
            kind = str(kind).split('.')[-1].split(' ')[0].lower() if kind is not None else 'shape'
            if sh.is_placeholder:
                kind = f'placeholder {str(sh.placeholder_format.type).split(".")[-1].split(" ")[0].lower()}'
            out.append(f'{pad}<!-- "{sh.name}" {kind} at {inches(sh.left)},{inches(sh.top)} in, '
                       f'{inches(sh.width)} x {inches(sh.height)} in -->')
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            out += shapes_of(sh.shapes, show, depth + 1)
        elif sh.has_text_frame if hasattr(sh, 'has_text_frame') else False:
            lines = text_of(sh.text_frame, pad)
            if is_title(sh) and lines:
                out.append(f'{pad}### {" ".join(x.strip() for x in lines)}')
            else:
                out += lines
        elif getattr(sh, 'has_table', False) and sh.has_table:
            out += [pad + x for x in table_of(sh.table)]
        elif getattr(sh, 'has_chart', False) and sh.has_chart:
            out += [pad + x for x in chart_of(sh.chart)]
        elif sh.shape_type == MSO_SHAPE_TYPE.PICTURE:
            alt = sh._element.xpath('./p:nvPicPr/p:cNvPr/@descr')
            out.append(f'{pad}![{alt[0] if alt else ""}](picture "{sh.name}")')
    return out


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    prs = Presentation(argv[0])
    show = '--shapes' in argv
    w, h = Emu(prs.slide_width).inches, Emu(prs.slide_height).inches
    print(f'{argv[0]}: {len(prs.slides)} slides, {w:.2f} x {h:.2f} in')
    if '--layouts' in argv:
        for i, layout in enumerate(prs.slide_layouts):
            ph = ', '.join(f'{p.placeholder_format.idx}:{str(p.placeholder_format.type).split(".")[-1].split(" ")[0].lower()}'
                           for p in layout.placeholders)
            print(f'  layout {i} "{layout.name}": {ph or "no placeholders"}')
    for n, slide in enumerate(prs.slides, 1):
        hidden = slide._element.get('show') == '0'
        print(f'\n<!-- Slide {n}, layout "{slide.slide_layout.name}"{", hidden" if hidden else ""} -->')
        for line in shapes_of(slide.shapes, show):
            print(line)
        if slide.has_notes_slide:
            notes = slide.notes_slide.notes_text_frame.text.strip() if slide.notes_slide.notes_text_frame else ''
            if notes:
                print(f'> Notes: {notes}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
