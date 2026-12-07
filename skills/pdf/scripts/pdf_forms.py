# SPDX-License-Identifier: GPL-3.0-or-later
"""pdf_forms.py: fill PDF forms, with fields or without.

    python pdf_forms.py fields FORM.pdf [--json]
        Every fillable field: its name, kind, page, position, current value, and the
        values a checkbox, radio group or list accepts.
    python pdf_forms.py fill FORM.pdf VALUES.json OUT.pdf [--flatten]
        Fill fields from {"field name": value}. Text fields take strings; a checkbox
        true/false (or its on-value); a radio group or list one of its listed values.
        --flatten makes the result non-editable.
    python pdf_forms.py overlay FORM.pdf TEXT.json OUT.pdf
        For a form without fields: write text at positions, onto a copy of the pages.
        TEXT.json: [{"page": 1, "x": 120, "y": 640, "text": "Jane Doe", "size": 10,
                     "font": "Helvetica", "color": "000000"}, ...]
        x, y are points from the page's bottom-left (find them with
        pdf_read.py --positions: write just right of a label, on its baseline).
        "check": true instead of "text" draws an X centred on x, y.

Check the result with `pdf_forms.py fields OUT.pdf` (filled forms) or
`pdf_read.py OUT.pdf --positions` (overlays): your text appears among the page's.
"""

import io
import json
import os
import sys

from pypdf import PdfReader, PdfWriter
from pypdf.generic import NameObject

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

KINDS = {'/Tx': 'text', '/Btn': 'button', '/Ch': 'choice', '/Sig': 'signature'}


def _states(annot):
    ap = annot.get('/AP')
    if ap is None:
        return []
    n = ap.get_object().get('/N')
    if n is None:
        return []
    return [str(k) for k in n.get_object().keys() if str(k) != '/Off']


def fields(path):
    reader = PdfReader(path)
    out = {}
    for pno, page in enumerate(reader.pages, 1):
        for ref in page.get('/Annots') or []:
            a = ref.get_object()
            if a.get('/Subtype') != '/Widget':
                continue
            parent = a.get('/Parent').get_object() if a.get('/Parent') is not None and a.get('/T') is None else None
            src = parent or a
            name_parts, node = [], src
            while node is not None:
                if node.get('/T') is not None:
                    name_parts.insert(0, str(node.get('/T')))
                node = node.get('/Parent').get_object() if node.get('/Parent') is not None else None
            name = '.'.join(name_parts)
            ft = src.get('/FT') or (src.get('/Parent').get_object().get('/FT') if src.get('/Parent') else None)
            flags = int(src.get('/Ff', 0))
            kind = KINDS.get(ft, str(ft))
            if kind == 'button':
                kind = 'radio' if flags & (1 << 15) else 'pushbutton' if flags & (1 << 16) else 'checkbox'
            elif kind == 'choice':
                kind = 'combo' if flags & (1 << 17) else 'list'
            rect = [round(float(v), 1) for v in a.get('/Rect', [0, 0, 0, 0])]
            entry = out.setdefault(name, {'name': name, 'kind': kind, 'page': pno, 'rects': [],
                                          'value': str(src.get('/V')) if src.get('/V') is not None else None})
            entry['rects'].append(rect)
            if kind in ('checkbox', 'radio'):
                entry.setdefault('options', [])
                for s in _states(a):
                    if s not in entry['options']:
                        entry['options'].append(s)
            elif kind in ('combo', 'list'):
                opts = src.get('/Opt') or []
                entry['options'] = [str(o[1] if isinstance(o, list) else o) for o in (x.get_object() for x in opts)]
            if src.get('/TU'):
                entry['tooltip'] = str(src.get('/TU'))
            if flags & 1:
                entry['read_only'] = True
            if src.get('/MaxLen'):
                entry['max_length'] = int(src.get('/MaxLen'))
    return list(out.values())


