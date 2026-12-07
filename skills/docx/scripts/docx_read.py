# SPDX-License-Identifier: GPL-3.0-or-later
"""docx_read.py: a Word document as Markdown, to read or review it.

    python docx_read.py FILE.docx [--changes] [--comments] [--all] [--styles]

  --changes   show tracked changes as {+inserted+} and {-deleted-} (default: as if accepted)
  --comments  list the comments, with the text each is anchored to
  --all       also the headers and footers
  --styles    put each paragraph's style name before it, e.g. [Heading 2]

Headings become #, list paragraphs -, tables pipe tables, links [text](url), pictures
![alt](picture), page breaks <!-- page break -->. Bold and italic set on a run show as
** and *; what a style makes bold doesn't.
"""

import os
import sys

from docx.oxml.ns import qn

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from docx_tools import open_document  # noqa: E402  (opens .dotx and .docm too)

W_P, W_TBL, W_R, W_SDT = qn('w:p'), qn('w:tbl'), qn('w:r'), qn('w:sdt')


class Reader:
    def __init__(self, doc, changes=False, styles=False):
        self.doc = doc
        self.changes = changes
        self.show_styles = styles
        self.style_names = {s.style_id: s.name for s in doc.styles}
        self.numbered = {}

    # ---- runs ---------------------------------------------------------------
    def run(self, r, rels):
        out = []
        for c in r:
            tag = c.tag
            if tag == qn('w:t') or tag == qn('w:delText'):
                out.append(c.text or '')
            elif tag == qn('w:tab'):
                out.append('\t')
            elif tag == qn('w:br'):
                out.append('\n<!-- page break -->\n' if c.get(qn('w:type')) == 'page' else '  \n')
            elif tag == qn('w:noBreakHyphen'):
                out.append('-')
            elif tag == qn('w:drawing'):
                doc_pr = next(c.iter(qn('wp:docPr')), None)
                alt = (doc_pr.get('descr') or doc_pr.get('name') or '') if doc_pr is not None else ''
                out.append(f'![{alt}](picture)')
            elif tag == qn('w:footnoteReference'):
                out.append(f'[^{c.get(qn("w:id"))}]')
        text = ''.join(out)
        rpr = r.find(qn('w:rPr'))
        if rpr is not None and text.strip():
            def on(name):
                e = rpr.find(qn(name))
                return e is not None and e.get(qn('w:val'), 'true') not in ('0', 'false', 'none')
            lead = text[:len(text) - len(text.lstrip())]
            trail = text[len(text.rstrip()):]
            core = text.strip()
            if on('w:b'):
                core = f'**{core}**'
            if on('w:i'):
                core = f'*{core}*'
            if on('w:strike'):
                core = f'~~{core}~~'
            text = lead + core + trail
        return text

    def inline(self, parent, rels):
        out = []
        for c in parent:
            tag = c.tag
            if tag == W_R:
                out.append(self.run(c, rels))
            elif tag == qn('w:hyperlink'):
                inner = self.inline(c, rels)
                rid = c.get(qn('r:id'))
                url = rels[rid].target_ref if rid in rels else '#' + (c.get(qn('w:anchor')) or '')
                out.append(f'[{inner}]({url})')
            elif tag == qn('w:ins') or tag == qn('w:moveTo'):
                inner = self.inline(c, rels)
                out.append(f'{{+{inner}+}}' if self.changes and inner else inner)
            elif tag == qn('w:del') or tag == qn('w:moveFrom'):
                if self.changes:
                    inner = self.inline(c, rels)
                    if inner:
                        out.append(f'{{-{inner}-}}')
            elif tag in (qn('w:smartTag'), qn('w:fldSimple'), qn('w:customXml'), qn('w:sdtContent')):
                out.append(self.inline(c, rels))
            elif tag == W_SDT:
                content = c.find(qn('w:sdtContent'))
                if content is not None:
                    out.append(self.inline(content, rels))
        return ''.join(out)

    # ---- blocks ---------------------------------------------------------------
    def paragraph(self, p, rels):
        text = self.inline(p, rels)
        ppr = p.find(qn('w:pPr'))
        style_id = None
        level = None
        if ppr is not None:
            ps = ppr.find(qn('w:pStyle'))
            style_id = ps.get(qn('w:val')) if ps is not None else None
            num = ppr.find(qn('w:numPr'))
            if num is not None:
                ilvl = num.find(qn('w:ilvl'))
                level = int(ilvl.get(qn('w:val'))) if ilvl is not None else 0
        name = self.style_names.get(style_id, style_id or 'Normal')
        prefix = f'[{name}] ' if self.show_styles else ''
        low = name.lower()
        if low == 'title':
            return f'{prefix}# {text.strip()}' if text.strip() else ''
        if low.startswith('heading '):
            try:
                n = int(low.split()[1])
            except ValueError:
                n = 1
            return f'{prefix}{"#" * min(n + (1 if self.has_title else 0), 6)} {text.strip()}' if text.strip() else ''
        if level is not None or low.startswith('list'):
            if level is None:
                digits = ''.join(ch for ch in low if ch.isdigit())
                level = int(digits) - 1 if digits else 0
            mark = '1.' if 'number' in low else '-'
            return f'{prefix}{"  " * level}{mark} {text.strip()}'
        return prefix + text

    def table(self, tbl, rels):
        rows = []
        for tr in tbl.findall(qn('w:tr')):
            cells = []
            for tc in tr.findall(qn('w:tc')):
                parts = [self.block_text(b, rels) for b in tc if b.tag in (W_P, W_TBL)]
                cell = '<br>'.join(x for x in parts if x).replace('|', '\\|').replace('\n', ' ')
                span = tc.find(qn('w:tcPr'))
                span = span.find(qn('w:gridSpan')) if span is not None else None
                cells.append(cell)
                if span is not None:
                    cells.extend([''] * (int(span.get(qn('w:val'))) - 1))
            rows.append(cells)
        if not rows:
            return ''
        width = max(len(r) for r in rows)
        rows = [r + [''] * (width - len(r)) for r in rows]
        lines = ['| ' + ' | '.join(rows[0]) + ' |', '|' + '---|' * width]
        lines += ['| ' + ' | '.join(r) + ' |' for r in rows[1:]]
        return '\n'.join(lines)

    def block_text(self, b, rels):
        if b.tag == W_P:
            shown, self.show_styles = self.show_styles, False   # no style names inside cells
            try:
                return self.paragraph(b, rels).strip()
            finally:
                self.show_styles = shown
        if b.tag == W_TBL:
            return self.table(b, rels)
        return ''

    def blocks(self, parent, rels):
        out = []
        for b in parent:
            if b.tag == W_P:
                out.append(self.paragraph(b, rels))
            elif b.tag == W_TBL:
                out.append(self.table(b, rels))
            elif b.tag == W_SDT:
                content = b.find(qn('w:sdtContent'))
                if content is not None:
                    out.extend(self.blocks(content, rels))
        return out

    def story(self, root, rels):
        self.has_title = any(
            self.style_names.get(ps.get(qn('w:val')), '').lower() == 'title' for ps in root.iter(qn('w:pStyle')))
        lines = self.blocks(root, rels)
        text = '\n\n'.join(x for x in lines if x.strip())
        return text


