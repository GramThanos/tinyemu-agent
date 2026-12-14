// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * highlight.js — syntax colouring of code (highlight.js), for the Files panel's
 * text preview, code blocks in the chat and in Markdown previews.
 *
 * highlight.js answers with HTML, and file and model text never goes into the
 * page as HTML: its answer is parsed in an inert document and turned into plain
 * tokens (text, or a span's classes and children), only `hljs-` classes kept,
 * which React draws (src/components/Code.jsx). In a Markdown preview, a
 * sandboxed document, its HTML goes in as it is.
 *
 * The library is loaded on first use (import()), and code past MAX_CODE isn't
 * coloured: highlighting is synchronous.
 */

'use strict';

const MAX_CODE = 256 * 1024;

/* File names and extensions highlight.js has no alias for. */
const NAMES = { makefile: 'makefile', gnumakefile: 'makefile', dockerfile: 'dockerfile', containerfile: 'dockerfile', cmakelists: 'cmake' };
const EXTS = { tsx: 'typescript', mts: 'typescript', cts: 'typescript', htm: 'xml', svg: 'xml', jsonl: 'json', ps1: 'powershell', psm1: 'powershell', mk: 'makefile', cmake: 'cmake' };

/** The language to colour a file as, from its name (or null); checked against the library when loaded. */
export function languageOf(path) {
    const name = String(path || '').split('/').pop().toLowerCase();
    const base = name.replace(/\.txt$/, '');
    if (NAMES[base]) return NAMES[base];
    const ext = /\.([a-z0-9+]+)$/.exec(name)?.[1];
    if (!ext || ext === 'txt' || ext === 'log') return null;
    return EXTS[ext] || ext;
}

let loading = null;
/** The library, with its common languages and a few more. */
export function loadHighlighter() {
    loading ||= Promise.all([
        import('highlight.js/lib/common'),
        import('highlight.js/lib/languages/dockerfile'),
        import('highlight.js/lib/languages/powershell'),
        import('highlight.js/lib/languages/cmake'),
    ]).then(([common, dockerfile, powershell, cmake]) => {
        const hljs = common.default;
        hljs.registerLanguage('dockerfile', dockerfile.default);
        hljs.registerLanguage('powershell', powershell.default);
        hljs.registerLanguage('cmake', cmake.default);
        return hljs;
    });
    loading.catch(() => { loading = null; });   // offline, a new release: tried again later
    return loading;
}

/** highlight.js's HTML of `text` as `lang`, or null when it has no such language or the text is too long. */
export function highlightHtml(hljs, text, lang) {
    if (!lang || !text || text.length > MAX_CODE || !hljs.getLanguage(lang)) return null;
    try {
        return hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    } catch {
        return null;
    }
}

/* Classes kept on a token: highlight.js's scopes (`hljs-title`, and their `function_` suffixes). */
const CLASS = /^(hljs-[a-z][\w-]*|[a-z]+_+)$/;

function tokensOf(node) {
    const out = [];
    for (const c of node.childNodes) {
        if (c.nodeType === 3) out.push(c.nodeValue);
        else if (c.nodeType === 1) {
            const cls = (c.getAttribute('class') || '').split(/\s+/).filter((x) => CLASS.test(x)).join(' ');
            out.push({ cls, kids: tokensOf(c) });
        }
    }
    return out;
}

/**
 * `text` as tokens (strings, or { cls, kids }), coloured as `lang`; null when it
 * can't be (no such language, too long, no DOM).
 */
export async function highlightTokens(text, lang) {
    if (!lang || !text || text.length > MAX_CODE || typeof DOMParser === 'undefined') return null;
    const html = highlightHtml(await loadHighlighter(), text, lang);
    if (html == null) return null;
    // A <div>, not a <pre>: the parser drops a <pre>'s first newline.
    const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
    const box = doc.body.firstChild;
    // Only if nothing was lost: the tokens' text must be the text (the parser makes CRLF LF).
    return box?.textContent === text.replace(/\r\n?/g, '\n') ? tokensOf(box) : null;
}
