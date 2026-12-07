# SPDX-License-Identifier: GPL-3.0-or-later
"""docx_tools.py: what python-docx leaves out, as functions to import and as commands.

Import it from your own script (put this folder on sys.path first):

    import sys; sys.path.insert(0, '/agent/skills/docx/scripts')
    from docx_tools import *

Opening
    open_document(path)                                     # Document() that also takes .dotx/.docm/.dotm
Text that spans runs
    replace_text(doc, old, new, count=None, author=None)   # keeps the first run's formatting;
                                                            # author= makes it a tracked change
    find_runs(doc, phrase) -> [(paragraph, [run elements])] # the runs that hold exactly the phrase
    comment_on(doc, phrase, text, author='', initials='')   # a comment anchored to the phrase
    accept_all_changes(doc)                                 # accept every tracked change
Fields and links
    add_hyperlink(paragraph, url, text)
    add_field(paragraph, 'PAGE')                            # any field code; Word fills it in
    add_page_number(paragraph, 'Page {PAGE} of {NUMPAGES}')
    add_toc(paragraph, levels='1-3')                        # a table of contents field
    update_fields_on_open(doc)                              # Word refreshes fields (TOC, pages) on open
Layout
    set_page(doc, size='A4' or 'Letter', landscape=False, margins=1.0)
    set_column_widths(table, [2.0, 1.5, 3.0])               # inches; sets the grid and every cell
    shade_cell(cell, 'D9E2F3')
    repeat_header(row)                                      # a header row repeated on each page
    restart_numbering(paragraph) / continue_numbering(paragraph, first)   # a new 1, 2, 3 list

Commands:
    python docx_tools.py replace IN OUT OLD NEW [--author NAME] [--count N]
    python docx_tools.py accept IN OUT
    python docx_tools.py comment IN OUT PHRASE TEXT [--author NAME] [--initials XY]
    python docx_tools.py fields IN OUT          # ask Word to update fields on open
    python docx_tools.py from-template IN.dotx OUT.docx
"""

import copy
import datetime
import sys

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.opc.part import XmlPart
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Mm
from docx.text.paragraph import Paragraph
from docx.text.run import Run

XML_SPACE = '{http://www.w3.org/XML/1998/namespace}space'
# Runs can sit inside these inside a paragraph; text in w:del is not shown.
RUN_HOLDERS = {qn('w:hyperlink'), qn('w:ins'), qn('w:smartTag'), qn('w:fldSimple'), qn('w:moveTo')}
STORY_PARTS = ('document', 'header', 'footer', 'footnotes', 'endnotes')

_next_id = [9000]


def _rev_id():
    _next_id[0] += 1
    return str(_next_id[0])


def _now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


# ---- opening ------------------------------------------------------------------------

