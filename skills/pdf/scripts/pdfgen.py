# SPDX-License-Identifier: GPL-3.0-or-later
"""pdfgen.py: write PDFs in pure Python, with the PDF standard fonts (Helvetica, Times,
Courier): no reportlab, no fonts to embed. Text is encoded as Windows-1252 (Western
European: accents, curly quotes, dashes, €, •); other characters become '?' with a
warning. For Greek, Cyrillic, CJK or emoji use matplotlib's PDF output instead.

A flowing document, laid out for you:

    import sys; sys.path.insert(0, '/agent/skills/pdf/scripts')
    from pdfgen import Document
    doc = Document(size='A4', margin=56, font='Helvetica', font_size=10.5,
                   title='Report', author='Me', footer='Page {page} of {pages}')
    doc.heading('Quarterly report', 1)
    doc.paragraph('Revenue grew **12%**, led by *the North*. See `table 1`.')
    doc.bullets(['First point', 'Second point', ['a sub-point']])
    doc.bullets(['Step one', 'Step two'], numbered=True)
    doc.table([['Region', 'Revenue'], ['North', '4.1'], ['South', '3.2']],
              widths=[3, 1], align=['left', 'right'])
    doc.image('chart.png', width=400)      # PNG, JPEG, GIF ... (Pillow); points
    doc.rule(); doc.spacer(12); doc.page_break()
    doc.save('report.pdf')

Shapes and text at exact positions (points from the bottom-left; 72 points = 1 inch):

    from pdfgen import Canvas
    c = Canvas(size='Letter')
    c.text(72, 700, 'Hello', font='Helvetica-Bold', size=14, color='1F3A5F', align='left')
    c.rect(72, 600, 200, 50, fill='EEEEEE', stroke='999999'); c.line(72, 590, 272, 590)
    c.image('logo.png', 400, 700, w=120); c.link(72, 700, 40, 14, 'https://example.com')
    c.new_page(); ...; c.save('out.pdf')

Command:  python pdfgen.py md IN.md OUT.pdf [--size A4|Letter] [--font Helvetica|Times]
          [--title T] [--author A] [--no-page-numbers]
Markdown: # headings, paragraphs, - and 1. lists (indent 2 spaces to nest), **bold**,
*italic*, `code`, | tables |, ``` code blocks, ---, ![alt](image.png), and
<!-- pagebreak --> for a page break.
"""

import io
import re
import sys
import zlib

SIZES = {'A4': (595.28, 841.89), 'Letter': (612.0, 792.0), 'Legal': (612.0, 1008.0),
         'A3': (841.89, 1190.55), 'A5': (419.53, 595.28)}


def _w(s):
    return [0] * 32 + [int(x) for x in s.split()]


