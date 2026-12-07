# SPDX-License-Identifier: GPL-3.0-or-later
"""pdf_read.py: what a PDF holds, with pypdf.

    python pdf_read.py FILE.pdf [--pages 1-3,7] [--layout] [--positions] [--password PW]

Prints the metadata, page count and sizes, form fields, links and images per page, and
each page's text.
  --layout     keep the text's layout (columns, tables) as far as spaces can
  --positions  each piece of text with where it starts on the page, in points from the
               bottom-left (72 points = 1 inch), its font size and font: to find where
               to write on a form that has no fields, or where a table's columns are
A scanned PDF has pictures of pages, not text: if a page prints no text, say so; there
is no OCR here.
"""

import os
import sys

from pypdf import PdfReader

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))


def page_numbers(spec, n):
    if not spec:
        return list(range(1, n + 1))
    out = []
    for part in spec.split(','):
        a, _, b = part.partition('-')
        a = int(a)
        b = int(b) if b else a
        out.extend(range(max(1, a), min(n, b) + 1))
    return out


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    args = argv[1:]

    def opt(name):
        return args[args.index(name) + 1] if name in args else None

    reader = PdfReader(argv[0])
    if reader.is_encrypted:
        try:
            import cryptography  # noqa: F401  (naming it here makes Pyodide load it)
            from pdf_aes import enable_aes
            enable_aes()
        except (ImportError, RuntimeError):
            pass
        try:
            ok = reader.decrypt(opt('--password') or '')
        except Exception as e:   # noqa: BLE001  (a missing AES library, say)
            print(f'{argv[0]} is encrypted and could not be opened: {e}')
            return 1
        if not ok:
            print(f'{argv[0]} is encrypted: pass --password')
            return 1
    meta = reader.metadata or {}
    n = len(reader.pages)
    print(f'{argv[0]}: {n} page(s), PDF {reader.pdf_header[5:]}'
          + (', encrypted' if reader.is_encrypted else ''))
    for key in ('/Title', '/Author', '/Subject', '/Creator', '/Producer', '/CreationDate'):
        if meta.get(key):
            print(f'  {key[1:]}: {meta.get(key)}')
    fields = reader.get_fields() or {}
    if fields:
        print(f'  form: {len(fields)} field(s) (pdf_forms.py fields lists them)')
    if reader.outline:
        print(f'  outline: {len(reader.outline)} top-level entr{"y" if len(reader.outline) == 1 else "ies"}')
    for i in page_numbers(opt('--pages'), n):
        page = reader.pages[i - 1]
        box = page.mediabox
        w, h = float(box.width), float(box.height)
        rot = page.get('/Rotate', 0)
        annots = page.get('/Annots') or []
        links = 0
        for a in annots:
            try:
                if a.get_object().get('/Subtype') == '/Link':
                    links += 1
            except Exception:   # noqa: BLE001
                pass
        try:
            images = len(page.images)
        except Exception:   # noqa: BLE001
            images = '?'
        print(f'\n--- page {i} ({w:.0f} x {h:.0f} pt{f", rotated {rot}" if rot else ""}'
              f'{f", {images} image(s)" if images else ""}{f", {links} link(s)" if links else ""}) ---')
        if '--positions' in args:
            pieces = []

            def visit(text, cm, tm, font, size):
                if text.strip():
                    x = tm[4] * cm[0] + tm[5] * cm[2] + cm[4]
                    y = tm[4] * cm[1] + tm[5] * cm[3] + cm[5]
                    name = (font or {}).get('/BaseFont', '') if hasattr(font, 'get') else ''
                    scale = (abs(tm[3] * cm[3]) or 1)
                    pieces.append((round(y, 1), round(x, 1), round(size * scale, 1), str(name).lstrip('/'), text.strip()))
            page.extract_text(visitor_text=visit)
            for y, x, size, name, text in sorted(pieces, key=lambda p: (-p[0], p[1])):
                print(f'x={x:7.1f} y={y:7.1f} {size:5.1f}pt {name[:20]:20} {text}')
        else:
            try:
                text = page.extract_text(extraction_mode='layout') if '--layout' in args else page.extract_text()
            except Exception as e:   # noqa: BLE001
                text = f'[could not extract text: {e}]'
            print(text.strip() or '[no text on this page: a scan or a picture? There is no OCR here.]')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