def open_document(path):
    """Document(path) that also opens templates (.dotx) and macro-enabled files (.docm,
    .dotm), which python-docx refuses: their main part is read as a plain document's.
    Save the result as .docx (a .docm's macros don't survive that)."""
    import io
    import zipfile
    try:
        return Document(path)
    except ValueError as e:
        if 'content type' not in str(e):
            raise
    buf = io.BytesIO()
    with zipfile.ZipFile(path) as src, zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED) as out:
        for n in src.namelist():
            data = src.read(n)
            if n == '[Content_Types].xml':
                for kind in (b'wordprocessingml.template.main+xml', b'ms-word.template.macroEnabledTemplate.main+xml',
                             b'ms-word.document.macroEnabled.main+xml'):
                    data = data.replace(b'application/vnd.openxmlformats-officedocument.' + kind,
                                        b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')
                    data = data.replace(b'application/vnd.' + kind,
                                        b'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml')
            out.writestr(n, data)
    buf.seek(0)
    return Document(buf)


# ---- the document's stories ------------------------------------------------------

def story_elements(doc):
    """The root elements of the body, headers, footers, footnotes and endnotes."""
    seen = set()
    for part in doc.part.package.iter_parts():
        if not isinstance(part, XmlPart) or id(part) in seen:
            continue
        seen.add(id(part))
        name = str(part.partname).rsplit('/', 1)[-1]
        if name.startswith(STORY_PARTS):
            yield part._element


def paragraphs(doc):
    """Every w:p of every story, tables and text boxes included."""
    for root in story_elements(doc):
        yield from root.iter(qn('w:p'))


# ---- runs and their text -----------------------------------------------------------

def _pieces(r):
    """A run's children with the text each stands for."""
    out = []
    for c in r:
        if c.tag == qn('w:t'):
            out.append((c, c.text or ''))
        elif c.tag == qn('w:tab'):
            out.append((c, '\t'))
        elif c.tag in (qn('w:br'), qn('w:cr')):
            out.append((c, '\n'))
        elif c.tag == qn('w:noBreakHyphen'):
            out.append((c, '-'))
        else:
            out.append((c, ''))
    return out


def run_text(r):
    return ''.join(t for _, t in _pieces(r))


def text_runs(p):
    """The paragraph's visible runs, in order: its own, and those in hyperlinks or insertions."""
    out = []
    for c in p:
        if c.tag == qn('w:r'):
            out.append(c)
        elif c.tag in RUN_HOLDERS:
            out.extend(x for x in c.iter(qn('w:r')) if not _in_deletion(x, p))
    return out


def _in_deletion(r, stop):
    e = r.getparent()
    while e is not None and e is not stop:
        if e.tag in (qn('w:del'), qn('w:moveFrom')):
            return True
        e = e.getparent()
    return False


def paragraph_text(p):
    return ''.join(run_text(r) for r in text_runs(p))


def _set_t(t, text):
    t.text = text
    if text != text.strip():
        t.set(XML_SPACE, 'preserve')


def _split_run(r, k):
    """Split run r after k characters; return the new right-hand run (r keeps the left)."""
    right = OxmlElement('w:r')
    rpr = r.find(qn('w:rPr'))
    if rpr is not None:
        right.append(copy.deepcopy(rpr))
    pos = 0
    moving = False
    for child, text in _pieces(r):
        if child.tag == qn('w:rPr'):
            continue
        if moving:
            right.append(child)  # moves it
            continue
        if pos + len(text) <= k:
            pos += len(text)
            if pos == k and text:
                moving = True
            continue
        # k falls inside this piece: only w:t holds more than one character
        cut = k - pos
        t2 = OxmlElement('w:t')
        _set_t(t2, text[cut:])
        _set_t(child, text[:cut])
        right.append(t2)
        moving = True
        pos = k
    r.addnext(right)
    return right


def _isolate(p, start, end):
    """Split runs so that [start, end) of the paragraph's text is exactly some runs; return them."""
    def layout():
        spans, pos = [], 0
        for r in text_runs(p):
            n = len(run_text(r))
            spans.append((r, pos, pos + n))
            pos += n
        return spans
    for cut in (start, end):
        for r, a, b in layout():
            if a < cut < b:
                _split_run(r, cut - a)
                break
    return [r for r, a, b in layout() if a >= start and b <= end and b > a]


def find_runs(doc, phrase):
    """Every occurrence of phrase in one paragraph: [(paragraph element, [runs])], runs split to fit."""
    found = []
    for p in paragraphs(doc):
        text = paragraph_text(p)
        starts, i = [], text.find(phrase)
        while i >= 0 and phrase:
            starts.append(i)
            i = text.find(phrase, i + len(phrase))
        for s in reversed(starts):   # right to left: earlier offsets stay valid
            found.append((p, _isolate(p, s, s + len(phrase))))
    found.reverse()
    return found


def _set_run_text(r, text):
    for child in list(r):
        if child.tag != qn('w:rPr'):
            r.remove(child)
    lines = text.split('\n')
    for i, line in enumerate(lines):
        if i:
            r.append(OxmlElement('w:br'))
        parts = line.split('\t')
        for j, part in enumerate(parts):
            if j:
                r.append(OxmlElement('w:tab'))
            if part:
                t = OxmlElement('w:t')
                _set_t(t, part)
                r.append(t)


def _mark_deleted(runs, author, date):
    """Wrap runs in w:del (one per run) and turn their w:t into w:delText."""
    for r in runs:
        d = OxmlElement('w:del')
        d.set(qn('w:id'), _rev_id())
        d.set(qn('w:author'), author)
        d.set(qn('w:date'), date)
        r.addprevious(d)
        d.append(r)
        for t in r.findall(qn('w:t')):
            t.tag = qn('w:delText')


def _inserted(after, text, rpr, author, date):
    ins = OxmlElement('w:ins')
    ins.set(qn('w:id'), _rev_id())
    ins.set(qn('w:author'), author)
    ins.set(qn('w:date'), date)
    r = OxmlElement('w:r')
    if rpr is not None:
        r.append(copy.deepcopy(rpr))
    _set_run_text(r, text)
    ins.append(r)
    after.addnext(ins)
    return ins


def replace_text(doc, old, new, count=None, author=None):
    """Replace old with new in every story, across runs, keeping the first run's formatting.
    With author, the change is tracked (w:del and w:ins). Text split across paragraphs isn't found.
    Returns how many were replaced."""
    done = 0
    date = _now()
    for p, runs in find_runs(doc, old):
        if count is not None and done >= count:
            break
        if not runs:
            continue
        if author:
            rpr = runs[0].find(qn('w:rPr'))
            _mark_deleted(runs, author, date)
            if new:
                _inserted(runs[-1].getparent(), new, rpr, author, date)
        else:
            _set_run_text(runs[0], new)
            for r in runs[1:]:
                r.getparent().remove(r)
        done += 1
    return done


def insert_text_tracked(paragraph, text, author, after_phrase=None):
    """Add text as a tracked insertion: after after_phrase, or at the paragraph's end."""
    p = paragraph._p if hasattr(paragraph, '_p') else paragraph
    date = _now()
    if after_phrase:
        t = paragraph_text(p)
        i = t.find(after_phrase)
        if i < 0:
            raise ValueError(f'{after_phrase!r} is not in the paragraph')
        runs = _isolate(p, i, i + len(after_phrase))
        anchor = runs[-1]
        while anchor.getparent() is not p:
            anchor = anchor.getparent()
        return _inserted(anchor, text, runs[-1].find(qn('w:rPr')), author, date)
    runs = text_runs(p)
    rpr = runs[-1].find(qn('w:rPr')) if runs else None
    # A placeholder at the end to insert after, so an empty paragraph works too.
    anchor = OxmlElement('w:r')
    p.append(anchor)
    ins = _inserted(anchor, text, rpr, author, date)
    p.remove(anchor)
    return ins


def accept_all_changes(doc):
    """Accept every tracked change: insertions stay, deletions go, formatting changes keep the new."""
    n = 0
    for root in story_elements(doc):
        for tag in ('w:del', 'w:moveFrom'):
            for e in list(root.iter(qn(tag))):
                parent = e.getparent()
                if parent is None:
                    continue
                if parent.tag == qn('w:rPr'):   # a deleted paragraph mark: join with the next paragraph
                    p = parent.getparent().getparent()
                    parent.remove(e)
                    nxt = p.getnext()
                    if nxt is not None and nxt.tag == qn('w:p'):
                        for c in list(nxt):
                            if c.tag != qn('w:pPr'):
                                p.append(c)
                        nxt.getparent().remove(nxt)
                else:
                    parent.remove(e)
                n += 1
        for tag in ('w:ins', 'w:moveTo'):
            for e in list(root.iter(qn(tag))):
                parent = e.getparent()
                if parent is None:
                    continue
                if parent.tag in (qn('w:rPr'), qn('w:trPr')):   # an inserted paragraph mark or row
                    parent.remove(e)
                else:
                    for c in list(e):
                        e.addprevious(c)
                    parent.remove(e)
                n += 1
        for tag in ('w:rPrChange', 'w:pPrChange', 'w:sectPrChange', 'w:tblPrChange', 'w:trPrChange',
                    'w:tcPrChange', 'w:tblGridChange', 'w:numberingChange', 'w:moveFromRangeStart',
                    'w:moveFromRangeEnd', 'w:moveToRangeStart', 'w:moveToRangeEnd'):
            for e in list(root.iter(qn(tag))):
                e.getparent().remove(e)
                n += 1
    return n


def comment_on(doc, phrase, text, author='', initials='', occurrence=0):
    """Anchor a comment to an occurrence of phrase (python-docx's add_comment). Returns the comment."""
    found = find_runs(doc, phrase)
    if len(found) <= occurrence:
        raise ValueError(f'{phrase!r} was not found (occurrence {occurrence})')
    p, runs = found[occurrence]
    para = Paragraph(p, doc._body)
    first, last = Run(runs[0], para), Run(runs[-1], para)
    return doc.add_comment([first, last], text=text, author=author, initials=initials)


# ---- fields and links -------------------------------------------------------------

def add_hyperlink(paragraph, url, text, color='0563C1', underline=True):
    """An external link at the end of the paragraph."""
    rid = paragraph.part.relate_to(
        url, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', is_external=True)
    h = OxmlElement('w:hyperlink')
    h.set(qn('r:id'), rid)
    r = OxmlElement('w:r')
    rpr = OxmlElement('w:rPr')
    style = OxmlElement('w:rStyle')
    style.set(qn('w:val'), 'Hyperlink')
    rpr.append(style)
    if color:
        c = OxmlElement('w:color')
        c.set(qn('w:val'), color)
        rpr.append(c)
    if underline:
        u = OxmlElement('w:u')
        u.set(qn('w:val'), 'single')
        rpr.append(u)
    r.append(rpr)
    _set_run_text(r, text)
    h.append(r)
    paragraph._p.append(h)
    return h


def add_field(paragraph, instr, shown=''):
    """A field (PAGE, NUMPAGES, DATE, TOC ...) at the end of the paragraph, marked to be updated."""
    def fld(kind):
        r = OxmlElement('w:r')
        f = OxmlElement('w:fldChar')
        f.set(qn('w:fldCharType'), kind)
        if kind == 'begin':
            f.set(qn('w:dirty'), 'true')
        r.append(f)
        return r
    p = paragraph._p
    p.append(fld('begin'))
    r = OxmlElement('w:r')
    it = OxmlElement('w:instrText')
    it.set(XML_SPACE, 'preserve')
    it.text = f' {instr} '
    r.append(it)
    p.append(r)
    p.append(fld('separate'))
    r = OxmlElement('w:r')
    _set_run_text(r, shown or '1')
    p.append(r)
    p.append(fld('end'))
    return paragraph


def add_page_number(paragraph, template='Page {PAGE} of {NUMPAGES}'):
    """Text with PAGE / NUMPAGES / SECTIONPAGES fields, e.g. in a footer's paragraph."""
    import re
    for piece in re.split(r'(\{[A-Z]+\})', template):
        if not piece:
            continue
        if piece.startswith('{') and piece.endswith('}'):
            add_field(paragraph, piece[1:-1])
        else:
            paragraph.add_run(piece)
    return paragraph


def add_toc(paragraph, levels='1-3', shown='Right-click and choose Update Field to build the table of contents.'):
    """A table of contents from Heading 1..n. Word builds it when fields update (see update_fields_on_open)."""
    add_field(paragraph, f'TOC \\o "{levels}" \\h \\z \\u', shown)
    return paragraph


def update_fields_on_open(doc):
    """Ask Word to update every field when the file opens (it asks the user first)."""
    settings = doc.settings.element
    el = settings.find(qn('w:updateFields'))
    if el is None:
        el = OxmlElement('w:updateFields')
        settings.append(el)
    el.set(qn('w:val'), 'true')


# ---- layout ---------------------------------------------------------------------------

PAGE_SIZES = {'A4': (Mm(210), Mm(297)), 'Letter': (Inches(8.5), Inches(11)), 'Legal': (Inches(8.5), Inches(14)),
              'A3': (Mm(297), Mm(420)), 'A5': (Mm(148), Mm(210))}


def set_page(doc, size='A4', landscape=False, margins=1.0):
    """Page size, orientation and margins (inches) for every section."""
    w, h = PAGE_SIZES[size]
    for s in doc.sections:
        s.orientation = WD_ORIENT.LANDSCAPE if landscape else WD_ORIENT.PORTRAIT
        s.page_width, s.page_height = (h, w) if landscape else (w, h)
        if margins is not None:
            s.left_margin = s.right_margin = s.top_margin = s.bottom_margin = Inches(margins)


def set_column_widths(table, widths):
    """Column widths in inches: the table grid, each cell, and a fixed layout, so every viewer agrees."""
    table.autofit = False
    tbl = table._tbl
    tblpr = tbl.tblPr
    layout = tblpr.find(qn('w:tblLayout'))
    if layout is None:
        layout = OxmlElement('w:tblLayout')
        tblpr.append(layout)
    layout.set(qn('w:type'), 'fixed')
    tblw = tblpr.find(qn('w:tblW'))
    if tblw is None:
        tblw = OxmlElement('w:tblW')
        tblpr.append(tblw)
    tblw.set(qn('w:type'), 'dxa')
    tblw.set(qn('w:w'), str(int(sum(widths) * 1440)))
    grid = tbl.tblGrid
    cols = grid.findall(qn('w:gridCol'))
    for col, w in zip(cols, widths):
        col.set(qn('w:w'), str(int(w * 1440)))
    for row in table.rows:
        for cell, w in zip(row.cells, widths):
            cell.width = Inches(w)


def shade_cell(cell, fill):
    """A cell's background, as hex without '#'."""
    tcpr = cell._tc.get_or_add_tcPr()
    shd = tcpr.find(qn('w:shd'))
    if shd is None:
        shd = OxmlElement('w:shd')
        tcpr.append(shd)
    shd.set(qn('w:val'), 'clear')
    shd.set(qn('w:color'), 'auto')
    shd.set(qn('w:fill'), fill.lstrip('#'))


def restart_numbering(paragraph, start=1):
    """Start a numbered list again at this paragraph (every 'List Number' paragraph shares one
    counter otherwise). Later paragraphs of the same list keep counting from here if they get
    the same numId: pass each of them to continue_numbering(paragraph, first)."""
    doc_part = paragraph.part
    numbering = doc_part.numbering_part.element
    style = paragraph.style
    num_id = None
    ppr = paragraph._p.pPr
    if ppr is not None and ppr.numPr is not None and ppr.numPr.numId is not None:
        num_id = ppr.numPr.numId.val
    while num_id is None and style is not None:
        spr = style.element.pPr
        if spr is not None and spr.numPr is not None and spr.numPr.numId is not None:
            num_id = spr.numPr.numId.val
        style = style.base_style
    if num_id is None:
        raise ValueError('the paragraph is not numbered (use a numbered style such as "List Number")')
    old = next(n for n in numbering.findall(qn('w:num')) if n.get(qn('w:numId')) == str(num_id))
    abstract = old.find(qn('w:abstractNumId')).get(qn('w:val'))
    new_id = max(int(n.get(qn('w:numId'))) for n in numbering.findall(qn('w:num'))) + 1
    num = OxmlElement('w:num')
    num.set(qn('w:numId'), str(new_id))
    a = OxmlElement('w:abstractNumId')
    a.set(qn('w:val'), abstract)
    num.append(a)
    ov = OxmlElement('w:lvlOverride')
    ov.set(qn('w:ilvl'), '0')
    so = OxmlElement('w:startOverride')
    so.set(qn('w:val'), str(start))
    ov.append(so)
    num.append(ov)
    numbering.append(num)
    _set_num(paragraph, new_id)
    return new_id


def continue_numbering(paragraph, first):
    """Number this paragraph in the same list as `first` (a paragraph passed to restart_numbering)."""
    _set_num(paragraph, first._p.pPr.numPr.numId.val)


def _set_num(paragraph, num_id):
    ppr = paragraph._p.get_or_add_pPr()
    numpr = ppr.get_or_add_numPr()
    numpr.get_or_add_ilvl().val = numpr.ilvl.val if numpr.ilvl is not None else 0
    numpr.get_or_add_numId().val = num_id


def repeat_header(row):
    """Repeat this (first) row at the top of each page the table runs onto."""
    trpr = row._tr.get_or_add_trPr()
    el = OxmlElement('w:tblHeader')
    el.set(qn('w:val'), 'true')
    trpr.append(el)


# ---- commands -------------------------------------------------------------------------

def _opt(args, name, default=None):
    if name in args:
        i = args.index(name)
        val = args[i + 1]
        del args[i:i + 2]
        return val
    return default


def main(argv):
    args = list(argv)
    author = _opt(args, '--author')
    initials = _opt(args, '--initials', '')
    count = _opt(args, '--count')
    if len(args) >= 5 and args[0] == 'replace':
        doc = Document(args[1])
        n = replace_text(doc, args[3], args[4], count=int(count) if count else None, author=author)
        doc.save(args[2])
        print(f'replaced {n} occurrence(s){" as tracked changes by " + author if author else ""}; wrote {args[2]}')
        return 0 if n else 1
    if len(args) >= 3 and args[0] == 'accept':
        doc = Document(args[1])
        n = accept_all_changes(doc)
        doc.save(args[2])
        print(f'accepted {n} change mark(s); wrote {args[2]}')
        return 0
    if len(args) >= 5 and args[0] == 'comment':
        doc = Document(args[1])
        comment_on(doc, args[3], args[4], author=author or '', initials=initials)
        doc.save(args[2])
        print(f'added a comment on {args[3]!r}; wrote {args[2]}')
        return 0
    if len(args) >= 3 and args[0] == 'from-template':
        doc = open_document(args[1])
        doc.save(args[2])
        print(f'wrote {args[2]}, a document made from {args[1]}')
        return 0
    if len(args) >= 3 and args[0] == 'fields':
        doc = Document(args[1])
        update_fields_on_open(doc)
        doc.save(args[2])
        print(f'Word will update fields when it opens {args[2]}')
        return 0
    print(__doc__.strip())
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