# Glyph widths (1/1000 em) for Windows-1252 codes 32..255, from Adobe's core font metrics.
WIDTHS = {
    'Helvetica': _w('278 278 355 556 556 889 667 191 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 278 278 584 584 584 556 1015 667 667 722 722 667 611 778 722 278 500 667 556 833 722 778 667 778 722 667 611 722 667 944 667 667 611 278 278 278 469 556 333 556 556 500 556 556 278 556 556 222 222 500 222 833 556 556 556 556 333 500 278 556 500 722 500 500 500 334 260 334 584 0 556 0 222 556 333 1000 556 556 333 1000 667 333 1000 0 611 0 0 222 222 333 333 350 556 1000 333 1000 500 333 944 0 500 667 278 333 556 556 556 556 260 556 333 737 370 556 584 333 737 333 400 584 333 333 333 556 537 278 333 333 365 556 834 834 834 611 667 667 667 667 667 667 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 500 556 556 556 556 278 278 278 278 556 556 556 556 556 556 556 584 611 556 556 556 556 500 556 500'),
    'Helvetica-Bold': _w('278 333 474 556 556 889 722 238 333 333 389 584 278 333 278 278 556 556 556 556 556 556 556 556 556 556 333 333 584 584 584 611 975 722 722 722 722 667 611 778 722 278 556 722 611 833 722 778 667 778 722 667 611 722 667 944 667 667 611 333 278 333 584 556 333 556 611 556 611 556 333 611 611 278 278 556 278 889 611 611 611 611 389 556 333 611 556 778 556 556 500 389 280 389 584 0 556 0 278 556 500 1000 556 556 333 1000 667 333 1000 0 611 0 0 278 278 500 500 350 556 1000 333 1000 556 333 944 0 500 667 278 333 556 556 556 556 280 556 333 737 370 556 584 333 737 333 400 584 333 333 333 611 556 278 333 333 365 556 834 834 834 611 722 722 722 722 722 722 1000 722 667 667 667 667 278 278 278 278 722 722 778 778 778 778 778 584 778 722 722 722 722 667 667 611 556 556 556 556 556 556 889 556 556 556 556 556 278 278 278 278 611 611 611 611 611 611 611 584 611 611 611 611 611 556 611 556'),
    'Times-Roman': _w('250 333 408 500 500 833 778 180 333 333 500 564 250 333 250 278 500 500 500 500 500 500 500 500 500 500 278 278 564 564 564 444 921 722 667 667 722 611 556 722 722 333 389 722 611 889 722 722 556 722 667 556 611 722 722 944 722 722 611 333 278 333 469 500 333 444 500 444 500 444 333 500 500 278 278 500 278 778 500 500 500 500 333 389 278 500 500 722 500 500 444 480 200 480 541 0 500 0 333 500 444 1000 500 500 333 1000 556 333 889 0 611 0 0 333 333 444 444 350 500 1000 333 980 389 333 722 0 444 722 250 333 500 500 500 500 200 500 333 760 276 500 564 333 760 333 400 564 300 300 333 500 453 250 333 300 310 500 750 750 750 444 722 722 722 722 722 722 889 667 611 611 611 611 333 333 333 333 722 722 722 722 722 722 722 564 722 722 722 722 722 722 556 500 444 444 444 444 444 444 667 444 444 444 444 444 278 278 278 278 500 500 500 500 500 500 500 564 500 500 500 500 500 500 500 500'),
    'Times-Bold': _w('250 333 555 500 500 1000 833 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 930 722 667 722 722 667 611 778 778 389 500 778 667 944 722 778 611 778 722 556 667 722 722 1000 722 722 667 333 278 333 581 500 333 500 556 444 556 444 333 500 556 278 333 556 278 833 556 500 556 556 444 389 333 556 500 722 500 500 444 394 220 394 520 0 500 0 333 500 500 1000 500 500 333 1000 556 333 1000 0 667 0 0 333 333 500 500 350 500 1000 333 1000 389 333 722 0 444 722 250 333 500 500 500 500 220 500 333 747 300 500 570 333 747 333 400 570 300 300 333 556 540 250 333 300 330 500 750 750 750 500 722 722 722 722 722 722 1000 722 667 667 667 667 389 389 389 389 722 722 778 778 778 778 778 570 778 722 722 722 722 722 611 556 500 500 500 500 500 500 722 444 444 444 444 444 278 278 278 278 500 556 500 500 500 500 500 570 500 556 556 556 556 500 556 500'),
    'Times-Italic': _w('250 333 420 500 500 833 778 214 333 333 500 675 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 675 675 675 500 920 611 611 667 722 611 611 722 722 333 444 667 556 833 667 722 611 722 611 500 556 722 611 833 611 556 556 389 278 389 422 500 333 500 500 444 500 444 278 500 500 278 278 444 278 722 500 500 500 500 389 389 278 500 444 667 444 444 389 400 275 400 541 0 500 0 333 500 556 889 500 500 333 1000 500 333 944 0 556 0 0 333 333 556 556 350 500 889 333 980 389 333 667 0 389 556 250 389 500 500 500 500 275 500 333 760 276 500 675 333 760 333 400 675 300 300 333 500 523 250 333 300 310 500 750 750 750 500 611 611 611 611 611 611 889 667 611 611 611 611 333 333 333 333 722 667 722 722 722 722 722 675 722 722 722 722 722 556 611 500 500 500 500 500 500 500 667 444 444 444 444 444 278 278 278 278 500 500 500 500 500 500 500 675 500 500 500 500 500 444 500 444'),
    'Times-BoldItalic': _w('250 389 555 500 500 833 778 278 333 333 500 570 250 333 250 278 500 500 500 500 500 500 500 500 500 500 333 333 570 570 570 500 832 667 667 667 722 667 667 722 778 389 500 667 611 889 722 722 611 722 667 556 611 722 667 889 667 611 611 333 278 333 570 500 333 500 500 444 500 444 333 500 556 278 278 500 278 778 556 500 500 500 389 389 278 556 444 667 500 444 389 348 220 348 570 0 500 0 333 500 500 1000 500 500 333 1000 556 333 944 0 611 0 0 333 333 500 500 350 500 1000 333 1000 389 333 722 0 389 611 250 389 500 500 500 500 220 500 333 747 266 500 606 333 747 333 400 570 300 300 333 576 500 250 333 300 300 500 750 750 750 500 667 667 667 667 667 667 944 667 667 667 667 667 389 389 389 389 722 722 722 722 722 722 722 570 722 722 722 722 722 611 611 500 500 500 500 500 500 500 722 444 444 444 444 444 278 278 278 278 500 556 500 500 500 500 500 570 500 556 556 556 556 444 500 444'),
}
WIDTHS['Helvetica-Oblique'] = WIDTHS['Helvetica']
WIDTHS['Helvetica-BoldOblique'] = WIDTHS['Helvetica-Bold']
for _c in ('Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'):
    WIDTHS[_c] = [600] * 256

