# SPDX-License-Identifier: GPL-3.0-or-later
"""pptx_tools.py: what python-pptx leaves out, as functions to import and as commands.

    import sys; sys.path.insert(0, '/agent/skills/pptx/scripts')
    from pptx_tools import *

    prs = new_deck()                       # 16:9 (13.33 x 7.5 in), the layouts made to fit it
    duplicate_slide(prs, 2)                # copy slide 2 (1-based) to the end; returns the new slide
    duplicate_slide(prs, 2, to=3)          # ... and put it third
    delete_slide(prs, 4)
    move_slide(prs, 5, 1)                  # slide 5 becomes the first
    replace_text(prs, 'Q3', 'Q4')          # across runs, keeping the first run's formatting
    set_notes(slide, 'What to say')
    fill(shape, 'D9E2F3'); line(shape, '1F3A5F', 1.5)

Commands (each writes OUT; IN is never changed):
    python pptx_tools.py dup IN OUT N [--to M]
    python pptx_tools.py delete IN OUT N [N ...]
    python pptx_tools.py move IN OUT FROM TO
    python pptx_tools.py replace IN OUT OLD NEW
"""

import copy
import sys

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.oxml.ns import qn
from pptx.util import Inches, Pt

RT_LAYOUT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout'
RT_NOTES = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide'
REL_ATTRS = (qn('r:embed'), qn('r:id'), qn('r:link'), qn('r:pict'))


def new_deck(widescreen=True):
    """A new presentation. python-pptx's template is 4:3 (10 x 7.5 in); widescreen makes it
    13.33 x 7.5 in and stretches the master's and layouts' placeholders to match, so a
    layout's title and body span the slide instead of its left three quarters."""
    prs = Presentation()
    if not widescreen:
        return prs
    old = prs.slide_width
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    k = prs.slide_width / old
    parts = [prs.slide_master] + list(prs.slide_layouts)
    for part in parts:
        for sh in part.shapes:
            if sh._element.xpath('./p:spPr/a:xfrm'):
                sh.left, sh.width = int(sh.left * k), int(sh.width * k)
    return prs


def _slide_ids(prs):
    return prs.slides._sldIdLst


def delete_slide(prs, number):
    """Delete slide `number` (1-based) and its relationship."""
    ids = _slide_ids(prs)
    sld = list(ids)[number - 1]
    prs.part.drop_rel(sld.get(qn('r:id')))
    ids.remove(sld)


def move_slide(prs, number, to):
    """Move slide `number` to position `to` (both 1-based)."""
    ids = _slide_ids(prs)
    sld = list(ids)[number - 1]
    ids.remove(sld)
    ids.insert(to - 1, sld)


def duplicate_slide(prs, number, to=None):
    """Copy slide `number` (1-based): its shapes, background, pictures, media, links and
    notes. Charts and embedded objects are shared with the original, not copied: edit a
    duplicated chart's data and the original's changes too (replace_data on a new chart
    is the way out). Returns the new slide."""
    src = prs.slides[number - 1]
    new = prs.slides.add_slide(src.slide_layout)
    for sh in list(new.shapes):
        sh._element.getparent().remove(sh._element)
    rid_map = {}
    for rid, rel in src.part.rels.items():
        if rel.reltype in (RT_LAYOUT, RT_NOTES):
            continue
        if rel.is_external:
            rid_map[rid] = new.part.relate_to(rel.target_ref, rel.reltype, is_external=True)
        else:
            rid_map[rid] = new.part.relate_to(rel.target_part, rel.reltype)
    src_csld = src._element.find(qn('p:cSld'))
    new_csld = new._element.find(qn('p:cSld'))
    bg = src_csld.find(qn('p:bg'))
    if bg is not None:
        new_csld.insert(0, copy.deepcopy(bg))
    tree = new.shapes._spTree
    for el in src.shapes._spTree:
        if el.tag in (qn('p:nvGrpSpPr'), qn('p:grpSpPr')):
            continue
        el = copy.deepcopy(el)
        for node in el.iter():
            for attr in REL_ATTRS:
                if node.get(attr) in rid_map:
                    node.set(attr, rid_map[node.get(attr)])
        tree.append(el)
    if src.has_notes_slide:
        set_notes(new, src.notes_slide.notes_text_frame.text)
    if to is not None:
        move_slide(prs, len(prs.slides), to)
    return new


def set_notes(slide, text):
    """The slide's speaker notes, as plain text (one paragraph per line)."""
    slide.notes_slide.notes_text_frame.text = text


def _frames(shapes):
    for sh in shapes:
        if sh.shape_type is not None and str(sh.shape_type).startswith('GROUP'):
            yield from _frames(sh.shapes)
        elif getattr(sh, 'has_text_frame', False) and sh.has_text_frame:
            yield sh.text_frame
        elif getattr(sh, 'has_table', False) and sh.has_table:
            for row in sh.table.rows:
                for cell in row.cells:
                    yield cell.text_frame


def _replace_in_paragraph(p, old, new):
    runs = list(p.runs)
    text = ''.join(r.text for r in runs)
    n, start = 0, text.find(old)
    while start >= 0:
        end = start + len(old)
        pos, placed = 0, False
        for r in runs:
            a, b = pos, pos + len(r.text)
            pos = b
            if b <= start or a >= end:
                continue
            head = r.text[:max(0, start - a)]
            tail = r.text[max(0, end - a):] if b > end else ''
            r.text = head + (new if not placed else '') + tail
            placed = True
        n += 1
        text = ''.join(r.text for r in runs)
        start = text.find(old, start + len(new))
    return n


def replace_text(prs_or_slide, old, new):
    """Replace old with new in every text frame and table cell (slides' or one slide's),
    across runs, keeping the formatting of the run where each match starts. Returns the count."""
    slides = prs_or_slide.slides if hasattr(prs_or_slide, 'slides') else [prs_or_slide]
    n = 0
    for slide in slides:
        for tf in _frames(slide.shapes):
            for p in tf.paragraphs:
                n += _replace_in_paragraph(p, old, new)
    return n


def fill(shape, hex_color):
    shape.fill.solid()
    shape.fill.fore_color.rgb = RGBColor.from_string(hex_color.lstrip('#'))


def line(shape, hex_color=None, width_pt=None):
    """A shape's outline; no colour means none."""
    if hex_color is None:
        shape.line.fill.background()
        return
    shape.line.color.rgb = RGBColor.from_string(hex_color.lstrip('#'))
    if width_pt is not None:
        shape.line.width = Pt(width_pt)


def main(argv):
    a = list(argv)
    to = None
    if '--to' in a:
        i = a.index('--to')
        to = int(a[i + 1])
        del a[i:i + 2]
    if len(a) < 3 or a[0] not in ('dup', 'delete', 'move', 'replace'):
        print(__doc__.strip())
        return 2
    prs = Presentation(a[1])
    if a[0] == 'dup':
        duplicate_slide(prs, int(a[3]), to=to)
        msg = f'copied slide {a[3]} to position {to or len(prs.slides)}'
    elif a[0] == 'delete':
        for n in sorted((int(x) for x in a[3:]), reverse=True):
            delete_slide(prs, n)
        msg = f'deleted slide(s) {", ".join(a[3:])}'
    elif a[0] == 'move':
        move_slide(prs, int(a[3]), int(a[4]))
        msg = f'moved slide {a[3]} to {a[4]}'
    else:
        n = replace_text(prs, a[3], a[4])
        msg = f'replaced {n} occurrence(s)'
    prs.save(a[2])
    print(f'{msg}; {len(prs.slides)} slides; wrote {a[2]}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
