// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Tests of machines imported from a file (js/machineImport.js): reading tar
 * archives, importing TinyEMU-distros' <name>.tar into a stand-in for the
 * origin private file system, listing and deleting them, and that the service
 * worker (public/sw.js) looks in the same place.
 * Run: node tests/machines.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
    deleteMachine, describeConfig, importMachine, listMachines, MACHINE_META, MACHINES_DIR, MACHINES_PATH, nameOfFile, readTar,
} from '../js/machineImport.js';
import { snapshotDistro, snapshotKey, DEFAULT_PROJECT } from '../js/projects.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}

const ENC = new TextEncoder();
const DEC = new TextDecoder();

/* A tar archive of [name, bytes | string, type?] entries (ustar; pax for `pax` names). */
function tar(entries) {
    const blocks = [];
    const header = (name, size, type) => {
        const h = new Uint8Array(512);
        const put = (at, s) => h.set(ENC.encode(s), at);
        put(0, name.slice(0, 100));
        put(100, '0000644\0');
        put(108, '0000000\0');
        put(116, '0000000\0');
        put(124, `${size.toString(8).padStart(11, '0')}\0`);
        put(136, '00000000000\0');
        h[156] = type.charCodeAt(0);
        put(257, 'ustar\x0000');
        put(148, '        ');
        const sum = h.reduce((n, b) => n + b, 0);
        put(148, `${sum.toString(8).padStart(6, '0')}\0 `);
        return h;
    };
    const body = (bytes) => {
        blocks.push(bytes);
        const pad = (512 - (bytes.length % 512)) % 512;
        if (pad) blocks.push(new Uint8Array(pad));
    };
    for (const [name, data, type = '0', pax] of entries) {
        const bytes = typeof data === 'string' ? ENC.encode(data) : data;
        if (pax) {
            const rec = (k, v) => { const s = ` ${k}=${v}\n`; let n = s.length + 1; n += String(n).length - 1; return `${n}${s}`; };
            const p = ENC.encode(rec('path', pax));
            blocks.push(header('PaxHeader', p.length, 'x'));
            body(p);
        }
        blocks.push(header(name, bytes.length, type));
        body(bytes);
    }
    blocks.push(new Uint8Array(1024));
    return new Blob(blocks);
}

/* A stand-in for an OPFS directory handle: the calls machineImport.js makes. */
function fakeDir(name = '') {
    const kids = new Map();
    const dir = {
        kind: 'directory', name, kids,
        async getDirectoryHandle(n, { create } = {}) {
            let d = kids.get(n);
            if (!d && create) { d = fakeDir(n); kids.set(n, d); }
            if (!d || d.kind !== 'directory') throw Object.assign(new Error(`${n}: not found`), { name: 'NotFoundError' });
            return d;
        },
        async getFileHandle(n, { create } = {}) {
            let f = kids.get(n);
            if (!f && create) { f = fakeFile(n); kids.set(n, f); }
            if (!f || f.kind !== 'file') throw Object.assign(new Error(`${n}: not found`), { name: 'NotFoundError' });
            return f;
        },
        async removeEntry(n, { recursive } = {}) {
            const e = kids.get(n);
            if (!e) throw Object.assign(new Error(`${n}: not found`), { name: 'NotFoundError' });
            if (e.kind === 'directory' && e.kids.size && !recursive) throw new Error('not empty');
            kids.delete(n);
        },
        async *entries() { yield* [...kids.entries()]; },
    };
    return dir;
}
function fakeFile(name) {
    const f = {
        kind: 'file', name, bytes: new Uint8Array(0),
        async createWritable() {
            const parts = [];
            return {
                async write(p) { parts.push(new Uint8Array(p)); },
                async close() { f.bytes = new Uint8Array(await new Blob(parts).arrayBuffer()); },
            };
        },
        async getFile() { return new Blob([f.bytes]); },
    };
    return f;
}