FAMILIES = {
    'Helvetica': ('Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'),
    'Times': ('Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'),
    'Courier': ('Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'),
}
_warned = set()



def encode(s):
    """Text as Windows-1252 bytes; what it can't hold becomes '?', said once on stderr."""
    s = s.replace('\u00a0', ' ').replace('\t', '    ')
    out = s.encode('cp1252', errors='replace')
    if b'?' in out and out.count(b'?') != s.count('?'):
        bad = {ch for ch in s if ch != '?' and ch.encode('cp1252', errors='replace') == b'?'}
        new = bad - _warned
        if new:
            _warned.update(new)
            print(f'pdfgen: these characters are not in the standard fonts and print as "?": '
                  f'{"".join(sorted(new))} (use matplotlib for such text)', file=sys.stderr)
    return out


def text_width(s, font='Helvetica', size=10):
    """Width of s in points."""
    w = WIDTHS[font]
    return sum(w[b] for b in encode(s)) * size / 1000


def _color(c):
    """'1F3A5F', '#1F3A5F', (r, g, b) in 0..1 or 0..255 -> 'r g b'."""
    if c is None:
        return None
    if isinstance(c, str):
        c = c.lstrip('#')
        c = tuple(int(c[i:i + 2], 16) / 255 for i in (0, 2, 4))
    elif max(c) > 1:
        c = tuple(x / 255 for x in c)
    return ' '.join(f'{x:.3f}' for x in c)


def _literal(b):
    return b'(' + b.replace(b'\\', b'\\\\').replace(b'(', b'\\(').replace(b')', b'\\)').replace(b'\r', b'\\r') + b')'


def _num(x):
    return f'{x:.2f}'.rstrip('0').rstrip('.') if isinstance(x, float) else str(x)


