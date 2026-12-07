// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * machineImport.js — machines imported from a file: TinyEMU-distros' <name>.tar
 * (config.cfg, kernel.bin, bios.bin for RISC-V, blk.txt and the disk's chunks),
 * kept in the origin private file system (OPFS) and served to the engine by the
 * page's service worker (public/sw.js) under machines/<name>/.
 *
 * Why a service worker: the engine reads every file of a machine over HTTP
 * (block_net.c streams the disk chunk by chunk), and GitHub's release downloads
 * can't be read by another site, so the file is downloaded by the user and
 * imported. Served from the page's own origin, an imported machine boots, streams
 * its disk and saves its state exactly as one on TinyEMU-distros' Pages; its
 * config keeps the literal ${ASSET_BASE}, which js/distros.js resolves to the
 * config's own folder.
 *
 * Layout: OPFS <MACHINES_DIR>/<name>/<file>, and machine.json, written last: a
 * folder without it is an import that didn't finish, left out and deleted.
 * Every name is one plain file name (no folders, no ..). Nothing here touches
 * the DOM, so Node can test it with a fake directory handle.
 */

'use strict';

/* The OPFS folder of imported machines. public/sw.js has the same name. */
export const MACHINES_DIR = 'tinyemu-machines';
/* Where the service worker serves them, relative to the page. public/sw.js too. */
export const MACHINES_PATH = 'machines/';
export const MACHINE_META = 'machine.json';

export const NAME = /^[\w-][\w.-]*$/;
const REQUIRED = ['config.cfg', 'kernel.bin', 'blk.txt'];
// A TinyEMU-distros image holds these and nothing else.
const FILE = /^(config\.cfg|kernel\.bin|bios\.bin|initrd(\.\w+)?|blk\.txt|blk\d+\.bin(\.gz)?)$/;

const DEC = new TextDecoder();
// Imports in progress (their temporary folders), which listMachines leaves alone.
const importing = new Set();

/* ---- tar ------------------------------------------------------------------- */

function field(h, at, len) {
    let end = at;
    while (end < at + len && h[end] !== 0) end++;
    return DEC.decode(h.subarray(at, end));
}

function octal(h, at, len) {
    if (h[at] & 0x80) {   // GNU base-256, for sizes past 8 GB
        let n = h[at] & 0x7f;
        for (let i = 1; i < len; i++) n = n * 256 + h[at + i];
        return n;
    }
    const s = field(h, at, len).trim();
    return s ? parseInt(s, 8) : 0;
}

/* Fields of a pax extended header ("<len> key=value\n" records). */
function pax(bytes) {
    const out = {};
    const s = DEC.decode(bytes);
    let i = 0;
    while (i < s.length) {
        const sp = s.indexOf(' ', i);
        if (sp < 0) break;
        const len = parseInt(s.slice(i, sp), 10);
        if (!(len > 0)) break;
        const rec = s.slice(sp + 1, i + len - 1);
        const eq = rec.indexOf('=');
        if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
        i += len;
    }
    return out;
}

/**
 * Read a tar stream (ustar, GNU or pax; no compression), entry by entry.
 * `onEntry({ name, size, type })` returns a sink `{ write(bytes), close() }` (each
 * may return a promise, which is awaited) for the entry's body, or null to skip
 * it. `type` is '0' for a file. Throws on a damaged archive.
 * @param {ReadableStream<Uint8Array>} stream
 * @param {(entry: {name: string, size: number, type: string}) => (object|null|Promise<object|null>)} onEntry
 */
export async function readTar(stream, onEntry) {
    const reader = stream.getReader();
    let buf = new Uint8Array(0);
    let done = false;
    const fill = async (n) => {
        while (buf.length < n && !done) {
            const r = await reader.read();
            if (r.done) { done = true; break; }
            const next = new Uint8Array(buf.length + r.value.length);
            next.set(buf);
            next.set(r.value, buf.length);
            buf = next;
        }
        return buf.length >= n;
    };
    const take = (n) => { const out = buf.subarray(0, n); buf = buf.subarray(n); return out; };
    // An entry's body, handed to `chunk` as it arrives; then its padding is skipped.
    const body = async (size, chunk) => {
        let left = size;
        while (left > 0) {
            if (!buf.length && !(await fill(1))) throw new Error('the archive ends inside a file');
            const n = Math.min(left, buf.length);
            const part = take(n);
            left -= n;
            await chunk(part);
        }
        const pad = (512 - (size % 512)) % 512;
        if (pad && !(await fill(pad))) throw new Error('the archive ends inside a file');
        take(pad);
    };
    let longName = null;
    let ext = {};
    try {
        for (;;) {
            if (!(await fill(512))) {
                if (buf.length) throw new Error('the archive ends inside a header');
                return;
            }
            const h = take(512).slice();
            if (h.every((b) => b === 0)) return;   // the end-of-archive blocks
            let sum = 0;
            for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
            if (sum !== octal(h, 148, 8)) throw new Error('not a tar file (bad header checksum)');
            const type = String.fromCharCode(h[156] || 48);
            let size = octal(h, 124, 12);
            if (type === 'x' || type === 'g' || type === 'L') {
                const parts = [];
                await body(size, (p) => { parts.push(p.slice()); });
                const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
                let at = 0;
                for (const p of parts) { all.set(p, at); at += p.length; }
                if (type === 'x') ext = pax(all);
                else if (type === 'L') longName = field(all, 0, all.length);
                continue;
            }
            const prefix = DEC.decode(h.subarray(257, 263)).startsWith('ustar') ? field(h, 345, 155) : '';
            let name = longName ?? ext.path ?? (prefix ? `${prefix}/${field(h, 0, 100)}` : field(h, 0, 100));
            if (ext.size) size = Number(ext.size);
            longName = null;
            ext = {};
            const sink = await onEntry({ name, size, type });
            await body(size, sink ? (p) => sink.write(p) : () => {});
            if (sink) await sink.close();
        }
    } finally {
        reader.releaseLock?.();
    }
}

/* ---- the machine's config --------------------------------------------------- */

/**
 * What a TinyEMU-distros config says about its machine: { name, arch, memoryMB }.
 * Its first line is "/* <name> — GENERATED ..." (scripts/mkconfig.py).
 */
export function describeConfig(text) {
    const name = /^\s*\/\*\s*([\w-][\w.-]*)\s/.exec(text)?.[1] || null;
    const machine = /\bmachine\s*:\s*"([^"]*)"/.exec(text)?.[1] || '';
    const arch = /riscv64/.test(machine) ? 'riscv64' : /riscv32/.test(machine) ? 'riscv32' : /^(pc|x86)/.test(machine) ? 'x86' : null;
    const mem = parseInt(/\bmemory_size\s*:\s*(\d+)/.exec(text)?.[1], 10);
    return { name, arch, memoryMB: mem > 0 ? mem : null };
}

