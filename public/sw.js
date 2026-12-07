// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * sw.js — the page's service worker. It serves imported machines
 * (js/machineImport.js) to the engine: machines/<name>/<file> under its scope
 * is read from the origin private file system, <MACHINES_DIR>/<name>/<file>. And
 * it serves previews of workspace files (preview/<token>/<path>), which the page
 * builds, each sandboxed (js/preview.js). Every other request goes to the
 * network as if there were no service worker.
 *
 * Plain JavaScript, copied to the site as it is (Vite's public/): a service
 * worker can only control the folder it is served from, and the bundle puts its
 * own files in assets/. So it imports nothing; MACHINES_DIR and MACHINES_PATH
 * are js/machineImport.js's (tests/machines.test.mjs checks they match).
 *
 * Validators come from the stored file (size and time), so a machine imported
 * again changes the fingerprint of its saved states, which then aren't resumed.
 */

'use strict';

const MACHINES_DIR = 'tinyemu-machines';
const MACHINES_PATH = 'machines/';
const NAME = /^[\w-][\w.-]*$/;

self.addEventListener('install', () => self.skipWaiting());
// Control the page that registered it at once: a VM started right after an
// import must already go through here.
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
// A page loaded with a hard reload isn't controlled; it asks to be.
self.addEventListener('message', (e) => { if (e.data === 'claim') e.waitUntil(self.clients.claim()); });

self.addEventListener('fetch', (e) => {
    const url = new URL(e.request.url);
    if (url.origin !== self.location.origin) return;
    const machines = new URL(MACHINES_PATH, self.registration.scope).pathname;
    if (url.pathname.startsWith(machines)) { e.respondWith(serve(e.request, url.pathname.slice(machines.length))); return; }
    const preview = new URL(PREVIEW_PATH, self.registration.scope).pathname;
    if (url.pathname.startsWith(preview)) e.respondWith(previewFile(e.request, url.pathname.slice(preview.length)));
});

/* ---- previews of workspace files (src/app/preview.js) -----------------------
 * preview/<token>/<path>: the page that made the token builds the document and
 * its headers; it is asked over a MessageChannel, since the workspace is the
 * page's (one writer) and this worker keeps nothing. Every answer must sandbox
 * the document (an opaque origin), or it isn't served. */

const PREVIEW_PATH = 'preview/';
const TOKEN = /^[0-9a-f]{32}$/;
const ASK_MS = 15000;

function ask(client, msg) {
    return new Promise((resolve) => {
        const ch = new MessageChannel();
        const timer = setTimeout(() => resolve(null), ASK_MS);
        ch.port1.onmessage = (e) => { clearTimeout(timer); resolve(e.data); };
        client.postMessage(msg, [ch.port2]);
    });
}

async function previewFile(request, rest) {
    const fail = (status, text) => new Response(text, {
        status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Security-Policy': 'sandbox', 'Cache-Control': 'no-store' },
    });
    if (request.method !== 'GET' && request.method !== 'HEAD') return fail(405, 'Not allowed');
    const slash = rest.indexOf('/');
    const token = slash < 0 ? rest : rest.slice(0, slash);
    if (!TOKEN.test(token)) return fail(404, 'Not found');
    let path;
    try { path = decodeURIComponent(slash < 0 ? '/' : rest.slice(slash)); } catch { return fail(400, 'Bad path'); }
    const pages = await self.clients.matchAll({ type: 'window' });
    // Ask every tab at once: only the one that made the token knows it.
    const r = await new Promise((resolve) => {
        let left = pages.length;
        if (!left) resolve(null);
        for (const client of pages) {
            ask(client, { type: 'preview', token, path }).then((a) => {
                if (a && !a.unknown) resolve(a);
                else if (--left === 0) resolve(null);
            });
        }
    });
    if (r) {
        if (r.status !== 200) return fail(r.status || 500, r.text || 'Could not read the file');
        const csp = r.headers?.['Content-Security-Policy'] || '';
        if (!/^sandbox(\s|;|$)/.test(csp) || /allow-same-origin/.test(csp)) return fail(500, 'Refused: the preview was not sandboxed');
        return new Response(request.method === 'HEAD' ? null : r.body, { status: 200, headers: r.headers });
    }
    return fail(404, 'This preview is gone: the tab that opened it was closed or reloaded. Open it again from the Files panel.');
}

const TYPES = { cfg: 'text/plain; charset=utf-8', txt: 'text/plain; charset=utf-8', json: 'application/json' };

async function serve(request, rest) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
    const parts = rest.split('/').map((s) => { try { return decodeURIComponent(s); } catch { return ''; } });
    if (parts.length !== 2 || !parts.every((s) => NAME.test(s))) return new Response('Not found', { status: 404 });
    let file;
    try {
        const root = await navigator.storage.getDirectory();
        const dir = await (await root.getDirectoryHandle(MACHINES_DIR)).getDirectoryHandle(parts[0]);
        file = await (await dir.getFileHandle(parts[1])).getFile();
    } catch {
        return new Response('Not found', { status: 404 });
    }
    const headers = {
        'Content-Type': TYPES[parts[1].split('.').pop()] || 'application/octet-stream',
        'Cache-Control': 'no-store',
        'Accept-Ranges': 'bytes',
        'ETag': `"${file.size}-${file.lastModified}"`,
        'Last-Modified': new Date(file.lastModified).toUTCString(),
    };
    // One byte range, for a reader that asks for part of a file.
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('Range') || '');
    if (range && (range[1] || range[2])) {
        const start = range[1] ? Number(range[1]) : Math.max(0, file.size - Number(range[2]));
        const end =range[1] && range[2] ? Math.min(Number(range[2]), file.size - 1) : file.size - 1;
        if (start > end || start >= file.size) {
            return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${file.size}` } });
        }
        headers['Content-Range'] = `bytes ${start}-${end}/${file.size}`;
        headers['Content-Length'] = String(end - start + 1);
        return new Response(request.method === 'HEAD' ? null : file.slice(start, end + 1), { status: 206, headers });
    }
    headers['Content-Length'] = String(file.size);
    return new Response(request.method === 'HEAD' ? null : file, { status: 200, headers });
}
