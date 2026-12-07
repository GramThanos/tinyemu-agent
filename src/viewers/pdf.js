// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * pdf.js — the PDF viewer, in its sandboxed page: Mozilla's PDF.js
 * (pdfjs-dist) from the page's assets, its worker started from a data: URL,
 * pages drawn on canvas as they scroll into view, with a text layer so text
 * can be selected and found with the browser's Find. Zoom buttons; fit to
 * width at first.
 *
 * No fonts, CMaps or image decoders are fetched (the page loads nothing):
 * fonts a PDF doesn't embed use the system's, and some image formats (JPEG
 * 2000, JBIG2) may not draw.
 */

'use strict';

(async () => {
    const { viewer: v } = window;
    const pdfjs = await import(v.asset('pdf'));
    pdfjs.GlobalWorkerOptions.workerPort = new Worker(v.asset('pdf-worker'), { type: 'module' });
    const pdf = await pdfjs.getDocument({ data: v.bytes(), isEvalSupported: false, useSystemFonts: true }).promise;

    const style = document.createElement('style');
    style.textContent = `
 #doc { display: flex; flex-direction: column; align-items: center; gap: 12px; background: #8882; padding: 12px 0; min-height: 100vh; }
 .page { position: relative; background: white; box-shadow: 0 1px 4px #0004; }
 .page canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
 .textLayer { position: absolute; inset: 0; overflow: clip; line-height: 1; text-align: initial; transform-origin: 0 0;
   -webkit-text-size-adjust: none; text-size-adjust: none; forced-color-adjust: none; z-index: 1;
   --min-font-size: 1; --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
   --min-font-size-inv: calc(1 / var(--min-font-size)); }
 .textLayer :is(span, br) { color: transparent; position: absolute; white-space: pre; cursor: text; transform-origin: 0% 0%; }
 .textLayer > :not(.markedContent), .textLayer .markedContent span:not(.markedContent) {
   --font-height: 0; font-size: calc(var(--text-scale-factor) * var(--font-height));
   --scale-x: 1; --rotate: 0deg; transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv)); }
 .textLayer .markedContent { display: contents; }
 .textLayer ::selection { background: rgb(0 0 255 / 0.25); }
`;
    document.head.append(style);

    const pages = [];
    for (let i = 1; i <= pdf.numPages; i++) pages.push({ n: i, page: null, el: null, drawn: 0 });
    const first = await pdf.getPage(1);
    const base = first.getViewport({ scale: 1 });
    const fitWidth = () => Math.min(2, Math.max(0.25, (document.documentElement.clientWidth - 32) / base.width));
    // Fitting to the width until the reader zooms: a panel's frame may still be resizing.
    let fitting = true;
    let scale = fitWidth();
    let generation = 0;

    v.status('');
    v.button('−', () => { fitting = false; zoom(scale / 1.2); }, 'Zoom out');
    const shown = v.label('');
    v.button('+', () => { fitting = false; zoom(scale * 1.2); }, 'Zoom in');
    v.button('Fit width', () => { fitting = true; zoom(fitWidth()); }, 'Fit the page to the width');
    let resizing = 0;
    window.addEventListener('resize', () => {
        clearTimeout(resizing);
        resizing = setTimeout(() => { if (fitting && Math.abs(fitWidth() - scale) > 0.01) zoom(fitWidth()); }, 150);
    });
    v.label('', 'grow');
    v.label(`${pdf.numPages} page${pdf.numPages === 1 ? '' : 's'}`);

    const seen = new IntersectionObserver((entries) => {
        for (const e of entries) if (e.isIntersecting) draw(pages[Number(e.target.dataset.n) - 1]);
    }, { rootMargin: '600px 0px' });

    async function draw(p) {
        const gen = generation;
        if (p.drawn === gen) return;
        p.drawn = gen;
        p.page ||= await pdf.getPage(p.n);
        if (gen !== generation) return;
        const viewport = p.page.getViewport({ scale });
        p.el.style.width = `${Math.floor(viewport.width)}px`;
        p.el.style.height = `${Math.floor(viewport.height)}px`;
        const out = window.devicePixelRatio || 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width * out);
        canvas.height = Math.floor(viewport.height * out);
        const text = document.createElement('div');
        text.className = 'textLayer';
        p.el.replaceChildren(canvas, text);
        try {
            await p.page.render({
                canvas, canvasContext: canvas.getContext('2d'), viewport,
                transform: out === 1 ? null : [out, 0, 0, out, 0, 0],
            }).promise;
            if (gen !== generation) return;
            await new pdfjs.TextLayer({ textContentSource: p.page.streamTextContent(), container: text, viewport }).render();
        } catch (e) {
            if (e?.name !== 'RenderingCancelledException') console.warn(`page ${p.n}:`, e);
        }
    }

    function layout() {
        generation++;
        shown.textContent = `${Math.round(scale * 100)}%`;
        for (const p of pages) {
            // Pages not yet loaded take the first page's size until drawn.
            const vp = (p.page || first).getViewport({ scale });
            if (!p.el) {
                p.el = document.createElement('div');
                p.el.className = 'page';
                p.el.dataset.n = String(p.n);
                p.el.setAttribute('aria-label', `Page ${p.n}`);
                v.doc.append(p.el);
                seen.observe(p.el);
            }
            p.el.style.width = `${Math.floor(vp.width)}px`;
            p.el.style.height = `${Math.floor(vp.height)}px`;
            p.el.style.setProperty('--scale-factor', String(scale));
            p.el.style.setProperty('--total-scale-factor', String(scale));
            p.el.style.setProperty('--user-unit', '1');
        }
        // Redraw what is in view now; the rest redraws as it scrolls in.
        seen.disconnect();
        for (const p of pages) seen.observe(p.el);
    }

    function zoom(to) {
        const top = window.scrollY / Math.max(1, document.documentElement.scrollHeight);
        scale = Math.min(5, Math.max(0.25, to));
        layout();
        window.scrollTo(0, top * document.documentElement.scrollHeight);
    }

    layout();
})().catch((e) => window.viewer.fail(e));
