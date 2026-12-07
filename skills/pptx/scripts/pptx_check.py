# SPDX-License-Identifier: GPL-3.0-or-later
"""pptx_check.py: check a presentation without rendering it.

    python pptx_check.py DECK.pptx [--json]

Nothing here can draw a slide, so this looks for what a render would show:
  - the package: XML, content types, relationships (as ooxml.py check);
  - shapes partly or wholly off the slide;
  - text that probably overflows its box (estimated from the font size, the box and the
    characters: a warning, not a measurement; a box set to shrink text is skipped);
  - text boxes that overlap each other, and text over a picture;
  - placeholders left empty (PowerPoint shows "Click to add ..." in them while editing),
    leftover template text (lorem ipsum, xxx, [insert ...], TODO);
  - text below 10 pt, and slides with no title.
Exit 1 when the package has errors; layout findings are warnings to look into.
"""

import json
import math
import os
import re
import sys

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE, PP_PLACEHOLDER
from pptx.util import Emu

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from ooxml import check as package_check  # noqa: E402

EMU_PT = 12700
LEFTOVER = re.compile(r'lorem|ipsum|\bx{3,}\b|\[insert|\bTODO\b|click to (add|edit)', re.I)
TITLES = (PP_PLACEHOLDER.TITLE, PP_PLACEHOLDER.CENTER_TITLE)


def flat(shapes):
    for sh in shapes:
        if sh.shape_type == MSO_SHAPE_TYPE.GROUP:
            yield from flat(sh.shapes)
        else:
            yield sh


def box(sh):
    return (sh.left or 0, sh.top or 0, (sh.left or 0) + (sh.width or 0), (sh.top or 0) + (sh.height or 0))


def overlap(a, b):
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    return (w * h) if w > 0 and h > 0 else 0


def font_size(sh, run, para):
    if run is not None and run.font.size:
        return run.font.size.pt
    rpr = para._p.find('.//{http://schemas.openxmlformats.org/drawingml/2006/main}defRPr')
    if rpr is not None and rpr.get('sz'):
        return int(rpr.get('sz')) / 100
    if sh.is_placeholder:
        try:
            layout_ph = sh.part.slide.slide_layout.placeholders.get(sh.placeholder_format.idx)
        except (AttributeError, KeyError):
            layout_ph = None
        if layout_ph is not None and layout_ph.has_text_frame:
            for p in layout_ph.text_frame.paragraphs:
                for r in p.runs:
                    if r.font.size:
                        return r.font.size.pt
        return 40.0 if sh.placeholder_format.type in TITLES else 20.0
    return 18.0


def needed_height(sh):
    """Points of height the text needs, roughly: an average glyph is about half the font size wide."""
    tf = sh.text_frame
    body = tf._txBody.find('{http://schemas.openxmlformats.org/drawingml/2006/main}bodyPr')
    ins = lambda k, d: int(body.get(k)) / EMU_PT if body is not None and body.get(k) else d
    width = (sh.width or 0) / EMU_PT - ins('lIns', 7.2) - ins('rIns', 7.2)
    if width <= 0:
        return 0, 0
    total, smallest = ins('tIns', 3.6) + ins('bIns', 3.6), None
    for p in tf.paragraphs:
        runs = p.runs
        size = max((font_size(sh, r, p) for r in runs), default=font_size(sh, None, p))
        smallest = size if smallest is None else min(smallest, size)
        text = ''.join(r.text for r in runs)
        indent = 18 * p.level
        chars_per_line = max(1, (width - indent) / (size * 0.5))
        lines = sum(max(1, math.ceil(len(part) / chars_per_line)) for part in text.split('\v')) if text else 1
        total += lines * size * 1.2
    return total, smallest


def check(path):
    errors, warnings = package_check(path)
    findings = []
    if errors:
        return errors, warnings, findings
    prs = Presentation(path)
    W, H = prs.slide_width, prs.slide_height
    for n, slide in enumerate(prs.slides, 1):
        def note(msg, sh=None):
            findings.append(f'slide {n}' + (f' "{sh.name}"' if sh is not None else '') + f': {msg}')
        shapes = list(flat(slide.shapes))
        if not any(s.is_placeholder and s.placeholder_format.type in TITLES and s.has_text_frame and s.text_frame.text.strip()
                   for s in shapes):
            note('no title (a slide title helps navigation and screen readers)')
        texts = []
        for sh in shapes:
            l, t, r, b = box(sh)
            if sh.width is not None and (r <= 0 or b <= 0 or l >= W or t >= H):
                note('is entirely off the slide', sh)
            elif sh.width is not None and (l < 0 or t < 0 or r > W + EMU_PT or b > H + EMU_PT):
                note(f'runs off the slide (right edge at {Emu(r).inches:.2f} in of {Emu(W).inches:.2f}, '
                     f'bottom at {Emu(b).inches:.2f} in of {Emu(H).inches:.2f})', sh)
            if not getattr(sh, 'has_text_frame', False) or not sh.has_text_frame:
                continue
            text = sh.text_frame.text
            if sh.is_placeholder and not text.strip():
                note('empty placeholder: fill it or delete it', sh)
                continue
            if LEFTOVER.search(text):
                note(f'leftover template text: {LEFTOVER.search(text).group(0)!r}', sh)
            if not text.strip():
                continue
            texts.append(sh)
            body = sh.text_frame._txBody.find('{http://schemas.openxmlformats.org/drawingml/2006/main}bodyPr')
            shrinks = body is not None and body.find('{http://schemas.openxmlformats.org/drawingml/2006/main}normAutofit') is not None
            grows = body is not None and body.find('{http://schemas.openxmlformats.org/drawingml/2006/main}spAutoFit') is not None
            need, smallest = needed_height(sh)
            have = (sh.height or 0) / EMU_PT
            if smallest is not None and smallest < 10:
                note(f'text at {smallest:g} pt is hard to read (10 pt at least)', sh)
            if not shrinks and need > have * 1.1 + 2:
                if grows:
                    if (sh.top or 0) + need * EMU_PT > H:
                        note(f'text grows its box past the bottom of the slide (needs ~{need:.0f} pt)', sh)
                else:
                    note(f'text probably overflows: needs ~{need:.0f} pt of height, the box has {have:.0f} pt '
                         '(shorten it, enlarge the box, or split the slide)', sh)
        for i, a in enumerate(texts):
            for bsh in texts[i + 1:]:
                ov = overlap(box(a), box(bsh))
                if ov > 0.05 * min((a.width or 1) * (a.height or 1), (bsh.width or 1) * (bsh.height or 1)):
                    note(f'text box overlaps "{bsh.name}"', a)
        for sh in texts:
            for pic in shapes:
                if pic.shape_type == MSO_SHAPE_TYPE.PICTURE and overlap(box(sh), box(pic)) > 0.2 * (sh.width or 1) * (sh.height or 1):
                    note(f'text sits over the picture "{pic.name}": check the contrast', sh)
    return errors, warnings, findings


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    errors, warnings, findings = check(argv[0])
    if '--json' in argv:
        print(json.dumps({'ok': not errors, 'errors': errors, 'warnings': warnings, 'layout': findings}, indent=2))
    else:
        for e in errors:
            print('ERROR', e)
        for w in warnings + findings:
            print('warning', w)
        if not errors:
            print(f'package OK; {len(findings)} layout finding(s)' if findings else 'OK: no findings')
    return 1 if errors else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
