// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * preview.js — previews of workspace files (HTML, Markdown, SVG, images, and
 * documents: PDF, Word, spreadsheets, PowerPoint), sandboxed: opened in a tab of their own or shown in the Files panel, from
 * preview/<token>/<path>, which the service worker (public/sw.js) answers by
 * asking this page. js/preview.js says why they are safe.
 *
 * A token stands for one project's volume, made per page load and known only to
 * this page: a previewed document can't name another project's files, and the
 * service worker keeps nothing. A preview works while the tab that made it is
 * open.
 */

'use strict';

import showdown from 'showdown';
import { dataUrl, documentPage, imagePage, isDocumentKind, markdownPage, PREVIEW_PATH, previewHeaders, previewKind, refTail, resolveRef, rewriteCss, typeOf } from '../../js/preview.js';
import { highlightHtml, loadHighlighter } from './highlight.js';
import { S } from './state.js';
import { serveMachines, workerOff } from './worker.js';
import { rt } from './world.js';

const MAX_INLINE = 64 << 20;     // the files one preview may inline, in all
const MAX_MARKDOWN = 2 << 20;    // past this, Markdown shows as text (converting is synchronous)

const tokens = new Map();        // token -> { pid, volume }
const tokenOf = new Map();       // `${pid}\n${volume}` -> token

