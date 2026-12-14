// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * preview.js — what the page's previews of workspace files need without a DOM:
 * which files can be previewed, their types, the headers that sandbox them,
 * paths relative to a file, CSS url() rewriting, and the page around rendered
 * Markdown. src/app/preview.js builds the documents; public/sw.js serves them.
 *
 * How a preview is safe: the service worker serves it under preview/<token>/
 * with `Content-Security-Policy: sandbox ...` and no allow-same-origin, so the
 * document's origin is opaque: it can't read this site's storage (projects,
 * chats, keys), nor its other files. An opaque document isn't controlled by the
 * service worker either, so its own files can't be fetched from the workspace:
 * the page inlines a previewed HTML file's local images, styles and scripts as
 * data: URLs (resolveRefs in src/app/preview.js). Its links to other workspace
 * files are navigations, which the service worker does serve. Markdown is
 * rendered to HTML on the page and gets no scripts at all.
 *
 * Documents (PDF, Word, spreadsheets, PowerPoint) are drawn inside their
 * sandbox: the page serves a viewer page that carries the file, the viewer and
 * its libraries as base64 and data: URLs (documentPage), and whose CSP lets it
 * load nothing else, so a document can't reach the network either.
 */

'use strict';

export const PREVIEW_PATH = 'preview/';

const TYPES = {
    html: 'text/html', htm: 'text/html', md: 'text/html', markdown: 'text/html',
    svg: 'image/svg+xml', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json',
    txt: 'text/plain', csv: 'text/csv', xml: 'application/xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
    ico: 'image/x-icon', bmp: 'image/bmp',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf',
    mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
    pdf: 'application/pdf', wasm: 'application/wasm',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    xls: 'application/vnd.ms-excel', ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

/* Documents drawn by a viewer in their sandbox (src/viewers/), by extension. */
const DOCUMENTS = {
    pdf: 'pdf', docx: 'docx', docm: 'docx', xlsx: 'sheet', xlsm: 'sheet', xls: 'sheet', ods: 'sheet', pptx: 'pptx', pptm: 'pptx',
};
const DOCUMENT_KINDS = new Set(Object.values(DOCUMENTS));

/** Whether a preview kind is a document drawn by a viewer (it has no text to show). */
export const isDocumentKind = (kind) => DOCUMENT_KINDS.has(kind);

/* Raster images, shown on a page of their own (imagePage). SVG is text: it has its own kind. */
const IMAGES = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'bmp']);

/** Whether a preview kind has no text to show, so it opens rendered: a document or an image. */
export const opensRendered = (kind) => kind === 'image' || isDocumentKind(kind);

export const extOf = (path) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] || '').toLowerCase();

/** The type a workspace file is served as (Markdown: as the rendered page). */
export const typeOf = (path) => TYPES[extOf(path)] || 'application/octet-stream';

/**
 * What a file's preview is: 'html', 'markdown', 'svg', 'image', a document
 * ('pdf', 'docx', 'sheet', 'pptx'), or null (not previewed).
 */
export function previewKind(path) {
    const e = extOf(path);
    if (DOCUMENTS[e]) return DOCUMENTS[e];
    if (IMAGES.has(e)) return 'image';
    if (e === 'html' || e === 'htm') return 'html';
    if (e === 'md' || e === 'markdown') return 'markdown';
    if (e === 'svg') return 'svg';
    return null;
}

/*
 * The headers of a preview. `sandbox` without allow-same-origin makes the
 * document's origin opaque. HTML may run its own scripts and load from the web
 * (a page the agent made may use a library from a CDN); Markdown runs nothing;
 * a document's viewer runs only what its page carries as data: URLs, and loads
 * nothing from the network; an image's page runs nothing and loads only its
 * image, a data: URL.
 */
