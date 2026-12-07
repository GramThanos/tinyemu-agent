// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * common.js — what every document viewer shares, in the viewer's sandboxed page
 * (js/preview.js documentPage): the file's bytes, the page's assets, the
 * toolbar, and showing a failure. A classic script, run before the viewer; it
 * is loaded as text (?raw) by src/app/preview.js, never as one of the page's
 * modules.
 */

'use strict';

(() => {
    const $ = (id) => document.getElementById(id);
    const fromBase64 = (b64) => {
        const s = atob(b64.trim());
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
        return out;
    };
    const status = (text, error = false) => {
        const el = $('status');
        el.textContent = text || '';
        el.classList.toggle('error', !!error);
    };
    window.viewer = {
        /** The document's bytes. */
        bytes: () => fromBase64($('file').textContent),
        /** An asset's data: URL. */
        asset: (id) => $(`asset-${id}`).textContent.trim(),
        doc: $('doc'),
        bar: $('bar'),
        status,
        /** A toolbar button. */
        button(label, onClick, title) {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = label;
            if (title) b.title = title;
            b.addEventListener('click', onClick);
            this.bar.append(b);
            return b;
        },
        /** Text in the toolbar, kept to change later. */
        label(text, cls) {
            const s = document.createElement('span');
            s.textContent = text;
            if (cls) s.className = cls;
            this.bar.append(s);
            return s;
        },
        fail(e) {
            console.error(e);
            status(`This document could not be shown: ${e?.message || e}\nDownload it to open it in an app.`, true);
        },
    };
})();
