// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Python in bash.js tests (js/python.js): python's command line, and the mirror
 * of bash.js's files the runtime works on, synced around each run. The runtime
 * is a fake with the worker's protocol (js/pyodideWorker.js): a Map for its
 * files, and JS functions for programs. Pyodide itself runs only in a browser.
 * Run: node tests/python.test.mjs
 */

import assert from 'node:assert/strict';

import { createJsBash } from '../js/bashjs.js';
import { MOUNTS } from '../js/environments.js';
import { parsePythonArgs, PYTHON_COMMANDS } from '../js/python.js';
import { Fs9pStore } from '../deps/jsLab/lib/volumes/Fs9pStore.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();

function volumes() {
    const stores = { workspace: new Fs9pStore('workspace', null), skills: new Fs9pStore('skills', null) };
    return {
        stores,
        volumeList: async (v, p) => stores[v].listDir(p),
        volumeGetFile: async (v, p) => stores[v].getFile(p),
        volumePutFile: async (v, p, b) => stores[v].putFile(p, b),
        volumeDelete: async (v, p) => stores[v].removePath(p),
        volumeMkdir: async (v, p) => { stores[v]._mkdirp(p); return 0; },
        volumeRename: async (v, a, b) => stores[v].rename(a, b),
    };
}

/* The worker's side, with `programs[target or mode](py)` as Python. */
function fakePython(programs) {
    const state = { made: 0, terminated: 0, runs: [] };
    state.factory = () => {
        state.made++;
        const fs = new Map();   // path -> { dir: true } | { bytes, mtime }
        let stamp = 0;
        return {
            async run(req, out) {
                state.runs.push(req);
                for (const p of [...req.files.del].sort((a, b) => b.length - a.length)) {
                    for (const k of [...fs.keys()]) if (k === p || k.startsWith(`${p}/`)) fs.delete(k);
                }
                for (const d of req.files.dirs) fs.set(d, { dir: true });
                for (const f of req.files.put) fs.set(f.path, { bytes: f.bytes, mtime: f.mtime });
                const before = new Map(fs);
                const py = {
                    req, out, fs,
                    read: (p) => DEC.decode(fs.get(p).bytes),
                    write: (p, data) => fs.set(p, { bytes: typeof data === 'string' ? ENC.encode(data) : data, mtime: `new${++stamp}` }),
                    remove: (p) => fs.delete(p),
                };
                const rc = await (programs[req.target] || programs[req.mode])(py);
                const changes = { put: [], del: [], dirs: [] };
                for (const [p, a] of fs) {
                    const b = before.get(p);
                    if (a.dir) { if (!b) changes.dirs.push(p); } else if (b !== a) changes.put.push({ path: p, bytes: a.bytes });
                }
                for (const p of before.keys()) if (!fs.has(p)) changes.del.push(p);
                return { rc: rc ?? 0, changes };
            },
            terminate() { state.terminated++; },
        };
    };
    return state;
}

function setup(programs) {
    const vm = volumes();
    const py = fakePython(programs);
    const js = createJsBash({ vm: () => vm, mounts: MOUNTS, pythonRuntime: py.factory });
    const run = (command, extra = {}) => js.run({ command, shell: 'main', cwd: '/workspace', timeoutMs: 20000, ...extra });
    return { vm, py, js, run };
}