/* "debian-13-x86-agentic.tar", or a browser's second copy "... (1).tar" -> the name. */
export function nameOfFile(fileName) {
    const base = String(fileName || '').replace(/^.*[\\/]/, '').replace(/\.tar$/i, '').replace(/\s*\(\d+\)$/, '');
    return NAME.test(base) ? base : null;
}

/* ---- the store -------------------------------------------------------------- */

async function machinesRoot(root, create = true) {
    return root.getDirectoryHandle(MACHINES_DIR, { create });
}

/**
 * Import a TinyEMU-distros <name>.tar into `root` (an OPFS directory handle).
 * Writes into the machine's folder, which it empties first; machine.json goes
 * last. Returns the machine's record.
 * @param {Blob & {name?: string}} file
 * @param {FileSystemDirectoryHandle} root
 * @param {{ onProgress?: (done: number, total: number) => void, name?: string, signal?: AbortSignal }} [o]
 */
export async function importMachine(file, root, { onProgress, name: wanted, signal } = {}) {
    const fileName = file.name || '';
    let name = wanted || nameOfFile(fileName);
    const top = await machinesRoot(root);
    // Written under a temporary name, so a failed import leaves no half machine
    // where a working one was: the old folder goes only once this one is whole.
    const tmp = `.import-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    importing.add(tmp);
    const dir = await top.getDirectoryHandle(tmp, { create: true });
    const seen = new Set();
    let config = '';
    let done = 0;
    let bytes = 0;
    try {
        await readTar(file.stream(), async (e) => {
            if (signal?.aborted) throw new Error('import stopped');
            if (e.type !== '0' && e.type !== '\0' && e.type !== '7') return null;   // folders, links: not in an image
            const base = e.name.replace(/^\.\//, '');
            if (!FILE.test(base)) throw new Error(`${base}: not a file of a TinyEMU-distros image`);
            if (seen.has(base)) throw new Error(`${base} is in the archive twice`);
            seen.add(base);
            bytes += e.size;
            const h = await dir.getFileHandle(base, { create: true });
            const w = await h.createWritable();
            const cfg = base === 'config.cfg' ? [] : null;
            return {
                write: async (p) => {
                    if (cfg) cfg.push(p.slice());
                    await w.write(p);
                    done += p.length;
                    onProgress?.(done, file.size);
                },
                close: async () => {
                    await w.close();
                    if (cfg) config = cfg.map((p) => DEC.decode(p, { stream: true })).join('') + DEC.decode();
                },
            };
        });
        const missing = REQUIRED.filter((f) => !seen.has(f));
        if (missing.length) throw new Error(`not a TinyEMU-distros image: it has no ${missing.join(', ')}`);
        const info = describeConfig(config);
        name ||= info.name;
        if (!name || !NAME.test(name)) throw new Error('could not tell the machine\'s name from the file\'s; name the file <machine>.tar');
        if (!info.arch) throw new Error('config.cfg names no machine this engine runs (pc or riscv64)');
        const record = {
            name, arch: info.arch, memoryMB: info.memoryMB, source: fileName, bytes,
            files: seen.size, importedAt: Date.now(),
        };
        await writeText(dir, MACHINE_META, JSON.stringify(record));
        // Replace the machine: the old folder goes, the new one takes its name.
        await top.removeEntry(name, { recursive: true }).catch(() => {});
        await moveFolder(top, tmp, name);
        return record;
    } catch (e) {
        await top.removeEntry(tmp, { recursive: true }).catch(() => {});
        throw e;
    } finally {
        importing.delete(tmp);
    }
}

async function writeText(dir, name, text) {
    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await w.write(new TextEncoder().encode(text));
    await w.close();
}

/* A folder's new name: move() where the browser has it, else copied file by file. */
async function moveFolder(top, from, to) {
    const src = await top.getDirectoryHandle(from);
    if (typeof src.move === 'function') {
        try { await src.move(top, to); return; } catch { /* copy instead */ }
    }
    const dst = await top.getDirectoryHandle(to, { create: true });
    // A file at a time, whole: a chunk is 512 KB, the kernel a few MB.
    const copy = async (n, h) => {
        const w = await (await dst.getFileHandle(n, { create: true })).createWritable();
        await w.write(new Uint8Array(await (await h.getFile()).arrayBuffer()));
        await w.close();
    };
    let meta = null;
    for await (const [n, h] of src.entries()) {
        if (h.kind !== 'file') continue;
        if (n === MACHINE_META) meta = h;   // last: it marks the folder whole
        else await copy(n, h);
    }
    if (meta) await copy(MACHINE_META, meta);
    await top.removeEntry(from, { recursive: true });
}

/**
 * The imported machines: [{ name, arch, memoryMB, source, bytes, files, importedAt }].
 * Folders an import left unfinished are deleted.
 * @param {FileSystemDirectoryHandle} root
 */
export async function listMachines(root) {
    let top;
    try { top = await machinesRoot(root, false); } catch { return []; }
    const out = [];
    const stale = [];
    for await (const [n, h] of top.entries()) {
        if (h.kind !== 'directory') continue;
        if (importing.has(n)) continue;
        if (n.startsWith('.import-') || !NAME.test(n)) { stale.push(n); continue; }
        try {
            const meta = JSON.parse(await (await (await h.getFileHandle(MACHINE_META)).getFile()).text());
            out.push({ ...meta, name: n });
        } catch { stale.push(n); }
    }
    // Leftovers of an import that didn't finish (a reload in the middle of one).
    for (const n of stale) await top.removeEntry(n, { recursive: true }).catch(() => {});
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Delete an imported machine's files. */
export async function deleteMachine(root, name) {
    if (!NAME.test(name)) return;
    let top;
    try { top = await machinesRoot(root, false); } catch { return; }
    await top.removeEntry(name, { recursive: true }).catch((e) => { if (e?.name !== 'NotFoundError') throw e; });
}