def fill(path, values, out_path, flatten=False):
    reader = PdfReader(path)
    writer = PdfWriter(clone_from=reader)
    known = {f['name']: f for f in fields(path)}
    missing = [k for k in values if k not in known]
    if missing:
        raise SystemExit(f'no such field(s): {", ".join(missing)} (pdf_forms.py fields lists them)')
    resolved = {}
    for name, v in values.items():
        f = known[name]
        if f['kind'] == 'checkbox':
            on = f.get('options', ['/Yes'])[0] if f.get('options') else '/Yes'
            if isinstance(v, str) and v.startswith('/'):
                resolved[name] = v
            else:
                resolved[name] = on if v in (True, 'true', 'yes', 'on', 1, '1', 'Yes', 'X') else '/Off'
        elif f['kind'] == 'radio':
            choice = v if str(v).startswith('/') else f'/{v}'
            if f.get('options') and choice not in f['options']:
                raise SystemExit(f'{name}: {v!r} is not one of {f["options"]}')
            resolved[name] = choice
        elif f['kind'] in ('combo', 'list') and f.get('options') and str(v) not in f['options']:
            raise SystemExit(f'{name}: {v!r} is not one of {f["options"]}')
        else:
            resolved[name] = '' if v is None else str(v)
    for page in writer.pages:
        writer.update_page_form_field_values(page, resolved, auto_regenerate=False, flatten=flatten)
    if flatten:
        # The values are drawn into the pages now: drop the fields themselves.
        writer.remove_annotations(subtypes='/Widget')
        if '/AcroForm' in writer._root_object:
            del writer._root_object[NameObject('/AcroForm')]
    else:
        writer.set_need_appearances_writer(True)
    with open(out_path, 'wb') as f:
        writer.write(f)
    return resolved


def overlay(path, items, out_path):
    from pdfgen import Canvas
    reader = PdfReader(path)
    writer = PdfWriter(clone_from=reader)
    by_page = {}
    for it in items:
        by_page.setdefault(int(it.get('page', 1)), []).append(it)
    for pno, its in by_page.items():
        page = writer.pages[pno - 1]
        box = page.mediabox
        c = Canvas(size=(float(box.width), float(box.height)))
        ox, oy = float(box.left), float(box.bottom)
        for it in its:
            x, y = float(it['x']) - ox, float(it['y']) - oy
            size = float(it.get('size', 10))
            if it.get('check'):
                c.text(x, y - size * 0.35, 'X', font='Helvetica-Bold', size=size, color=it.get('color', '000000'), align='center')
            else:
                c.text(x, y, str(it['text']), font=it.get('font', 'Helvetica'), size=size,
                       color=it.get('color', '000000'), align=it.get('align', 'left'))
        stamp = PdfReader(io.BytesIO(c.to_bytes())).pages[0]
        page.merge_translated_page(stamp, ox, oy) if (ox or oy) else page.merge_page(stamp)
    with open(out_path, 'wb') as f:
        writer.write(f)


def main(argv):
    if len(argv) >= 2 and argv[0] == 'fields':
        fs = fields(argv[1])
        if '--json' in argv:
            print(json.dumps(fs, indent=2))
        elif not fs:
            print('no fillable fields: use overlay, with positions from pdf_read.py --positions')
        else:
            for f in fs:
                extra = f'  options {f["options"]}' if f.get('options') else ''
                tip = f'  "{f["tooltip"]}"' if f.get('tooltip') else ''
                print(f'p{f["page"]} {f["kind"]:9} {f["name"]!r} = {f["value"]!r} at {f["rects"][0]}{extra}{tip}')
        return 0
    if len(argv) >= 4 and argv[0] == 'fill':
        with open(argv[2], encoding='utf-8') as fh:
            values = json.load(fh)
        done = fill(argv[1], values, argv[3], flatten='--flatten' in argv)
        print(f'filled {len(done)} field(s); wrote {argv[3]}')
        return 0
    if len(argv) >= 4 and argv[0] == 'overlay':
        with open(argv[2], encoding='utf-8') as fh:
            items = json.load(fh)
        overlay(argv[1], items, argv[3])
        print(f'wrote {len(items)} item(s) onto {argv[3]}')
        return 0
    print(__doc__.strip())
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
