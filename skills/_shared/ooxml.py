# SPDX-License-Identifier: GPL-3.0-or-later
"""ooxml.py: unpack, pack and check Office Open XML files (.docx .xlsx .pptx and
their templates and macro-enabled variants).

    python ooxml.py unpack FILE DIR        # extract safely (no absolute paths, no ..)
    python ooxml.py pack DIR FILE          # zip back, [Content_Types].xml first, no folder entries
    python ooxml.py check FILE [--json]    # package checks; exit 1 if any error

`check` reports what makes Word, Excel or PowerPoint refuse or "repair" a file:
XML that doesn't parse, parts without a content type, overrides naming missing
parts, internal relationships pointing at missing parts, a missing main part,
duplicate or unsafe ZIP names. It reads the package only: it doesn't validate
against the schemas, and a file that passes can still have content Office
dislikes. Import `check(path)` for (errors, warnings) lists.
"""

import json
import posixpath
import sys
import zipfile

from lxml import etree

CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types'
REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships'
OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument'
STRICT_OFFICE_DOC = 'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument'
CT_NAME = '[Content_Types].xml'


def _unsafe(name):
    return name.startswith('/') or '\\' in name or any(p == '..' for p in name.split('/'))


def unpack(path, folder):
    """Extract every part of `path` into `folder`, refusing unsafe names."""
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if _unsafe(info.filename):
                raise ValueError(f'unsafe name in the archive: {info.filename!r}')
        z.extractall(folder)
    return folder


def pack(folder, path):
    """Zip `folder` into `path`: [Content_Types].xml first, then _rels, then the rest; files only."""
    import os
    names = []
    for root, _dirs, files in os.walk(folder):
        for f in files:
            full = os.path.join(root, f)
            names.append(os.path.relpath(full, folder).replace(os.sep, '/'))

    def rank(n):
        return (0 if n == CT_NAME else 1 if n.startswith('_rels/') else 2, n)

    if CT_NAME not in names:
        raise ValueError(f'{folder} has no {CT_NAME}: is it an unpacked Office file?')
    with zipfile.ZipFile(path, 'w', zipfile.ZIP_DEFLATED) as z:
        for n in sorted(names, key=rank):
            z.write(os.path.join(folder, n), n)
    return path


def _rels_source(rels_name):
    """The part a .rels file belongs to: word/_rels/document.xml.rels -> word/document.xml."""
    folder, base = posixpath.split(rels_name)
    owner_folder = posixpath.dirname(folder)
    return posixpath.join(owner_folder, base[:-len('.rels')]) if base != '.rels' else ''


def check(path):
    errors, warnings = [], []
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        return [f'{path} is not a ZIP archive (an Office file is one)'], []
    with z:
        infos = z.infolist()
        names = [i.filename for i in infos]
        seen = set()
        for n in names:
            if n in seen:
                errors.append(f'duplicate entry {n!r} in the ZIP')
            seen.add(n)
            if _unsafe(n):
                errors.append(f'unsafe name {n!r} in the ZIP')
        parts = {n for n in names if not n.endswith('/')}
        if any(n.endswith('/') for n in names):
            warnings.append('the ZIP has folder entries; some services refuse such files (pack with ooxml.py pack)')
        lower = {}
        for n in parts:
            if n.lower() in lower:
                errors.append(f'parts {lower[n.lower()]!r} and {n!r} differ only in case')
            lower[n.lower()] = n

        trees = {}
        for n in sorted(parts):
            if n.endswith('.xml') or n.endswith('.rels') or n.endswith('.vml'):
                try:
                    trees[n] = etree.fromstring(z.read(n))
                except etree.XMLSyntaxError as e:
                    errors.append(f'{n}: XML does not parse: {e}')

        ct = trees.get(CT_NAME)
        if ct is None:
            if CT_NAME not in parts:
                errors.append(f'no {CT_NAME}')
        else:
            defaults = {d.get('Extension', '').lower() for d in ct.findall(f'{{{CT_NS}}}Default')}
            overrides = {}
            for o in ct.findall(f'{{{CT_NS}}}Override'):
                pn = (o.get('PartName') or '').lstrip('/')
                overrides[pn] = o.get('ContentType')
                if pn not in parts:
                    errors.append(f'{CT_NAME} has an Override for /{pn}, which is not in the package')
            for n in parts:
                if n == CT_NAME:
                    continue
                base = posixpath.basename(n)
                ext = base.rsplit('.', 1)[1].lower() if '.' in base else ''   # .rels is all extension
                if n not in overrides and ext not in defaults:
                    errors.append(f'{n} has no content type (add an Override, or a Default for .{ext})')

        main = None
        for n, tree in trees.items():
            if not n.endswith('.rels'):
                continue
            source = _rels_source(n)
            if source and source not in parts:
                warnings.append(f'{n} belongs to {source}, which is not in the package')
            base = posixpath.dirname(source) if source else ''
            ids = set()
            for r in tree.findall(f'{{{REL_NS}}}Relationship'):
                rid, target, mode = r.get('Id'), r.get('Target') or '', r.get('TargetMode')
                if rid in ids:
                    errors.append(f'{n}: duplicate relationship Id {rid}')
                ids.add(rid)
                if n == '_rels/.rels' and r.get('Type') in (OFFICE_DOC, STRICT_OFFICE_DOC):
                    main = target.lstrip('/')
                if mode == 'External':
                    continue
                if target.startswith('/'):
                    resolved = target.lstrip('/')
                else:
                    resolved = posixpath.normpath(posixpath.join(base, target))
                resolved = resolved.split('#')[0]
                if resolved.startswith('..') or resolved not in parts:
                    errors.append(f'{n}: {rid} points at {target!r} ({resolved}), which is not in the package')
        if '_rels/.rels' not in parts:
            errors.append('no _rels/.rels')
        elif main is None:
            errors.append('_rels/.rels names no main document (officeDocument relationship)')
        elif main not in parts:
            errors.append(f'the main document {main} is not in the package')
    return errors, warnings


def main(argv):
    if len(argv) >= 3 and argv[0] == 'unpack':
        unpack(argv[1], argv[2])
        print(f'unpacked {argv[1]} into {argv[2]}')
        return 0
    if len(argv) >= 3 and argv[0] == 'pack':
        pack(argv[1], argv[2])
        print(f'packed {argv[1]} into {argv[2]}')
        return 0
    if len(argv) >= 2 and argv[0] == 'check':
        errors, warnings = check(argv[1])
        if '--json' in argv:
            print(json.dumps({'ok': not errors, 'errors': errors, 'warnings': warnings}, indent=2))
        else:
            for e in errors:
                print('ERROR', e)
            for w in warnings:
                print('warning', w)
            print('OK: the package is sound' if not errors else f'{len(errors)} error(s)')
        return 1 if errors else 0
    print(__doc__.strip())
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
