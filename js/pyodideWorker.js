// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * pyodideWorker.js — Pyodide in a module worker, for bash.js's python commands
 * (js/python.js has the protocol and why the files are a mirror).
 *
 * Messages in: { type: 'run', id, config, files: { put, del, dirs }, argv0, mode,
 * target, args, cwd, env, stdin } and { type: 'cancel', id }. Out: { type: 'out',
 * id, fd, text }, { type: 'running', id } just before Python code runs, then
 * { type: 'done', id, result: { rc, changes } } or { type: 'error', id, error }.
 *
 * The mirror's files keep the volume's mtime, so what Python writes (now) is
 * told from what was copied in by size and mtime. Symbolic links aren't copied
 * back (the volumes have none).
 */

'use strict';

/* The run's Python side: run as `python` would, report its exit status. */
const HELPER = String.raw`
import sys, os, io, runpy, traceback, importlib, platform

_bashjs_skip = {'<exec>', '<frozen runpy>', runpy.__file__}

def _bashjs_run(argv0, mode, target, args, cwd, env, stdin, roots):
    roots = tuple(r + '/' for r in roots)
    for name, mod in list(sys.modules.items()):
        f = getattr(mod, '__file__', None) or ''
        if f.startswith(roots):
            del sys.modules[name]
    importlib.invalidate_caches()
    os.environ.clear()
    os.environ.update(env)
    try:
        os.chdir(cwd)
    except OSError:
        os.chdir('/')
    saved_path = list(sys.path)
    sys.stdin = io.StringIO(stdin)
    rc = 0
    try:
        if mode == 'version':
            print('Python ' + platform.python_version())
        elif mode == 'c':
            sys.argv = ['-c', *args]
            sys.path.insert(0, '')
            exec(compile(target, '<string>', 'exec'), {'__name__': '__main__', '__builtins__': __builtins__})
        elif mode == 'stdin':
            sys.argv = ['-', *args]
            sys.path.insert(0, '')
            exec(compile(target, '<stdin>', 'exec'), {'__name__': '__main__', '__builtins__': __builtins__})
        elif mode == 'm':
            sys.argv = [target, *args]
            sys.path.insert(0, os.getcwd())
            runpy.run_module(target, run_name='__main__', alter_sys=True)
        else:
            path = os.path.abspath(target)
            if not os.path.exists(path):
                print(f"{argv0}: can't open file {path!r}: [Errno 2] No such file or directory", file=sys.stderr)
                return 2
            sys.argv = [target, *args]
            sys.path.insert(0, os.path.dirname(path))
            runpy.run_path(path, run_name='__main__')
    except SystemExit as e:
        code = e.code
        if code is None:
            rc = 0
        elif isinstance(code, int):
            rc = code & 0xff
        else:
            print(code, file=sys.stderr)
            rc = 1
    except BaseException as e:
        tb = e.__traceback__
        while tb is not None and tb.tb_frame.f_code.co_filename in _bashjs_skip:
            tb = tb.tb_next
        traceback.print_exception(type(e), e, tb)
        rc = 1
    finally:
        try:
            sys.stdout.flush()
            sys.stderr.flush()
        except Exception:
            pass
        sys.path[:] = saved_path
    return rc
`;

let py = null;
let loading = null;
let roots = [];
let warned = null;           // a package install that failed, said once
let current = 0;             // the run whose output Python writes
let snap = new Map();        // path -> { dir, size, mtime } after the last sync
let queue = Promise.resolve();
const cancelled = new Set();

const post = (m) => self.postMessage(m);
const decoders = { 1: new TextDecoder(), 2: new TextDecoder() };
const stream = (fd) => ({
    isatty: false,
    write(buf) {
        const text = decoders[fd].decode(buf, { stream: true });
        if (text) post({ type: 'out', id: current, fd, text });
        return buf.length;
    },
});

async function load(config) {
    const { loadPyodide } = await import(/* @vite-ignore */ `${config.indexURL}pyodide.mjs`);
    const p = await loadPyodide({ indexURL: config.indexURL, stdout: () => {}, stderr: () => {} });
    await p.loadPackage(config.packages, { messageCallback: () => {}, errorCallback: () => {} });
    if (config.pypi?.length) {
        try {
            p.globals.set('_bashjs_pkgs', p.toPy(config.pypi));
            await p.runPythonAsync('import micropip\nawait micropip.install(_bashjs_pkgs, deps=False)\ndel _bashjs_pkgs');
        } catch (e) {
            warned = `python: could not install ${config.pypi.map((s) => s.split('=')[0]).join(', ')} from PyPI: ${String(e?.message || e).split('\n').filter(Boolean).pop()}\n`;
        }
    }
    p.setStdout(stream(1));
    p.setStderr(stream(2));
    p.runPython(HELPER);
    roots = config.roots;
    for (const r of roots) p.FS.mkdirTree(r);
    for (const [dir, target] of config.links || []) {
        p.FS.mkdirTree(target);
        p.FS.mkdirTree(dir.slice(0, dir.lastIndexOf('/')) || '/');
        try { p.FS.symlink(target, dir); } catch { /* exists */ }
    }
    py = p;
    return p;
}