class Canvas:
    """Pages of drawing, written as one PDF."""

    def __init__(self, size='A4', title=None, author=None, subject=None):
        self.size = SIZES[size] if isinstance(size, str) else tuple(size)
        self.pages = []           # [{'size', 'ops': [bytes], 'images': set, 'links': []}]
        self.fonts = {}           # name -> resource name
        self.images = []          # [(key, dict)]
        self._image_keys = {}
        self.info = {'Title': title, 'Author': author, 'Subject': subject, 'Producer': 'pdfgen.py'}
        self.new_page()

    @property
    def page(self):
        return self.pages[-1]

    @property
    def width(self):
        return self.page['size'][0]

    @property
    def height(self):
        return self.page['size'][1]

    def new_page(self, size=None):
        size = SIZES[size] if isinstance(size, str) else (tuple(size) if size else self.size)
        self.pages.append({'size': size, 'ops': [], 'images': set(), 'links': []})
        return len(self.pages)

    def _font(self, name):
        if name not in WIDTHS:
            raise ValueError(f'unknown font {name!r}: use one of {", ".join(sorted(WIDTHS))}')
        if name not in self.fonts:
            self.fonts[name] = f'F{len(self.fonts) + 1}'
        return self.fonts[name]

    def text(self, x, y, s, font='Helvetica', size=10, color=None, align='left', page=None):
        """One line of text with its baseline at y. align: left, center or right of x.
        page: draw on that page (1-based) rather than the last one."""
        if align != 'left':
            w = text_width(s, font, size)
            x -= w / 2 if align == 'center' else w
        op = f'BT /{self._font(font)} {_num(size)} Tf '
        if color is not None:
            op += f'{_color(color)} rg '
        op = op.encode() + f'{_num(x)} {_num(y)} Td '.encode() + _literal(encode(s)) + b' Tj ET'
        (self.pages[page - 1] if page else self.page)['ops'].append(op)

    def line(self, x1, y1, x2, y2, width=0.75, color='000000'):
        self.page['ops'].append(f'q {_num(width)} w {_color(color)} RG {_num(x1)} {_num(y1)} m '
                                f'{_num(x2)} {_num(y2)} l S Q'.encode())

    def rect(self, x, y, w, h, fill=None, stroke='000000', width=0.75):
        """A rectangle from its bottom-left corner; fill and stroke colours or None."""
        ops = 'q '
        if fill is not None:
            ops += f'{_color(fill)} rg '
        if stroke is not None:
            ops += f'{_num(width)} w {_color(stroke)} RG '
        paint = 'B' if fill is not None and stroke is not None else 'f' if fill is not None else 'S'
        self.page['ops'].append(f'{ops}{_num(x)} {_num(y)} {_num(w)} {_num(h)} re {paint} Q'.encode())

    def link(self, x, y, w, h, url):
        """A clickable area (bottom-left corner, size) opening url."""
        self.page['links'].append((x, y, w, h, url))


    def _load_image(self, src):
        key = src if isinstance(src, str) else id(src)
        if key in self._image_keys:
            return self._image_keys[key]
        from PIL import Image
        im = Image.open(src) if isinstance(src, (str, io.IOBase)) else src
        w, h = im.size
        entry = {'w': w, 'h': h}
        raw = None
        if getattr(im, 'format', None) == 'JPEG' and im.mode in ('RGB', 'L', 'CMYK') and isinstance(src, str):
            with open(src, 'rb') as f:
                raw = f.read()
            entry.update(filter='DCTDecode', data=raw, bpc=8,
                         cs={'RGB': 'DeviceRGB', 'L': 'DeviceGray', 'CMYK': 'DeviceCMYK'}[im.mode],
                         decode='[1 0 1 0 1 0 1 0]' if im.mode == 'CMYK' else None)
        else:
            if im.mode in ('P', 'LA', 'PA') or (im.mode == 'P' and 'transparency' in im.info):
                im = im.convert('RGBA')
            if im.mode == 'RGBA':
                alpha = im.getchannel('A')
                entry['smask'] = zlib.compress(alpha.tobytes())
                im = im.convert('RGB')
            elif im.mode not in ('RGB', 'L'):
                im = im.convert('RGB')
            entry.update(filter='FlateDecode', data=zlib.compress(im.tobytes()), bpc=8,
                         cs='DeviceRGB' if im.mode == 'RGB' else 'DeviceGray', decode=None)
        name = f'Im{len(self.images) + 1}'
        self.images.append((name, entry))
        self._image_keys[key] = (name, entry)
        return name, entry

    def image(self, src, x, y, w=None, h=None):
        """A picture (path or PIL image) with its bottom-left corner at x, y. Give w or h (points)
        to keep its proportions, both to stretch it, neither for 72 dpi. Returns (w, h)."""
        name, e = self._load_image(src)
        if w is None and h is None:
            w, h = e['w'], e['h']
        elif h is None:
            h = w * e['h'] / e['w']
        elif w is None:
            w = h * e['w'] / e['h']
        self.page['images'].add(name)
        self.page['ops'].append(f'q {_num(w)} 0 0 {_num(h)} {_num(x)} {_num(y)} cm /{name} Do Q'.encode())
        return w, h

    def image_size(self, src):
        _name, e = self._load_image(src)
        return e['w'], e['h']

    def to_bytes(self):
        objs = []                       # index + 1 is the object number

        def add(body):
            objs.append(body)
            return len(objs)

        def stream(dict_, data):
            return dict_.encode() + f' /Length {len(data)} >>\nstream\n'.encode() + data + b'\nendstream'

        catalog = add(None)
        pages_id = add(None)
        font_ids = {}
        for name, res in self.fonts.items():
            enc = '' if name.startswith('Symbol') else ' /Encoding /WinAnsiEncoding'
            font_ids[res] = add(f'<< /Type /Font /Subtype /Type1 /BaseFont /{name}{enc} >>'.encode())
        image_ids = {}
        for name, e in self.images:
            extra = ''
            if e.get('smask') is not None:
                sm = add(stream(f'<< /Type /XObject /Subtype /Image /Width {e["w"]} /Height {e["h"]} '
                                '/ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode', e['smask']))
                extra += f' /SMask {sm} 0 R'
            if e.get('decode'):
                extra += f' /Decode {e["decode"]}'
            image_ids[name] = add(stream(
                f'<< /Type /XObject /Subtype /Image /Width {e["w"]} /Height {e["h"]} /ColorSpace /{e["cs"]} '
                f'/BitsPerComponent {e["bpc"]} /Filter /{e["filter"]}{extra}', e['data']))
        fonts = ' '.join(f'/{r} {i} 0 R' for r, i in font_ids.items())
        kids = []
        for p in self.pages:
            content = zlib.compress(b'\n'.join(p['ops']))
            cid = add(stream('<< /Filter /FlateDecode', content))
            xobj = ' '.join(f'/{n} {image_ids[n]} 0 R' for n in sorted(p['images']))
            annots = []
            for (x, y, w, h, url) in p['links']:
                annots.append(add(b'<< /Type /Annot /Subtype /Link /Border [0 0 0] /Rect ['
                                  + f'{_num(x)} {_num(y)} {_num(x + w)} {_num(y + h)}'.encode()
                                  + b'] /A << /S /URI /URI ' + _literal(url.encode('latin-1', 'replace')) + b' >> >>'))
            res = f'/Font << {fonts} >>' + (f' /XObject << {xobj} >>' if xobj else '')
            annot = f' /Annots [{" ".join(f"{a} 0 R" for a in annots)}]' if annots else ''
            kids.append(add(f'<< /Type /Page /Parent {pages_id} 0 R /MediaBox [0 0 {_num(p["size"][0])} '
                            f'{_num(p["size"][1])}] /Resources << {res} >> /Contents {cid} 0 R{annot} >>'.encode()))
        objs[catalog - 1] = f'<< /Type /Catalog /Pages {pages_id} 0 R >>'.encode()
        objs[pages_id - 1] = f'<< /Type /Pages /Kids [{" ".join(f"{k} 0 R" for k in kids)}] /Count {len(kids)} >>'.encode()
        info = b'<< ' + b' '.join(f'/{k} '.encode() + _literal(encode(v)) for k, v in self.info.items() if v) + b' >>'
        info_id = add(info)
        out = io.BytesIO()
        out.write(b'%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
        offsets = []
        for i, body in enumerate(objs, 1):
            offsets.append(out.tell())
            out.write(f'{i} 0 obj\n'.encode() + body + b'\nendobj\n')
        xref = out.tell()
        out.write(f'xref\n0 {len(objs) + 1}\n0000000000 65535 f \n'.encode())
        for off in offsets:
            out.write(f'{off:010d} 00000 n \n'.encode())
        out.write(f'trailer\n<< /Size {len(objs) + 1} /Root {catalog} 0 R /Info {info_id} 0 R >>\n'
                  f'startxref\n{xref}\n%%EOF\n'.encode())
        return out.getvalue()

    def save(self, path):
        with open(path, 'wb') as f:
            f.write(self.to_bytes())
        return path



# ---- a flowing document ------------------------------------------------------------------

INLINE = re.compile(r'(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))')


def spans(text, plain=False):
    """Inline markup to [(text, bold, italic, code, url)]: **bold**, *italic*, `code`, [text](url)."""
    if plain:
        return [(text, False, False, False, None)]
    out = []
    for part in INLINE.split(text):
        if not part:
            continue
        if part.startswith('**') and part.endswith('**') and len(part) > 4:
            out.append((part[2:-2], True, False, False, None))
        elif part.startswith('`') and part.endswith('`') and len(part) > 2:
            out.append((part[1:-1], False, False, True, None))
        elif part.startswith('*') and part.endswith('*') and len(part) > 2:
            out.append((part[1:-1], False, True, False, None))
        elif part.startswith('[') and '](' in part:
            label, url = part[1:-1].split('](', 1)
            out.append((label, False, False, False, url))
        else:
            out.append((part, False, False, False, None))
    return out


class Document:
    """Headings, paragraphs, lists, tables and pictures, flowed onto pages."""

    def __init__(self, size='A4', margin=56, font='Helvetica', font_size=10.5, leading=1.35,
                 color='222222', accent='1F3A5F', title=None, author=None, subject=None,
                 footer='Page {page} of {pages}'):
        self.c = Canvas(size, title=title, author=author, subject=subject)
        if isinstance(margin, (int, float)):
            margin = (margin,) * 4             # top, right, bottom, left
        self.mt, self.mr, self.mb, self.ml = margin
        self.family = FAMILIES[font] if font in FAMILIES else FAMILIES['Helvetica']
        self.mono = FAMILIES['Courier']
        self.fs, self.leading, self.color, self.accent = font_size, leading, color, accent
        self.footer = footer
        self.y = self.c.height - self.mt

    # geometry
    @property
    def left(self):
        return self.ml

    @property
    def width(self):
        return self.c.width - self.ml - self.mr

    def page_break(self):
        self.c.new_page()
        self.y = self.c.height - self.mt

    def need(self, h):
        """Start a new page unless h points fit below the cursor."""
        if self.y - h < self.mb and self.y < self.c.height - self.mt - 1:
            self.page_break()

    def spacer(self, h):
        self.y -= h

    def _font(self, bold, italic, code):
        fam = self.mono if code else self.family
        return fam[(1 if bold else 0) + (2 if italic else 0)]


    def wrap(self, text, width, size, bold=False, italic=False, plain=False, mono=False):
        """Lines of [(text, font, url, x)] that fit width, from inline-marked-up text."""
        lines, line, x, space = [], [], 0.0, None
        for chunk, b, i, code, url in spans(text, plain):
            font = self._font(bold or b, italic or i, code or mono)
            for tok in re.findall(r'\n|[ \t]+|[^ \t\n]+', chunk):
                if tok == '\n':
                    lines.append(line)
                    line, x, space = [], 0.0, None
                    continue
                if tok.isspace():
                    space = (font, text_width(' ', font, size)) if line else None
                    continue
                w = text_width(tok, font, size)
                sw = space[1] if space else 0.0
                if line and x + sw + w > width:
                    lines.append(line)
                    line, x, sw = [], 0.0, 0.0
                while w > width and len(tok) > 1:      # a word longer than the line
                    k = len(tok)
                    while k > 1 and text_width(tok[:k], font, size) > width - x:
                        k -= 1
                    line.append((tok[:k], font, url, x))
                    lines.append(line)
                    line, x, sw = [], 0.0, 0.0
                    tok = tok[k:]
                    w = text_width(tok, font, size)
                # Words of one font go out as one string, with real spaces, so that viewers'
                # search and copy (and text extraction) see the words apart.
                if line and sw and line[-1][1] == font and line[-1][2] == url:
                    prev = line[-1]
                    line[-1] = (prev[0] + ' ' + tok, font, url, prev[3])
                else:
                    if line and sw:
                        prev = line[-1]
                        line[-1] = (prev[0] + ' ', prev[1], prev[2], prev[3])
                    line.append((tok, font, url, x + sw))
                x += sw + w
                space = None
        if line or not lines:
            lines.append(line)
        return lines

    def _draw(self, lines, x0, size, color, align='left', width=None, line_height=None):
        lh = line_height or size * self.leading
        width = width if width is not None else self.width
        for line in lines:
            self.need(lh)
            base = self.y - lh + (lh - size) / 2 + size * 0.22
            end = (line[-1][3] + text_width(line[-1][0], line[-1][1], size)) if line else 0
            shift = (width - end) if align == 'right' else (width - end) / 2 if align == 'center' else 0
            for tok, font, url, x in line:
                self.c.text(x0 + shift + x, base, tok, font=font, size=size, color=color)
                if url:
                    w = text_width(tok, font, size)
                    self.c.line(x0 + shift + x, base - 1.5, x0 + shift + x + w, base - 1.5, 0.5, self.accent)
                    self.c.link(x0 + shift + x, base - 2, w, size + 2, url)
            self.y -= lh

    def paragraph(self, text, size=None, bold=False, italic=False, color=None, align='left',
                  indent=0, space_after=None, plain=False):
        """A paragraph with **bold**, *italic*, `code` and [links](https://...) (plain=True: none)."""
        size = size or self.fs
        lines = self.wrap(text, self.width - indent, size, bold, italic, plain)
        self._draw(lines, self.left + indent, size, color or self.color, align, self.width - indent)
        self.y -= self.fs * 0.6 if space_after is None else space_after

    def heading(self, text, level=1):
        size = {1: self.fs * 2.0, 2: self.fs * 1.45, 3: self.fs * 1.2}.get(level, self.fs * 1.05)
        before = {1: 0.9, 2: 0.8, 3: 0.6}.get(level, 0.5) * size
        if self.y < self.c.height - self.mt - 1:
            self.y -= before
        # keep a heading with what follows it
        self.need(size * self.leading * 2 + self.fs * self.leading * 2)
        lines = self.wrap(text, self.width, size, bold=True)
        self._draw(lines, self.left, size, self.accent if level <= 2 else self.color)
        if level == 1:
            self.c.line(self.left, self.y + 2, self.left + self.width, self.y + 2, 0.6, 'BBBBBB')
            self.y -= 4
        self.y -= size * 0.35

    def bullets(self, items, numbered=False, level=0, start=1):
        """A list; an item that is a list nests under the item before it."""
        size, n = self.fs, start
        indent = 16 + level * 16
        for item in items:
            if isinstance(item, (list, tuple)):
                self.bullets(item, numbered, level + 1)
                continue
            mark = f'{n}.' if numbered else ('•' if level % 2 == 0 else '–')
            lines = self.wrap(str(item), self.width - indent - 4, size)
            self.need(size * self.leading)
            base = self.y - size * self.leading + (size * self.leading - size) / 2 + size * 0.22
            self.c.text(self.left + indent - 4, base, mark, font=self.family[0], size=size, color=self.color, align='right')
            self._draw(lines, self.left + indent + 2, size, self.color, width=self.width - indent - 2)
            self.y -= size * 0.25
            n += 1
        if level == 0:
            self.y -= self.fs * 0.4

    def code(self, text, size=None):
        """Monospaced text, kept as written, on a light background."""
        size = size or self.fs * 0.9
        lh = size * 1.3
        for raw in text.rstrip('\n').split('\n'):
            indent = len(raw) - len(raw.lstrip(' '))
            lines = self.wrap(raw.lstrip(' ') or ' ', self.width - 12 - indent * size * 0.6, size, plain=True, mono=True)
            for line in lines:
                line = [(t, f, None, x + indent * size * 0.6) for t, f, _u, x in line]
                self.need(lh)
                self.c.rect(self.left, self.y - lh, self.width, lh, fill='F3F4F6', stroke=None)
                self._draw([line], self.left + 6, size, '333333', line_height=lh, width=self.width - 12)
        self.y -= self.fs * 0.6

    def rule(self, color='CCCCCC'):
        self.need(10)
        self.y -= 5
        self.c.line(self.left, self.y, self.left + self.width, self.y, 0.6, color)
        self.y -= 7


    def table(self, rows, widths=None, header=True, align=None, size=None, zebra=True,
              header_fill='E5E9F0', grid='C8CDD5'):
        """A table of strings (inline markup allowed). widths: relative column widths;
        align: 'left', 'right' or 'center' per column. The header repeats on each page."""
        if not rows:
            return
        size = size or self.fs * 0.95
        ncol = max(len(r) for r in rows)
        rows = [[('' if v is None else str(v)) for v in r] + [''] * (ncol - len(r)) for r in rows]
        rel = widths or [1] * ncol
        colw = [self.width * w / sum(rel) for w in rel]
        align = align or ['left'] * ncol
        pad, lh = 4, size * 1.3

        def layout(row, bold):
            cells = [self.wrap(v, colw[i] - 2 * pad, size, bold=bold) for i, v in enumerate(row)]
            return cells, max(len(c) for c in cells) * lh + 2 * pad

        def draw(cells, h, fill, bold):
            x = self.left
            if fill:
                self.c.rect(self.left, self.y - h, self.width, h, fill=fill, stroke=None)
            for i, lines in enumerate(cells):
                saved = self.y
                self.y -= pad
                self._draw(lines, x + pad, size, self.color, align[i], colw[i] - 2 * pad, lh)
                self.y = saved
                x += colw[i]
            x = self.left
            for w in colw[:-1]:
                x += w
                self.c.line(x, self.y, x, self.y - h, 0.5, grid)
            self.c.line(self.left, self.y - h, self.left + self.width, self.y - h, 0.5, grid)
            self.y -= h

        def top_line():
            self.c.line(self.left, self.y, self.left + self.width, self.y, 0.5, grid)

        head = layout(rows[0], True) if header else None
        body = rows[1:] if header else rows
        self.need((head[1] if head else 0) + lh + 2 * pad)
        top_line()
        if head:
            draw(head[0], head[1], header_fill, True)
        for k, row in enumerate(body):
            cells, h = layout(row, False)
            if self.y - h < self.mb:
                self.page_break()
                top_line()
                if head:
                    draw(head[0], head[1], header_fill, True)
            draw(cells, h, 'F7F8FA' if zebra and k % 2 else None, False)
        self.y -= self.fs * 0.8

    def image(self, src, width=None, height=None, align='center', caption=None):
        """A picture in the flow, at most the text width (and the page's height)."""
        iw, ih = self.c.image_size(src)
        w = width or min(self.width, iw * 0.75)
        h = height or w * ih / iw
        room = self.c.height - self.mt - self.mb
        if h > room:
            w, h = w * room / h, room
        if w > self.width:
            w, h = self.width, h * self.width / w
        self.need(h + 4)
        x = self.left + {'left': 0, 'right': self.width - w}.get(align, (self.width - w) / 2)
        self.c.image(src, x, self.y - h, w, h)
        self.y -= h + 4
        if caption:
            self.paragraph(caption, size=self.fs * 0.85, italic=True, color='555555', align=align)
        else:
            self.y -= self.fs * 0.6

    def save(self, path):
        if self.footer:
            total = len(self.c.pages)
            for i, page in enumerate(self.c.pages, 1):
                self.c.text(page['size'][0] / 2, self.mb / 2, self.footer.format(page=i, pages=total),
                            font=self.family[0], size=self.fs * 0.8, color='777777', align='center', page=i)
        return self.c.save(path)


# ---- Markdown ----------------------------------------------------------------------------

def markdown(doc, text, base_dir='.'):
    """Lay simple Markdown out into doc (see the module's help for what is understood)."""
    import os
    lines = text.replace('\r\n', '\n').split('\n')
    para, i = [], 0

    def flush():
        if para:
            doc.paragraph(' '.join(s.strip() for s in para))
            para.clear()

    def list_items(start):
        """Nested items from consecutive list lines: (items, numbered, next index)."""
        root, stack, j, numbered = [], [], start, None
        while j < len(lines):
            m = re.match(r'^(\s*)([-*+]|\d+[.)])\s+(.*)$', lines[j])
            if not m:
                if stack and lines[j].strip() and lines[j].startswith('  '):
                    stack[-1][1][-1] += ' ' + lines[j].strip()     # a wrapped item continues
                    j += 1
                    continue
                break
            depth = len(m.group(1).expandtabs(4)) // 2
            if numbered is None:
                numbered = m.group(2)[0].isdigit()
            if not stack:
                stack.append((depth, root))
            while len(stack) > 1 and depth < stack[-1][0]:
                stack.pop()
            if depth > stack[-1][0]:
                sub = []
                stack[-1][1].append(sub)
                stack.append((depth, sub))
            stack[-1][1].append(m.group(3))
            j += 1
        return root, bool(numbered), j

    while i < len(lines):
        line = lines[i]
        s = line.strip()
        if s.startswith('```'):
            flush()
            j = i + 1
            while j < len(lines) and not lines[j].strip().startswith('```'):
                j += 1
            doc.code('\n'.join(lines[i + 1:j]))
            i = j + 1
            continue
        if not s:
            flush()
        elif s in ('<!-- pagebreak -->', '\\pagebreak', '<!-- page break -->'):
            flush()
            doc.page_break()
        elif re.match(r'^(-{3,}|\*{3,}|_{3,})$', s):
            flush()
            doc.rule()
        elif s.startswith('#'):
            flush()
            m = re.match(r'^(#{1,6})\s+(.*?)\s*#*$', s)
            doc.heading(m.group(2) if m else s.lstrip('#').strip(), len(m.group(1)) if m else 1)
        elif re.match(r'^\s*([-*+]|\d+[.)])\s+', line):
            flush()
            items, numbered, i = list_items(i)
            doc.bullets(items, numbered=numbered)
            continue
        elif s.startswith('|'):
            flush()
            rows, aligns = [], None
            while i < len(lines) and lines[i].strip().startswith('|'):
                cells = [c.strip() for c in lines[i].strip().strip('|').split('|')]
                if all(re.match(r'^:?-+:?$', c) for c in cells if c):
                    aligns = ['right' if c.endswith(':') and not c.startswith(':') else
                              'center' if c.startswith(':') and c.endswith(':') else 'left' for c in cells]
                else:
                    rows.append(cells)
                i += 1
            doc.table(rows, align=aligns)
            continue
        elif re.match(r'^!\[[^\]]*\]\([^)]+\)$', s):
            flush()
            alt, src = re.match(r'^!\[([^\]]*)\]\(([^)\s]+)', s).groups()
            path = src if os.path.isabs(src) else os.path.join(base_dir, src)
            doc.image(path, caption=alt or None)
        elif s.startswith('>'):
            flush()
            doc.paragraph(s.lstrip('> '), italic=True, color='555555', indent=14)
        else:
            para.append(line)
        i += 1
    flush()
    return doc


def main(argv):
    if len(argv) < 3 or argv[0] != 'md':
        print(__doc__.strip())
        return 2
    import os
    args = argv[3:]

    def opt(name, default=None):
        return args[args.index(name) + 1] if name in args else default

    with open(argv[1], encoding='utf-8') as f:
        text = f.read()
    title = opt('--title')
    if title is None:
        m = re.search(r'^#\s+(.+)$', text, re.M)
        title = m.group(1).strip() if m else None
    doc = Document(size=opt('--size', 'A4'), font=opt('--font', 'Helvetica'), title=title,
                   author=opt('--author'), footer=None if '--no-page-numbers' in args else 'Page {page} of {pages}')
    markdown(doc, text, os.path.dirname(os.path.abspath(argv[1])))
    doc.save(argv[2])
    print(f'wrote {argv[2]}: {len(doc.c.pages)} page(s)')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