const CONFIG = `/* debian-13-x86-agentic — GENERATED from recipe.yml by scripts/mkconfig.py.
 * Do not edit by hand; edit the recipe instead. */
{
    version: 1,
    machine: "pc",
    memory_size: 512,
    kernel: "\${ASSET_BASE}/kernel.bin",
    drive0: { file: "\${ASSET_BASE}/blk.txt" },
}
`;
const image = (extra = []) => [
    ['kernel.bin', new Uint8Array(3000).map((_, i) => i & 255)],
    ['blk.txt', '{ block_size: 512, n_block: 2 }'],
    ['blk000000000.bin.gz', new Uint8Array([1, 2, 3])],
    ['blk000000001.bin.gz', new Uint8Array(70000).fill(7)],
    ['config.cfg', CONFIG],
    ...extra,
];
const asFile = (blob, name) => Object.assign(blob, { name });

await test('tar: files, sizes, padding, pax paths and the end', async () => {
    const seen = [];
    await readTar(tar([['a.txt', 'hello'], ['dir/', '', '5'], ['short', 'x'.repeat(513), '0', 'a/much/longer/name.txt']]).stream(), (e) => {
        const parts = [];
        seen.push([e.name, e.size, e.type, parts]);
        return { write: (p) => { parts.push(DEC.decode(p)); }, close: () => {} };
    });
    assert.deepEqual(seen.map(([n, s, t, p]) => [n, s, t, p.join('').length]), [
        ['a.txt', 5, '0', 5], ['dir/', 0, '5', 0], ['a/much/longer/name.txt', 513, '0', 513],
    ]);
    assert.equal(seen[0][3].join(''), 'hello');
    // Damage: a bad checksum, or an archive cut short.
    const bytes = new Uint8Array(await tar([['a.txt', 'hello']]).arrayBuffer());
    const bad = bytes.slice(); bad[0] ^= 1;
    await assert.rejects(readTar(new Blob([bad]).stream(), () => null), /checksum/);
    await assert.rejects(readTar(new Blob([bytes.slice(0, 514)]).stream(), () => null), /ends inside a file/);
});

await test('what a config and a file name say', () => {
    assert.deepEqual(describeConfig(CONFIG), { name: 'debian-13-x86-agentic', arch: 'x86', memoryMB: 512 });
    assert.equal(describeConfig('{ machine: "riscv64" }').arch, 'riscv64');
    assert.equal(describeConfig('{ machine: "arm" }').arch, null);
    assert.equal(nameOfFile('debian-13-x86-agentic.tar'), 'debian-13-x86-agentic');
    assert.equal(nameOfFile('C:\\Downloads\\debian-13-x86-agentic (1).tar'), 'debian-13-x86-agentic');
    assert.equal(nameOfFile('../evil.tar'), 'evil');
    assert.equal(nameOfFile('a b.tar'), null);
    assert.equal(nameOfFile('.tar'), null);
});

await test('importing a machine, listing it, importing it again and deleting it', async () => {
    const root = fakeDir();
    const progress = [];
    const rec = await importMachine(asFile(tar(image()), 'debian-13-x86-agentic.tar'), root, { onProgress: (d) => progress.push(d) });
    assert.equal(rec.name, 'debian-13-x86-agentic');
    assert.equal(rec.arch, 'x86');
    assert.equal(rec.memoryMB, 512);
    assert.equal(rec.files, 5);
    const top = root.kids.get(MACHINES_DIR);
    assert.deepEqual([...top.kids.keys()], ['debian-13-x86-agentic']);   // no temporary folder left
    const m = top.kids.get('debian-13-x86-agentic');
    assert.deepEqual([...m.kids.keys()].sort(), [MACHINE_META, 'blk.txt', 'blk000000000.bin.gz', 'blk000000001.bin.gz', 'config.cfg', 'kernel.bin'].sort());
    assert.equal(m.kids.get('kernel.bin').bytes[300], 300 & 255);
    assert.equal(m.kids.get('blk000000001.bin.gz').bytes.length, 70000);
    assert.equal(DEC.decode(m.kids.get('config.cfg').bytes), CONFIG);
    assert.equal(progress.at(-1), 3000 + 31 + 3 + 70000 + ENC.encode(CONFIG).length);
    assert.deepEqual((await listMachines(root)).map((x) => x.name), ['debian-13-x86-agentic']);
    // Again, as a second download's name: the old files are replaced.
    await importMachine(asFile(tar(image([['bios.bin', 'fw']])), 'debian-13-x86-agentic (1).tar'), root);
    assert.ok(top.kids.get('debian-13-x86-agentic').kids.has('bios.bin'));
    assert.equal(top.kids.size, 1);
    await deleteMachine(root, 'debian-13-x86-agentic');
    assert.deepEqual(await listMachines(root), []);
    await deleteMachine(root, 'gone');   // nothing to delete: no error
});

