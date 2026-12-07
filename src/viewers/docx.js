// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * docx.js — the Word viewer, in its sandboxed page: docx-preview (with JSZip,
 * both loaded before this script as globals) turns the document into HTML pages.
 * Images and embedded fonts become data: URLs; nothing is fetched.
 */

'use strict';

(async () => {
    const { viewer: v } = window;
    const style = document.createElement('style');
    style.textContent = '#doc .docx-wrapper { padding: 16px 0; } #doc .docx-wrapper > section.docx { max-width: 100%; box-sizing: border-box; }';
    document.head.append(style);
    // docx-preview empties the element its styles go in: give it one of its own, not <head>.
    const styles = document.createElement('div');
    styles.hidden = true;
    document.body.append(styles);
    await window.docx.renderAsync(v.bytes(), v.doc, styles, {
        inWrapper: true, ignoreLastRenderedPageBreak: true, experimental: true, useBase64URL: true,
        renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true,
        renderComments: false, renderChanges: false,
    });
    v.status('');
})().catch((e) => window.viewer.fail(e));