function tokenFor(pid, volume) {
    const k = `${pid}\n${volume}`;
    let t = tokenOf.get(k);
    if (!t) {
        const b = crypto.getRandomValues(new Uint8Array(16));
        t = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
        tokenOf.set(k, t);
        tokens.set(t, { pid, volume });
    }
    return t;
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

/** The preview URL of a file of a project's volume (`path` from the volume's top). */
export function previewUrl(p, volume, path) {
    return new URL(`${PREVIEW_PATH}${tokenFor(p.id, volume)}${encodePath(path)}`, location.href).href;
}

/** Make sure the service worker runs and answers previews; throws why not. */
export async function previewReady() {
    if (workerOff()) throw new Error('the service worker is turned off (Settings → Service worker), and previews need it');
    listen();
    await serveMachines();
}

/* ---- answering the service worker ---------------------------------------- */

let listening = false;
function listen() {
    if (listening || !navigator.serviceWorker) return;
    listening = true;
    navigator.serviceWorker.addEventListener('message', (e) => {
        const m = e.data;
        if (!m || m.type !== 'preview' || !e.ports[0]) return;
        const port = e.ports[0];
        answer(m).then((r) => port.postMessage(r, r.body ? [r.body] : []))
            .catch((err) => port.postMessage({ status: 500, text: String(err?.message || err) }));
    });
}
// Previews opened before a reload still work once this page asks the worker to run.
if (navigator.serviceWorker?.controller) listen();

async function answer({ token, path }) {
    const t = tokens.get(token);
    if (!t) return { unknown: true };
    const p = S.projects.find((x) => x.id === t.pid);
    if (!p) return { status: 404, text: 'That project is gone.' };
    const host = rt(p).volumes;
    if (String(path).split('/').some((s) => s === '..')) return { status: 404, text: 'Not found' };
    let file = path || '/';
    let bytes = await host.volumeGetFile(t.volume, file).catch(() => null);
    if (!bytes) {
        // A folder: its index.html, as a web server would.
        const index = `${file.replace(/\/$/, '')}/index.html`;
        bytes = await host.volumeGetFile(t.volume, index).catch(() => null);
        if (bytes) file = index;
    }
    if (!bytes) return { status: 404, text: `${path}: no such file in the workspace.` };
    const kind = previewKind(file) || 'file';
    const read = (q) => host.volumeGetFile(t.volume, q).catch(() => null);
    let out;
    if (kind === 'html') out = new TextEncoder().encode(await inlineHtml(new TextDecoder().decode(bytes), file, read, (q) => linkTo(token, q)));
    else if (kind === 'markdown') out = new TextEncoder().encode(await renderMarkdown(bytes, file, read, (q) => linkTo(token, q)));
    else if (isDocumentKind(kind)) out = new TextEncoder().encode(await viewerPage(kind, file, bytes));
    else if (kind === 'image') out = new TextEncoder().encode(imagePage(file.split('/').pop(), bytes, typeOf(file)));
    else out = bytes;
    const body = out.buffer.byteLength === out.length ? out.buffer : out.slice().buffer;
    const page = isDocumentKind(kind) || kind === 'image';
    return { status: 200, headers: previewHeaders(kind === 'file' ? 'html' : kind, page ? 'text/html' : typeOf(file)), body };
}

const linkTo = (token, path) => `${new URL(`${PREVIEW_PATH}${token}`, location.href).pathname}${encodePath(path)}`;

/* ---- building the documents ------------------------------------------------ */

/* A budget for the files one document inlines, and the data: URLs made so far. */
function inliner(read) {
    let spent = 0;
    const made = new Map();
    return async (path) => {
        if (made.has(path)) return made.get(path);
        const bytes = await read(path);
        if (!bytes || spent + bytes.length > MAX_INLINE) { made.set(path, null); return null; }
        spent += bytes.length;
        const url = dataUrl(bytes, typeOf(path));
        made.set(path, url);
        return url;
    };
}

const ATTRS = [
    ['img', 'src'], ['source', 'src'], ['video', 'src'], ['video', 'poster'], ['audio', 'src'], ['track', 'src'],
    ['input', 'src'], ['embed', 'src'], ['object', 'data'], ['link[rel~="icon"]', 'href'], ['link[rel~="preload"]', 'href'],
];

/*
 * An HTML file, its local images, styles and scripts made data: URLs (or
 * inline, for styles and classic scripts), its links to other files of the
 * workspace pointing at their previews. Parsed inert (DOMParser runs nothing).
 */
async function inlineHtml(html, file, read, link) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const swap = inliner(read);
    const text = async (path) => { const b = await read(path); return b ? new TextDecoder().decode(b) : null; };
    for (const [sel, attr] of ATTRS) {
        for (const el of doc.querySelectorAll(`${sel}[${attr}]`)) {
            const path = resolveRef(file, el.getAttribute(attr));
            const url = path ? await swap(path) : null;
            if (url) el.setAttribute(attr, url);
        }
    }
    for (const el of doc.querySelectorAll('img[srcset], source[srcset]')) el.removeAttribute('srcset');   // src stands in
    for (const el of doc.querySelectorAll('link[rel~="stylesheet"][href]')) {
        const path = resolveRef(file, el.getAttribute('href'));
        const css = path ? await text(path) : null;
        if (css === null) continue;
        const style = doc.createElement('style');
        style.textContent = await rewriteCss(css, path, swap);
        el.replaceWith(style);
    }
    for (const el of doc.querySelectorAll('style')) el.textContent = await rewriteCss(el.textContent, file, swap);
    for (const el of doc.querySelectorAll('[style]')) el.setAttribute('style', await rewriteCss(el.getAttribute('style'), file, swap));
    for (const el of doc.querySelectorAll('script[src]')) {
        const path = resolveRef(file, el.getAttribute('src'));
        if (!path) continue;
        if (el.getAttribute('type') === 'module') {
            // A module's own imports can't be resolved from a data: URL; its file still loads.
            const url = await swap(path);
            if (url) el.setAttribute('src', url);
            continue;
        }
        const js = await text(path);
        if (js === null) continue;
        el.removeAttribute('src');
        el.textContent = js.replace(/<\/script/gi, '<\\/script');
    }
    for (const el of doc.querySelectorAll('a[href], area[href], iframe[src], frame[src], form[action]')) {
        const attr = el.hasAttribute('href') ? 'href' : el.hasAttribute('src') ? 'src' : 'action';
        const ref = el.getAttribute(attr);
        const path = resolveRef(file, ref);
        if (path) el.setAttribute(attr, link(path) + refTail(ref));
    }
    doc.querySelectorAll('base').forEach((el) => el.remove());   // it would move every link
    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
}