await test('a file that is not a machine is refused, and leaves nothing behind', async () => {
    const root = fakeDir();
    await importMachine(asFile(tar(image()), 'keep.tar'), root);
    const refuse = async (entries, name, re) => {
        await assert.rejects(importMachine(asFile(tar(entries), name), root), re);
        assert.deepEqual([...root.kids.get(MACHINES_DIR).kids.keys()], ['keep'], name);
    };
    await refuse(image().filter(([n]) => n !== 'blk.txt'), 'm.tar', /no blk\.txt/);
    await refuse(image([['../../x', 'no']]), 'm.tar', /not a file of a TinyEMU-distros image/);
    await refuse(image([['sub/kernel.bin', 'no']]), 'm.tar', /not a file of a TinyEMU-distros image/);
    await refuse(image([['kernel.bin', 'again']]), 'm.tar', /twice/);
    await refuse(image().map(([n, d]) => [n, n === 'config.cfg' ? '{ machine: "arm" }' : d]), 'm.tar', /no machine this engine runs/);
    await assert.rejects(importMachine(asFile(new Blob([ENC.encode('not a tar at all'.repeat(40))]), 'm.tar'), root), /not a tar file/);
    // Named by its config when the file's name won't do.
    const rec = await importMachine(asFile(tar(image()), 'download.bin'), root);
    assert.equal(rec.name, 'download.bin');
    const byConfig = await importMachine(asFile(tar(image()), ''), root);
    assert.equal(byConfig.name, 'debian-13-x86-agentic');
});

await test('an import that did not finish is cleared away; one in progress is not', async () => {
    const root = fakeDir();
    const top = await root.getDirectoryHandle(MACHINES_DIR, { create: true });
    await top.getDirectoryHandle('.import-old', { create: true });
    await top.getDirectoryHandle('no-meta', { create: true });
    // A slow import: its stream waits until the listing is done.
    let release;
    const gate = new Promise((r) => { release = r; });
    const bytes = new Uint8Array(await tar(image()).arrayBuffer());
    const slow = new ReadableStream({
        async start(c) { c.enqueue(bytes.slice(0, 1024)); await gate; c.enqueue(bytes.slice(1024)); c.close(); },
    });
    const file = { name: 'slow.tar', size: bytes.length, stream: () => slow };
    const pending = importMachine(file, root);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(await listMachines(root), []);
    const left = [...top.kids.keys()];
    assert.equal(left.length, 1);
    assert.match(left[0], /^\.import-/);   // the one in progress
    release();
    assert.equal((await pending).name, 'slow');
    assert.deepEqual((await listMachines(root)).map((m) => m.name), ['slow']);
});

await test('the service worker serves the same folder, and saved states name their machine', () => {
    const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    assert.ok(sw.includes(`const MACHINES_DIR = '${MACHINES_DIR}';`));
    assert.ok(sw.includes(`const MACHINES_PATH = '${MACHINES_PATH}';`));
    for (const [pid, d] of [[DEFAULT_PROJECT, 'alpine-3.20-x86'], [DEFAULT_PROJECT, 'debian-13-x86-agentic'], ['p123', 'debian-13-x86-agentic']]) {
        assert.equal(snapshotDistro(snapshotKey(pid, d)), d);
    }
    assert.equal(snapshotDistro('something-else'), null);
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
