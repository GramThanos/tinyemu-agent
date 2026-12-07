// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * python.js — `python`, `python3` and `python3.N` for bash.js: CPython compiled to
 * WebAssembly (Pyodide), run in a Web Worker (js/pyodideWorker.js).
 *
 * Pyodide's files live in its own in-memory file system (Emscripten's MEMFS),
 * which Python reads synchronously; the page's volumes answer asynchronously,
 * so they can't back it directly. As with Pyodide's IDBFS and native-FS mounts,
 * the two are synced around each run (`syncfs`): before it, the files bash.js
 * sees (/workspace, /scratchpads, /agent/skills, /tmp) that changed since the
 * last run are copied in; after it, what Python created, changed or deleted is
 * copied back, byte for byte (a mirror, kept in the worker between runs, so
 * only changes travel). /scratchpads is a symbolic link to the workspace's
 * /.scratchpads, as it is a folder of the same volume.
 *
 * Each command is a new run of the same interpreter: modules from the synced
 * folders are forgotten before each, so an edited module is imported again.
 * Runs are one at a time per bash.js (a project's): the mirror is one.
 *
 * The packages: pandas, pyyaml, pillow and lxml from Pyodide's own builds;
 * openpyxl, python-docx, python-pptx and pypdf (and their pure-Python
 * dependencies) from PyPI through micropip, pinned. They load once per worker,
 * the first time `python` runs (the browser caches the downloads). An import of
 * another of Pyodide's packages in the script loads it too.
 *
 * A stop or a timeout while Python runs ends the worker (Python can't be
 * interrupted otherwise without cross-origin isolation): nothing that run did is
 * copied back, and the next run starts a new one.
 */

'use strict';

export const PYODIDE_VERSION = '314.0.8';
/* Its Python, for the bash tool's description (`python --version` asks the interpreter). */
export const PYTHON_VERSION_SHORT = '3.14';
export const PYODIDE_URL = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
/* Pyodide's own builds (and what the PyPI ones need from them). */
export const PYODIDE_PACKAGES = ['micropip', 'pandas', 'pyyaml', 'pillow', 'lxml', 'typing-extensions'];
/* Pure-Python wheels from PyPI, pinned and installed without resolving (deps=False). */
export const PYPI_PACKAGES = [
    'openpyxl==3.1.5', 'et-xmlfile==2.0.0',
    'python-docx==1.2.0',
    'python-pptx==1.0.2', 'xlsxwriter==3.3.5',
    'pypdf==7.2.0',
];
/* The command names: python, python3, and python3.N for any recent N (all the same Python). */
export const PYTHON_COMMANDS = ['python', 'python3', ...Array.from({ length: 21 }, (_, i) => `python3.${i}`)];
/* The path whose stat() hands a python command its bash.js session (bashjs.js): bash.js's
 * registered commands are global, and a command sees only its session's callbacks. */
export const SESSION_PATH = '/dev/.bashjs-python';

const DEC = new TextDecoder();
const ENC = new TextEncoder();

const HELP = `usage: python [option] ... [-c cmd | -m mod | file | -] [arg] ...
Python in the page (Pyodide ${PYODIDE_VERSION}), with pandas, openpyxl, python-docx,
python-pptx, pypdf, pyyaml and pillow. Its files are bash.js's: /workspace,
/scratchpads, /agent/skills and /tmp. No interactive mode, subprocesses or sockets.
-c cmd : program passed in as string
-m mod : run library module as a script
file   : program read from script file
-      : program read from stdin (the default when stdin is redirected)
-V     : print the Python version number and exit
Accepted and ignored: -u -B -E -s -S -I -P -O -OO -q -b -d -v, -W arg, -X opt
`;

/**
 * Parse python's command line: { mode: 'c'|'m'|'file'|'stdin'|'version'|'help'|'none',
 * target, args } or { error }.
 */
export function parsePythonArgs(argv) {
    const args = [...argv];
    while (args.length) {
        const a = args[0];
        if (a === '--') { args.shift(); break; }
        if (a === '-' || !a.startsWith('-')) break;
        args.shift();
        if (a === '-h' || a === '-?' || a === '--help') return { mode: 'help' };
        if (a === '-V' || a === '-VV' || a === '--version') return { mode: 'version' };
        if (a === '-i') return { error: 'interactive mode (-i) is not available here' };
        if (a.startsWith('-c') || a.startsWith('-m')) {
            const value = a.length > 2 ? a.slice(2) : args.shift();
            if (value == null) return { error: `Argument expected for the ${a.slice(0, 2)} option` };
            return { mode: a[1] === 'c' ? 'c' : 'm', target: value, args };
        }
        if (a === '-W' || a === '-X') {
            if (args.shift() == null) return { error: `Argument expected for the ${a} option` };
            continue;
        }
        if (/^-[WX]./.test(a)) continue;
        if (/^-[uBEsSIPObdvqR]+$/.test(a) || a === '-OO') continue;
        return { error: `unknown option ${a}` };
    }
    if (!args.length) return { mode: 'none', args: [] };
    const target = args.shift();
    return target === '-' ? { mode: 'stdin', args } : { mode: 'file', target, args };
}

/**
 * Register the python commands in a bash.js library, once. Each finds its
 * session's Python through SESSION_PATH.
 */
const registered = new WeakSet();
export function registerPython(lib) {
    if (registered.has(lib) || typeof lib.registerCommand !== 'function') return;
    registered.add(lib);
    const command = async (ctx) => {
        let st = null;
        try { st = await ctx.vfs.stat(SESSION_PATH); } catch { /* not ours */ }
        if (!st?.python) { ctx.stderr.write(`bash: ${ctx.name}: command not found\n`); return 127; }
        return st.python(ctx);
    };
    for (const name of PYTHON_COMMANDS) lib.registerCommand(name, command);
}

/**
 * One bash.js's Python: its runtime (a worker) and the mirror of its files.
 * @param {object} o
 * @param {() => object} o.live            the volume ops (throws when there are none)
 * @param {[string, string, string?][]} o.mounts   bash.js's mounts (MOUNTS)
 * @param {() => object} o.tmp             bash.js's memfs for /tmp
 * @param {() => object} [o.runtime]       makes the runtime (tests); a worker by default
 */
export function createPython({ live, mounts, tmp, runtime = workerRuntime }) {
    // Mounts on a folder of a volume another mount has whole are links to it (/scratchpads).
    const links = [];
    const roots = [];
    for (const [dir, volume, base = ''] of mounts) {
        const whole = base && mounts.find(([d, v, b = '']) => v === volume && !b && d !== dir);
        if (whole) links.push([dir, `${whole[0]}${base}`]);
        else roots.push({ dir, volume, base: base || '/' });
    }
    const onRoot = (p) => roots.find((r) => p === r.dir || p.startsWith(`${r.dir}/`));
    const volPath = (r, p) => `${r.base === '/' ? '' : r.base}${p.slice(r.dir.length)}` || '/';
    const isTmp = (p) => p === '/tmp' || p.startsWith('/tmp/');
    /* The path the user knows: a link's, rather than its target's. */
    const shown = (p) => {
        for (const [dir, target] of links) if (p === target || p.startsWith(`${target}/`)) return `${dir}${p.slice(target.length)}`;
        return p;
    };

    let rt = null;
    let known = new Map();      // path -> signature of what the worker's mirror holds
    let knownDirs = new Set();
    let chain = Promise.resolve();

    /* What bash.js sees now: { files: Map(path -> { sig, mtime, get }), dirs: Set }. */
    async function scan() {
        const files = new Map();
        const dirs = new Set();
        const vols = live();
        const walk = async (r, dir) => {
            const list = await vols.volumeList(r.volume, volPath(r, dir));
            await Promise.all((list || []).map(async (e) => {
                const p = `${dir}/${e.name}`;
                if (e.dir) { dirs.add(p); await walk(r, p); return; }
                files.set(p, {
                    sig: `${e.size}:${e.mtime}:${e.ino ?? ''}:${e.gen ?? ''}`,
                    mtime: e.mtime || 0,
                    get: () => vols.volumeGetFile(r.volume, volPath(r, p)),
                });
            }));
        };
        await Promise.all(roots.map(async (r) => { dirs.add(r.dir); await walk(r, r.dir); }));
        const t = tmp();
        const walkTmp = async (dir) => {
            const node = await t.read(dir);
            if (!node || node.type !== 'dir') return;
            dirs.add(dir);
            for (const e of node.entries || []) {
                const p = `${dir}/${typeof e === 'string' ? e : e.name}`;
                const n = await t.read(p);
                if (n?.type === 'dir') await walkTmp(p);
                else if (n) files.set(p, { sig: `T${n.content}`, mtime: 0, get: async () => ENC.encode(n.content) });
            }
        };
        await walkTmp('/tmp');
        return { files, dirs };
    }

    /* What the mirror lacks: { put: [{ path, bytes, mtime }], del: [path], dirs: [path] }. */
    async function changesFor(now) {
        const put = [];
        await Promise.all([...now.files].map(async ([p, f]) => {
            if (known.get(p) === f.sig) return;
            const bytes = await f.get();
            // A copy: its buffer goes to the worker, and a volume may hand out its own.
            if (bytes) put.push({ path: p, bytes: new Uint8Array(bytes), mtime: f.mtime });
        }));
        const del = [...known.keys()].filter((p) => !now.files.has(p));
        for (const d of knownDirs) if (!now.dirs.has(d)) del.push(d);
        const dirs = [...now.dirs].filter((d) => !knownDirs.has(d));
        return { put, del, dirs };
    }

    /* Copy back what Python changed; note each path as the session's. */
    async function writeBack(changes, ctx, note) {
        const vols = live();
        const t = tmp();
        const parents = new Set();   // where files were written, listed after for their new signatures
        const del = [...changes.del].sort((a, b) => b.length - a.length);
        for (const p of del) {
            try {
                if (isTmp(p)) await t.delete(p, { recursive: true });
                else { const r = onRoot(p); if (r && p !== r.dir) await vols.volumeDelete(r.volume, volPath(r, p)); }
            } catch { /* already gone */ }
            known.delete(p);
            knownDirs.delete(p);
            note(shown(p));
        }
        for (const p of [...changes.dirs].sort()) {
            try {
                if (isTmp(p)) await t.write(p, null, { type: 'dir' });
                else { const r = onRoot(p); if (r) await vols.volumeMkdir(r.volume, volPath(r, p)); }
            } catch { /* exists */ }
            knownDirs.add(p);
            note(shown(p));
        }
        for (const { path: p, bytes } of changes.put) {
            if (isTmp(p)) {
                // bash.js's /tmp holds text: what it keeps is the mirror's signature,
                // so the mirror keeps Python's bytes until bash.js changes the file.
                const text = DEC.decode(bytes);
                await t.write(p, text);
                known.set(p, `T${text}`);
            } else {
                const r = onRoot(p);
                if (!r) continue;
                const rc = await vols.volumePutFile(r.volume, volPath(r, p), bytes);
                if (typeof rc === 'number' && rc < 0) { known.delete(p); continue; }
                parents.add(p.slice(0, p.lastIndexOf('/')));
            }
            note(shown(p));
        }
        // The new signatures, from the parents' listings after every write.
        const sigs = new Map();
        await Promise.all([...parents].map(async (parent) => {
            const r = onRoot(parent);
            sigs.set(parent, await Promise.resolve(vols.volumeList(r.volume, volPath(r, parent))).catch(() => null));
        }));
        for (const { path: p } of changes.put) {
            if (isTmp(p)) continue;
            const parent = p.slice(0, p.lastIndexOf('/'));
            const e = sigs.get(parent)?.find((x) => x.name === p.slice(parent.length + 1));
            if (e) known.set(p, `${e.size}:${e.mtime}:${e.ino ?? ''}:${e.gen ?? ''}`);
            else known.delete(p);
        }
        ctx.vfs?.clearCache?.();   // bash.js's read cache, for the rest of the command line
    }

    function reset() {
        rt?.terminate();
        rt = null;
        known = new Map();
        knownDirs = new Set();
    }

    async function runOnce(ctx, parsed, { signal, note }) {
        rt ||= runtime();
        const now = await scan();
        const files = await changesFor(now);
        const stdin = parsed.mode === 'stdin' || (parsed.mode === 'none' && ctx.stdinRedirected) ? ctx.stdin.readAll() : '';
        const req = {
            argv0: ctx.name,
            mode: parsed.mode === 'none' ? 'stdin' : parsed.mode,
            target: parsed.mode === 'stdin' || parsed.mode === 'none' ? stdin : parsed.target ?? '',
            args: parsed.args || [],
            cwd: ctx.cwd,
            env: ctx.env || {},
            stdin: parsed.mode === 'stdin' || parsed.mode === 'none' ? '' : (ctx.stdinRedirected ? ctx.stdin.readAll() : ''),
            files,
            config: {
                indexURL: PYODIDE_URL, packages: PYODIDE_PACKAGES, pypi: PYPI_PACKAGES,
                roots: roots.map((r) => r.dir).concat('/tmp'), links,
            },
        };
        const write = (fd, text) => { if (!signal?.aborted) (fd === 2 ? ctx.stderr : ctx.stdout).write(text); };
        const job = rt.run(req, write);
        // The mirror now holds what was sent, whatever the run does.
        known = new Map([...now.files].map(([p, f]) => [p, f.sig]));
        knownDirs = new Set(now.dirs);
        const stopped = new Promise((resolve) => {
            if (!signal) return;
            const stop = () => resolve({ stopped: true });
            if (signal.aborted) stop(); else signal.addEventListener('abort', stop, { once: true });
        });
        let r;
        try {
            r = await Promise.race([job, stopped]);
        } catch (e) {
            reset();
            ctx.stderr.write(`${ctx.name}: ${e?.message || e}\n`);
            return 1;
        }
        if (r.stopped) {
            // Loading can go on for the next run; Python code can't be stopped but by ending the worker.
            if (rt?.cancel?.(job)) job.catch(() => {});
            else reset();
            return 130;
        }
        await writeBack(r.changes || { put: [], del: [], dirs: [] }, ctx, note);
        return r.rc;
    }

    return {
        /** Run a python command line (`ctx` is bash.js's command context). */
        command(ctx, { signal = null, note = () => {} } = {}) {
            const parsed = parsePythonArgs(ctx.args);
            if (parsed.error) { ctx.stderr.write(`${ctx.name}: ${parsed.error}\n`); return 2; }
            if (parsed.mode === 'help') { ctx.stdout.write(HELP); return 0; }
            if (parsed.mode === 'none' && !ctx.stdinRedirected) {
                ctx.stderr.write(`${ctx.name}: no interactive mode here: give a script, -c 'code', or code on stdin (python3 - <<'EOF' ... EOF)\n`);
                return 2;
            }
            const turn = chain.then(() => runOnce(ctx, parsed, { signal, note }));
            chain = turn.catch(() => {});
            return turn;
        },
        /** End the worker (a fresh environment, a deleted project). */
        dispose: reset,
    };
}

/**
 * The runtime: Pyodide in a module worker. run(req, onOutput) resolves to
 * { rc, changes }; cancel(job) asks a run still loading not to start Python
 * (true if it could), terminate() ends the worker.
 *
 * The worker starts from a data: URL, so its origin is opaque: the model's
 * Python can reach `js` (Pyodide's way to JavaScript), but not this site's
 * IndexedDB (every project's files and chats), its storage or its other
 * workers. It talks to the page only through these messages.
 */
export function workerRuntime() {
    const pending = new Map();   // id -> { resolve, reject, onOutput, running }
    const jobs = new WeakMap();  // promise -> id
    let seq = 0;
    let ended = false;
    const failAll = (message) => {
        for (const p of pending.values()) p.reject(new Error(message));
        pending.clear();
    };
    const started = import('./pyodideWorker.js?raw').then(({ default: source }) => {
        if (ended) return null;
        const worker = new Worker(`data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`, { type: 'module', name: 'python' });
        worker.onmessage = (ev) => {
            const m = ev.data || {};
            const p = pending.get(m.id);
            if (!p) return;
            if (m.type === 'out') p.onOutput?.(m.fd, m.text);
            else if (m.type === 'running') p.running = true;
            else if (m.type === 'done') { pending.delete(m.id); p.resolve(m.result); }
            else if (m.type === 'error') { pending.delete(m.id); p.reject(new Error(m.error)); }
        };
        worker.onerror = (e) => { e.preventDefault?.(); failAll(`the Python worker failed${e.message ? `: ${e.message}` : ''}`); };
        return worker;
    });
    return {
        run(req, onOutput) {
            const id = ++seq;
            const job = new Promise((resolve, reject) => pending.set(id, { resolve, reject, onOutput, running: false }));
            jobs.set(job, id);
            started.then((worker) => worker?.postMessage({ type: 'run', id, ...req }, req.files.put.map((f) => f.bytes.buffer)))
                .catch((e) => { pending.get(id)?.reject(new Error(`could not start Python: ${e?.message || e}`)); pending.delete(id); });
            return job;
        },
        cancel(job) {
            const id = jobs.get(job);
            const p = pending.get(id);
            if (!p || p.running) return false;
            p.onOutput = null;
            started.then((worker) => worker?.postMessage({ type: 'cancel', id })).catch(() => {});
            return true;
        },
        terminate() {
            ended = true;
            started.then((worker) => worker?.terminate()).catch(() => {});
            failAll('stopped');
        },
    };
}