function removeTree(FS, path) {
    let st;
    try { st = FS.lstat(path); } catch { return; }
    if (FS.isDir(st.mode)) {
        for (const name of FS.readdir(path)) if (name !== '.' && name !== '..') removeTree(FS, `${path}/${name}`);
        FS.rmdir(path);
    } else {
        FS.unlink(path);
    }
}

function apply(FS, { put = [], del = [], dirs = [] }) {
    for (const p of [...del].sort((a, b) => b.length - a.length)) removeTree(FS, p);
    for (const d of [...dirs].sort()) FS.mkdirTree(d);
    for (const { path, bytes, mtime } of put) {
        try {
            const st = FS.lstat(path);
            if (FS.isDir(st.mode)) removeTree(FS, path);
        } catch { /* new */ }
        FS.mkdirTree(path.slice(0, path.lastIndexOf('/')) || '/');
        FS.writeFile(path, bytes);
        const t = (mtime || 0) * 1000;
        FS.utime(path, t, t);
    }
}

/* Every file and folder under the roots (links not followed): path -> { dir, size, mtime }. */
function scan(FS) {
    const out = new Map();
    const walk = (dir) => {
        let names;
        try { names = FS.readdir(dir); } catch { return; }
        for (const name of names) {
            if (name === '.' || name === '..') continue;
            const p = `${dir}/${name}`;
            const st = FS.lstat(p);
            if (FS.isLink(st.mode)) continue;
            if (FS.isDir(st.mode)) { out.set(p, { dir: true }); walk(p); }
            else if (FS.isFile(st.mode)) out.set(p, { dir: false, size: st.size, mtime: +st.mtime });
        }
    };
    for (const r of roots) walk(r);
    return out;
}

function changes(FS, before, after) {
    const put = [];
    const del = [];
    const dirs = [];
    const transfer = [];
    for (const [p, a] of after) {
        const b = before.get(p);
        if (a.dir) {
            if (!b?.dir) { if (b) del.push(p); dirs.push(p); }
        } else if (!b || b.dir || b.size !== a.size || b.mtime !== a.mtime) {
            if (b?.dir) del.push(p);
            const bytes = FS.readFile(p);
            put.push({ path: p, bytes });
            transfer.push(bytes.buffer);
        }
    }
    for (const p of before.keys()) if (!after.has(p)) del.push(p);
    return { changes: { put, del, dirs }, transfer };
}

/* The source to look for imports of Pyodide's other packages. */
function source(FS, m) {
    if (m.mode === 'c' || m.mode === 'stdin') return m.target;
    if (m.mode !== 'file') return '';
    try {
        const path = m.target.startsWith('/') ? m.target : `${m.cwd}/${m.target}`;
        return FS.readFile(path, { encoding: 'utf8' });
    } catch { return ''; }
}

/* A data: worker has an opaque origin in Firefox, Safari and Chrome 150+; an
 * older Chrome (or one with the change turned off by policy) gives it the page's,
 * and with it the page's IndexedDB: then run nothing. */
const OPAQUE = self.origin === 'null';

async function handle(m) {
    try {
        if (!OPAQUE) throw new Error('python: this browser gives the Python worker this site\'s origin (and its stored projects); it needs Chrome 150 or later, Firefox or Safari');
        if (!py) await (loading ||= load(m.config));
        const { FS } = py;
        apply(FS, m.files);
        if (cancelled.delete(m.id)) {
            snap = scan(FS);
            post({ type: 'done', id: m.id, result: { rc: 130, changes: { put: [], del: [], dirs: [] } } });
            return;
        }
        current = m.id;
        if (warned) { post({ type: 'out', id: m.id, fd: 2, text: warned }); warned = null; }
        try { await py.loadPackagesFromImports(source(FS, m), { messageCallback: () => {}, errorCallback: () => {} }); } catch { /* the import fails in Python, and says why */ }
        snap = scan(FS);
        post({ type: 'running', id: m.id });
        const run = py.globals.get('_bashjs_run');
        const args = py.toPy(m.args || []);
        const env = py.toPy(m.env || {});
        const rootList = py.toPy(roots);
        let rc;
        try {
            rc = run(m.argv0, m.mode, m.target ?? '', args, m.cwd || '/', env, m.stdin || '', rootList);
        } finally {
            args.destroy(); env.destroy(); rootList.destroy(); run.destroy();
        }
        for (const fd of [1, 2]) {
            const rest = decoders[fd].decode();
            if (rest) post({ type: 'out', id: m.id, fd, text: rest });
        }
        const after = scan(FS);
        const { changes: c, transfer } = changes(FS, snap, after);
        snap = after;
        self.postMessage({ type: 'done', id: m.id, result: { rc: Number(rc) || 0, changes: c } }, transfer);
    } catch (e) {
        if (!py) loading = null;   // a failed load is tried again next run
        post({ type: 'error', id: m.id, error: String(e?.message || e) });
    }
}

self.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.type === 'cancel') { cancelled.add(m.id); return; }
    if (m.type === 'run') queue = queue.then(() => handle(m));
};