await test('python\'s command line', () => {
    assert.deepEqual(parsePythonArgs(['-c', 'print(1)', 'a', 'b']), { mode: 'c', target: 'print(1)', args: ['a', 'b'] });
    assert.deepEqual(parsePythonArgs(['-u', '-W', 'ignore', '-Xutf8', '-B', 'x.py', '-v']), { mode: 'file', target: 'x.py', args: ['-v'] });
    assert.deepEqual(parsePythonArgs(['-mjson.tool', 'f.json']), { mode: 'm', target: 'json.tool', args: ['f.json'] });
    assert.deepEqual(parsePythonArgs(['-', 'x']), { mode: 'stdin', args: ['x'] });
    assert.deepEqual(parsePythonArgs([]), { mode: 'none', args: [] });
    assert.deepEqual(parsePythonArgs(['--', '-x.py']), { mode: 'file', target: '-x.py', args: [] });
    assert.equal(parsePythonArgs(['-V']).mode, 'version');
    assert.equal(parsePythonArgs(['--help']).mode, 'help');
    assert.match(parsePythonArgs(['-i']).error, /interactive/);
    assert.match(parsePythonArgs(['-c']).error, /Argument expected/);
    assert.match(parsePythonArgs(['--frob']).error, /unknown option/);
    for (const name of ['python', 'python3', 'python3.12', 'python3.14']) assert.ok(PYTHON_COMMANDS.includes(name), name);
});

await test('python runs as a bash.js command, and its files land on the volumes byte for byte', async () => {
    const { vm, py, run } = setup({
        W: (p) => {
            p.out(1, `argv ${p.req.argv0} ${p.req.args.join(',')} in ${p.req.cwd}\n`);
            p.out(2, 'warn\n');
            p.write('/workspace/out.bin', new Uint8Array([0, 255, 1, 0xc3]));
            p.write('/workspace/sub/t.txt', 'from python\n');
            p.fs.set('/workspace/sub', { dir: true });
        },
    });
    let r = await run('command -v python3.13 >/dev/null && python3.13 -c W a b && cat sub/t.txt && ls');
    assert.equal(r.rc, 0, r.out);
    assert.equal(r.out, 'argv python3.13 a,b in /workspace\nwarn\nfrom python\nout.bin\nsub\n');
    assert.deepEqual([...vm.stores.workspace.getFile('/out.bin')], [0, 255, 1, 0xc3]);
    assert.deepEqual(r.written.sort(), ['/workspace/out.bin', '/workspace/sub', '/workspace/sub/t.txt']);
    assert.equal(r.wrote, false);   // bash.js's own flag: python wrote, not bash.js
    // A pipeline's stage, its exit status kept.
    r = await run('python -c W | grep -c argv; python -c W >/dev/null 2>&1; echo $?');
    assert.equal(r.out, 'warn\n1\n0\n');   // stderr isn't piped
    assert.equal(py.made, 1);
});

await test('only what changed travels to the mirror, both ways', async () => {
    const seen = [];
    const { vm, py, run } = setup({
        R: (p) => { seen.push(p.fs.has('/workspace/a.txt') ? p.read('/workspace/a.txt') : null); },
        D: (p) => { p.remove('/workspace/a.txt'); },
        N: (p) => { p.write('/workspace/new.txt', 'n'); },
    });
    vm.stores.workspace.putFile('/a.txt', ENC.encode('one'));
    vm.stores.workspace.putFile('/b.txt', ENC.encode('b'));
    await run('python3 -c R');
    const sent = () => py.runs.at(-1).files;
    assert.deepEqual(sent().put.map((f) => f.path).sort(), ['/workspace/a.txt', '/workspace/b.txt']);
    await run('python3 -c R');
    assert.deepEqual(sent(), { put: [], del: [], dirs: [] });
    await run('echo two > a.txt && python3 -c R');
    assert.deepEqual(sent().put.map((f) => f.path), ['/workspace/a.txt']);
    assert.deepEqual(seen, ['one', 'one', 'two\n']);
    await run('rm b.txt; mkdir d; python3 -c R');
    assert.deepEqual(sent(), { put: [], del: ['/workspace/b.txt'], dirs: ['/workspace/d'] });
    // Python deletes: the volume loses it, and the mirror isn't sent it again.
    const r = await run('python3 -c D; ls');
    assert.equal(r.out, 'd\n');
    assert.equal(vm.stores.workspace.getFile('/a.txt'), null);
    await run('python3 -c R');
    assert.deepEqual(sent(), { put: [], del: [], dirs: [] });
    // What Python wrote isn't sent back to it.
    await run('python3 -c N');
    assert.equal(DEC.decode(vm.stores.workspace.getFile('/new.txt')), 'n');
    await run('python3 -c R');
    assert.deepEqual(sent(), { put: [], del: [], dirs: [] });
});