export function previewHeaders(kind, type) {
    const common = {
        'Content-Type': `${type}${/^text\/|svg/.test(type) ? '; charset=utf-8' : ''}`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
    };
    const csp = kind === 'image'
        ? "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'"
        : kind === 'markdown'
        ? "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; img-src data: https: http:; "
          + "style-src 'unsafe-inline'; font-src data:; media-src data:"
        : isDocumentKind(kind)
        ? "sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox allow-downloads; default-src 'none'; "
          + "script-src data:; worker-src data: blob:; connect-src data: blob:; img-src data: blob:; "
          + "style-src 'unsafe-inline' data: blob:; font-src data: blob:; media-src data: blob:"
        : "sandbox allow-scripts allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-downloads; "
          + "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'";
    return { ...common, 'Content-Security-Policy': csp };
}

/**
 * A reference in a file at `from` (a volume path) to `ref`, as a volume path,
 * or null when it isn't a file of the volume: a URL with a scheme or a host, a
 * fragment alone, or a path above the volume's top.
 */
export function resolveRef(from, ref) {
    const r = String(ref || '').trim();
    if (!r || r.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(r) || r.startsWith('//')) return null;
    const path = r.split(/[?#]/)[0];
    if (!path) return null;
    const parts = path.startsWith('/') ? [] : from.split('/').slice(0, -1);
    for (const seg of path.split('/')) {
        if (seg === '' || seg === '.') continue;
        if (seg === '..') { if (!parts.filter(Boolean).length) return null; parts.pop(); continue; }
        let s;
        try { s = decodeURIComponent(seg); } catch { s = seg; }
        parts.push(s);
    }
    return `/${parts.filter(Boolean).join('/')}`;
}

/** What follows a reference's path (?query#fragment), kept on a link. */
export const refTail = (ref) => /[?#].*$/.exec(String(ref || ''))?.[0] || '';

/**
 * CSS with each local url(...) and @import replaced through `swap(path)` (a
 * data: URL, or null to leave it). `from` is the stylesheet's own path.
 */
export async function rewriteCss(css, from, swap) {
    const re = /url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/g;
    const found = [...css.matchAll(re)];
    const out = [];
    let at = 0;
    for (const m of found) {
        const ref = m[2] ?? m[4];
        const path = resolveRef(from, ref);
        const data = path ? await swap(path) : null;
        out.push(css.slice(at, m.index));
        out.push(data ? (m[2] !== undefined ? `url("${data}")` : `@import url("${data}")`) : m[0]);
        at = m.index + m[0].length;
    }
    out.push(css.slice(at));
    return out.join('');
}

/** A data: URL of text, as UTF-8. */
export const textDataUrl = (text, type = 'text/javascript') => dataUrl(new TextEncoder().encode(text), type);

/** A data: URL of bytes. */
export function dataUrl(bytes, type) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(s)}`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* highlight.js's classes (src/app/highlight.js), for light and dark: the page's own are in styles.css. */
const CODE_COLOURS = `
 .hljs-comment, .hljs-quote { color: light-dark(#6a737d, #8b949e); font-style: italic; }
 .hljs-keyword, .hljs-selector-tag, .hljs-doctag, .hljs-template-tag, .hljs-type { color: light-dark(#d73a49, #ff7b72); }
 .hljs-string, .hljs-regexp, .hljs-addition, .hljs-meta .hljs-string { color: light-dark(#032f62, #a5d6ff); }
 .hljs-number, .hljs-literal, .hljs-symbol, .hljs-bullet, .hljs-variable.constant_ { color: light-dark(#005cc5, #79c0ff); }
 .hljs-title, .hljs-section, .hljs-title.function_, .hljs-title.class_ { color: light-dark(#6f42c1, #d2a8ff); }
 .hljs-attr, .hljs-attribute, .hljs-property, .hljs-selector-id, .hljs-selector-class, .hljs-name { color: light-dark(#22863a, #7ee787); }
 .hljs-built_in, .hljs-meta, .hljs-variable, .hljs-template-variable, .hljs-params { color: light-dark(#e36209, #ffa657); }
 .hljs-deletion { color: light-dark(#b31d28, #ffa198); }
 .hljs-emphasis { font-style: italic; } .hljs-strong { font-weight: bold; }`;

/** The page around rendered Markdown. */
export function markdownPage(title, bodyHtml) {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
 :root { color-scheme: light dark; background: Canvas; color: CanvasText; }
 a { color: LinkText; }
 body { font: 16px/1.6 system-ui, sans-serif; max-width: 52rem; margin: 2rem auto; padding: 0 1rem; }
 pre, code { font: 0.9em ui-monospace, monospace; } pre { padding: .8rem; overflow: auto; background: #8881; border-radius: 6px; }
 code { background: #8881; padding: .1em .3em; border-radius: 4px; } pre code { background: none; padding: 0; }
 table { border-collapse: collapse; } th, td { border: 1px solid #8886; padding: .3rem .6rem; }
 img { max-width: 100%; } blockquote { margin: 0; padding-left: 1rem; border-left: 3px solid #8886; color: #888; }
${CODE_COLOURS}
</style></head><body>
${bodyHtml}
</body></html>`;
}

/**
 * The page that shows an image: fitted to the window (never enlarged), on a
 * checkerboard so transparency shows. A click switches between fitted and
 * actual size, with no script: the image is a checkbox's label.
 */
export function imagePage(title, bytes, type) {
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
 :root { color-scheme: light dark; background: Canvas; }
 body { margin: 0; min-height: 100vh; display: flex; }
 #full { position: absolute; opacity: 0; pointer-events: none; }
 label { margin: auto; cursor: zoom-in; line-height: 0; }   /* auto margins: a large image scrolls from its edge */
 img { display: block; max-width: 100vw; max-height: 100vh;
   background: repeating-conic-gradient(#8883 0 25%, transparent 0 50%) 0 0 / 16px 16px; }
 #full:checked + label { cursor: zoom-out; }
 #full:checked + label img { max-width: none; max-height: none; }
</style></head><body>
<input type="checkbox" id="full"><label for="full"><img alt="${esc(title)}" src="${dataUrl(bytes, type)}"></label>
</body></html>`;
}

/* The page around a document's viewer; the viewer fills #bar and #doc. */
const DOCUMENT_CSS = `
 :root { color-scheme: light dark; background: Canvas; color: CanvasText; font: 14px/1.4 system-ui, sans-serif; }
 body { margin: 0; }
 #bar { position: sticky; top: 0; z-index: 10; display: flex; gap: .4rem; align-items: center; flex-wrap: wrap;
   padding: .35rem .6rem; background: Canvas; border-bottom: 1px solid #8884; }
 #bar:empty { display: none; }
 #bar button { font: inherit; padding: .1rem .5rem; } #bar .grow { flex: 1; }
 #bar button[aria-pressed="true"] { font-weight: 600; }
 #status { padding: 1rem; color: GrayText; } #status:empty { display: none; }
 #status.error { color: #c33; white-space: pre-wrap; }
`;

/**
 * The page that draws a document in its sandbox. Nothing from the file or the
 * libraries is parsed as its HTML: the title is escaped, everything else is
 * base64 (the file) or a data: URL (scripts and assets).
 * - kind: the preview kind, for the viewer;
 * - file: the document's bytes, read by the viewer from #file;
 * - scripts: classic scripts (libraries, then the viewer), in order, as text;
 * - assets: other text the viewer reads by id (a module, a worker), as data:
 *   URLs in `#asset-<id>`.
 */
export function documentPage({ title, kind, file, scripts, assets = {} }) {
    const b64 = dataUrl(file, 'application/octet-stream').slice('data:application/octet-stream;base64,'.length);
    const parts = [`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${DOCUMENT_CSS}</style></head><body data-kind="${esc(kind)}">
<div id="bar"></div><div id="status">Opening ${esc(title)}…</div><main id="doc"></main>
<script type="application/octet-stream" id="file">${b64}</script>`];
    for (const [id, text] of Object.entries(assets)) {
        if (!/^[a-z0-9-]+$/.test(id)) throw new Error(`bad asset id: ${id}`);
        parts.push(`<script type="application/octet-stream" id="asset-${id}">${textDataUrl(text)}</script>`);
    }
    for (const text of scripts) parts.push(`<script src="${textDataUrl(text)}"></script>`);
    parts.push('</body></html>');
    return parts.join('\n');
}