def main(argv):
    if not argv or argv[0].startswith('-'):
        print(__doc__.strip())
        return 2
    doc = open_document(argv[0])
    rd = Reader(doc, changes='--changes' in argv, styles='--styles' in argv)
    body = doc.element.body
    print(rd.story(body, doc.part.rels))
    if '--all' in argv:
        seen = set()
        for i, s in enumerate(doc.sections, 1):
            for label, hf in (('header', s.header), ('first-page header', s.first_page_header),
                              ('footer', s.footer), ('first-page footer', s.first_page_footer)):
                if hf.is_linked_to_previous:
                    continue
                part = hf.part
                if id(part) in seen:
                    continue
                seen.add(id(part))
                text = rd.story(hf._element, part.rels)
                if text.strip():
                    print(f'\n---\n<!-- section {i} {label} -->\n{text}')
    if '--comments' in argv:
        comments = list(getattr(doc, 'comments', []) or [])
        anchors = {}
        for root in [body]:
            open_ = {}
            for e in root.iter():
                if e.tag == qn('w:commentRangeStart'):
                    open_[e.get(qn('w:id'))] = []
                elif e.tag == qn('w:commentRangeEnd'):
                    cid = e.get(qn('w:id'))
                    anchors[cid] = ''.join(open_.pop(cid, []))
                elif e.tag in (qn('w:t'), qn('w:delText')):
                    for v in open_.values():
                        v.append(e.text or '')
        print('\n---\n## Comments\n' if comments else '\n---\nNo comments.')
        for c in comments:
            cid = str(c.comment_id)
            text = '\n'.join(p.text for p in c.paragraphs)
            anchor = anchors.get(cid, '')
            print(f'- [{cid}] {c.author or "?"}: {text}' + (f'  (on: "{anchor}")' if anchor else ''))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