await test('python\'s code and input come from stdin, a here-document or a pipe', async () => {
    const { py, run } = setup({ stdin: (p) => { p.out(1, `code=${JSON.stringify(p.req.target)} input=${JSON.stringify(p.req.stdin)}\n`); }, c: (p) => { p.out(1, `in=${p.req.stdin}`); } });
    let r = await run("python3 - x <<'EOF'\nprint(1)\nEOF");
    assert.equal(r.out, 'code="print(1)\\n" input=""\n');
    assert.deepEqual(py.runs.at(-1).args, ['x']);
    r = await run('echo "print(2)" | python3');
    assert.equal(r.out, 'code="print(2)\\n" input=""\n');
    r = await run('echo data | python3 -c "import sys; print(sys.stdin.read())"');
    assert.equal(r.out, 'in=data\n');
    r = await run('python3');
    assert.equal(r.rc, 2);
    assert.match(r.out, /no interactive mode/);
    r = await run('python3 -i');
    assert.equal(r.rc, 2);
    r = await run('python3 --help');
    assert.match(r.out, /pandas/);
    assert.equal(py.runs.length, 3);
});

await test('python sees bash.js\'s /tmp and /scratchpads, and reports scratchpad writes there', async () => {
    const { vm, run } = setup({
        T: (p) => {
            p.out(1, p.read('/tmp/in.txt'));
            p.write('/tmp/out.txt', 'tmp from python\n');
            p.write('/workspace/.scratchpads/c1/n.md', 'note\n');
        },
    });
    vm.stores.workspace._mkdirp('/.scratchpads/c1');
    const r = await run('echo hi > /tmp/in.txt && python3 -c T && cat /tmp/out.txt /scratchpads/c1/n.md');
    assert.equal(r.rc, 0, r.out);
    assert.equal(r.out, 'hi\ntmp from python\nnote\n');
    assert.deepEqual(r.written, ['/scratchpads/c1/n.md']);   // /tmp is never a change
});

await test('a python run cut off ends the runtime, and the next run starts another', async () => {
    let release;
    const { py, run } = setup({ L: () => new Promise((resolve) => { release = resolve; }), Q: (p) => { p.out(1, 'ok\n'); } });
    let r = await run('python3 -c L', { timeoutMs: 50 });
    assert.equal(r.timedOut, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(py.terminated, 1);
    release?.();
    r = await run('python3 -c Q');
    assert.equal(r.out, 'ok\n');
    assert.equal(py.made, 2);
    // A fresh runtime gets every file again.
    assert.equal(py.runs.at(-1).files.dirs.includes('/workspace'), true);
});

await test('a stopped run still loading is cancelled, not ended', async () => {
    const vm = volumes();
    const calls = { cancel: 0, terminate: 0 };
    let finish;
    const runtime = () => ({
        run: () => new Promise((resolve) => { finish = resolve; }),
        cancel: () => { calls.cancel++; return true; },
        terminate: () => { calls.terminate++; },
    });
    const js = createJsBash({ vm: () => vm, mounts: MOUNTS, pythonRuntime: runtime });
    const ac = new AbortController();
    const p = js.run({ command: 'python3 -c 1', shell: 's', cwd: '/workspace', timeoutMs: 20000, signal: ac.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    ac.abort();
    const r = await p;
    assert.equal(r.aborted, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(calls, { cancel: 1, terminate: 0 });
    finish({ rc: 130, changes: { put: [], del: [], dirs: [] } });
    js.dispose();
    assert.equal(calls.terminate, 1);
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