const converter = new showdown.Converter({
    metadata: false, noHeaderId: false, tablesHeaderId: false, emoji: false, ghMentions: false, encodeEmails: false,
    completeHTMLDocument: false, tables: true, strikethrough: true, ghCodeBlocks: true, tasklists: true,
    simplifiedAutoLink: true, excludeTrailingPunctuationFromURLs: true, literalMidWordUnderscores: true,
    disableForced4SpacesIndentedSublists: true,
});

/*
 * Markdown as a page: showdown's HTML in a document that runs no script (its
 * headers), so raw HTML in the file can't do anything; local images inlined,
 * links to other files pointing at their previews.
 */
async function renderMarkdown(bytes, file, read, link) {
    const title = file.split('/').pop();
    const src = new TextDecoder().decode(bytes);
    if (src.length > MAX_MARKDOWN) {
        const pre = src.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
        return markdownPage(title, `<p><em>Too long to render; shown as text.</em></p><pre>${pre}</pre>`);
    }
    const doc = new DOMParser().parseFromString(converter.makeHtml(src), 'text/html');
    const swap = inliner(read);
    for (const el of doc.querySelectorAll('img[src]')) {
        const path = resolveRef(file, el.getAttribute('src'));
        const url = path ? await swap(path) : null;
        if (url) el.setAttribute('src', url);
    }
    for (const el of doc.querySelectorAll('a[href]')) {
        const ref = el.getAttribute('href');
        const path = resolveRef(file, ref);
        if (path) el.setAttribute('href', link(path) + refTail(ref));
    }
    // Code blocks that name their language, coloured: this document is the sandboxed one.
    const blocks = [...doc.querySelectorAll('pre > code[class*="language-"]')];
    const hljs = blocks.length ? await loadHighlighter().catch(() => null) : null;
    for (const el of hljs ? blocks : []) {
        const lang = /(?:^|\s)language-([\w+#.-]+)/.exec(el.getAttribute('class'))?.[1]?.toLowerCase();
        const html = highlightHtml(hljs, el.textContent, lang);
        if (html != null) { el.innerHTML = html; el.classList.add('hljs'); }
    }
    return markdownPage(title, doc.body.innerHTML);
}

/* ---- documents ------------------------------------------------------------- */

/*
 * Each document kind's viewer (src/viewers/) and the libraries it needs, as
 * text: they run in the preview's sandbox, never on this page, so they are
 * imported ?raw, and only when a document of that kind is first previewed.
 */
const raw = (p) => p.then((m) => m.default);
const VIEWERS = {
    pdf: async () => ({
        scripts: [await raw(import('../viewers/pdf.js?raw'))],
        assets: {
            pdf: await raw(import('pdfjs-dist/build/pdf.min.mjs?raw')),
            'pdf-worker': await raw(import('pdfjs-dist/build/pdf.worker.min.mjs?raw')),
        },
    }),
    docx: async () => ({
        scripts: await Promise.all([
            raw(import('jszip/dist/jszip.min.js?raw')),
            raw(import('../../node_modules/docx-preview/dist/docx-preview.min.js?raw')),   // not in its exports
            raw(import('../viewers/docx.js?raw')),
        ]),
    }),
    sheet: async () => ({
        scripts: await Promise.all([raw(import('xlsx/dist/xlsx.core.min.js?raw')), raw(import('../viewers/sheet.js?raw'))]),
    }),
    pptx: async () => ({
        scripts: await Promise.all([raw(import('jszip/dist/jszip.min.js?raw')), raw(import('../viewers/pptx.js?raw'))]),
    }),
};
const loaded = new Map();   // kind -> Promise of { scripts, assets }

function viewerOf(kind) {
    if (!loaded.has(kind)) {
        const p = Promise.all([raw(import('../viewers/common.js?raw')), VIEWERS[kind]()])
            .then(([common, v]) => ({ scripts: [common, ...v.scripts], assets: v.assets || {} }));
        p.catch(() => loaded.delete(kind));   // a failed load (offline, a new release) is tried again
        loaded.set(kind, p);
    }
    return loaded.get(kind);
}

/* A document's viewer page (js/preview.js documentPage). */
async function viewerPage(kind, file, bytes) {
    const { scripts, assets } = await viewerOf(kind);
    return documentPage({ title: file.split('/').pop(), kind, file: bytes, scripts, assets });
}
