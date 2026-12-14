// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Tests of previews of workspace files (js/preview.js): which files have one,
 * the headers that sandbox them, references resolved from a file, CSS url()
 * rewriting; and the service worker's preview route refusing what isn't
 * sandboxed; documents' viewer pages. Building documents needs a DOM: that part was tried in a browser.
 * Run: node tests/preview.test.mjs
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { dataUrl, documentPage, imagePage, isDocumentKind, opensRendered, markdownPage, PREVIEW_PATH, previewHeaders, previewKind, refTail, resolveRef, rewriteCss, textDataUrl, typeOf } from '../js/preview.js';
import { ReadOnlyError, VolumeHost } from '../js/volumes.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}

await test('which files have a preview, and their types', () => {
    assert.equal(previewKind('/a/index.HTML'), 'html');
    assert.equal(previewKind('/a/b.htm'), 'html');
    assert.equal(previewKind('/README.md'), 'markdown');
    assert.equal(previewKind('/x.markdown'), 'markdown');
    assert.equal(previewKind('/logo.svg'), 'svg');
    for (const f of ['/a.png', '/b.JPG', '/c.jpeg', '/d.gif', '/e.webp', '/f.avif', '/g.ico', '/h.bmp']) assert.equal(previewKind(f), 'image', f);
    assert.ok(opensRendered('image') && opensRendered('pdf') && !opensRendered('svg') && !opensRendered('html'));
    assert.equal(previewKind('/a.txt'), null);
    assert.equal(previewKind('/noext'), null);
    assert.equal(typeOf('/a/b.css'), 'text/css');
    assert.equal(typeOf('/a/b.PNG'), 'image/png');
    assert.equal(typeOf('/a/b.weird'), 'application/octet-stream');
});

await test('every preview is sandboxed, without allow-same-origin; Markdown runs nothing', () => {
    for (const kind of ['html', 'markdown', 'svg', 'file']) {
        const h = previewHeaders(kind, 'text/html');
        assert.match(h['Content-Security-Policy'], /^sandbox[ ;]/, kind);
        assert.doesNotMatch(h['Content-Security-Policy'], /allow-same-origin/, kind);
        assert.equal(h['X-Content-Type-Options'], 'nosniff');
        assert.equal(h['Cache-Control'], 'no-store');
    }
    const md = previewHeaders('markdown', 'text/html')['Content-Security-Policy'];
    assert.doesNotMatch(md, /allow-scripts/);
    assert.match(md, /default-src 'none'/);
    assert.doesNotMatch(md, /script-src/);   // none: default-src 'none' covers scripts
    assert.match(previewHeaders('html', 'text/html')['Content-Security-Policy'], /allow-scripts/);
    assert.equal(previewHeaders('html', 'text/html')['Content-Type'], 'text/html; charset=utf-8');
    assert.equal(previewHeaders('file', 'image/png')['Content-Type'], 'image/png');
    const img = previewHeaders('image', 'text/html')['Content-Security-Policy'];
    assert.match(img, /^sandbox;/);
    assert.doesNotMatch(img, /allow-/);
    assert.match(img, /default-src 'none'/);
});

await test('an image\'s page carries it as a data: URL, its name escaped', () => {
    const page = imagePage('a<b>.png', new Uint8Array([137, 80, 78, 71]), 'image/png');
    assert.match(page, /src="data:image\/png;base64,iVBORw=="/);
    assert.match(page, /<title>a&lt;b&gt;\.png<\/title>/);
    assert.doesNotMatch(page, /<script/);
});

await test('references resolve within the volume, and nothing else does', () => {
    assert.equal(resolveRef('/site/index.html', 'style.css'), '/site/style.css');
    assert.equal(resolveRef('/site/index.html', './img/a.png?x=1#y'), '/site/img/a.png');
    assert.equal(resolveRef('/site/pages/a.html', '../b.html'), '/site/b.html');
    assert.equal(resolveRef('/site/index.html', '/root.css'), '/root.css');
    assert.equal(resolveRef('/site/index.html', 'my%20file.txt'), '/site/my file.txt');
    assert.equal(resolveRef('/index.html', '../../etc/passwd'), null);
    for (const ref of ['https://cdn.example/x.js', '//cdn.example/x.js', 'data:image/png;base64,AA', 'javascript:alert(1)', '#top', '', '?q', 'mailto:a@b']) {
        assert.equal(resolveRef('/site/index.html', ref), null, ref);
    }
    assert.equal(refTail('notes.md#top'), '#top');
    assert.equal(refTail('a.html?x=1#y'), '?x=1#y');
    assert.equal(refTail('a.html'), '');
});

await test('CSS: local url() and @import become what swap gives; the rest stays', async () => {
    const seen = [];
    const css = 'a { background: url(img/a.png) } b { background: url("https://x/y.png") } @import "base.css"; c { src: url(\'../f.woff\') } d { x: url(missing.png) }';
    const out = await rewriteCss(css, '/site/css/main.css', async (p) => { seen.push(p); return p.endsWith('missing.png') ? null : `data:${p}`; });
    assert.deepEqual(seen, ['/site/css/img/a.png', '/site/css/base.css', '/site/f.woff', '/site/css/missing.png']);
    assert.match(out, /url\("data:\/site\/css\/img\/a\.png"\)/);
    assert.match(out, /url\("https:\/\/x\/y\.png"\)/);
    assert.match(out, /@import url\("data:\/site\/css\/base\.css"\)/);
    assert.match(out, /url\("data:\/site\/f\.woff"\)/);
    assert.match(out, /url\(missing\.png\)/);
});

await test('data: URLs and the Markdown page', () => {
    assert.equal(dataUrl(new TextEncoder().encode('hi'), 'text/plain'), 'data:text/plain;base64,aGk=');
    const big = new Uint8Array(200000).fill(65);
    assert.equal(Buffer.from(dataUrl(big, 'x/y').split(',')[1], 'base64').length, 200000);
    const page = markdownPage('<evil>&"', '<p>x</p>');
    assert.match(page, /<title>&lt;evil&gt;&amp;&quot;<\/title>/);
    assert.match(page, /<p>x<\/p>/);
    assert.doesNotMatch(page, /<script/);
});

await test('the service worker serves previews only from the page, sandboxed', () => {
    const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
    assert.ok(sw.includes(`const PREVIEW_PATH = '${PREVIEW_PATH}';`));
    assert.match(sw, /\^sandbox/);                   // an answer must start with sandbox
    assert.match(sw, /allow-same-origin\/\.test/);   // and must not allow the page's origin
    assert.match(sw, /'Content-Security-Policy': 'sandbox'/);   // its own error pages too
});

await test('a volume host another tab owns refuses writes, saves nothing, and reads again', async () => {
    let readOnly = false;
    const data = new Map([['/a.txt', 'one']]);
    let flushes = 0;
    let opens = 0;
    const open = async () => {
        opens++;
        const files = new Map(data);
        return {
            getFile: (p) => (files.has(p) ? new TextEncoder().encode(files.get(p)) : null),
            putFile: (p, b) => { files.set(p, new TextDecoder().decode(b)); },
            listDir: () => [...files.keys()].map((k) => ({ name: k.slice(1), dir: false })),
            removePath: (p) => files.delete(p),
            flush: async () => { flushes++; for (const [k, v] of files) data.set(k, v); },
        };
    };
    const host = new VolumeHost([{ name: 'workspace', storageKey: 't' }], { open, readOnly: () => readOnly });
    await host.volumePutFile('workspace', '/b.txt', new TextEncoder().encode('two'));
    await host.flushPage();
    assert.equal(data.get('/b.txt'), 'two');
    readOnly = true;
    await assert.rejects(host.volumePutFile('workspace', '/c.txt', new Uint8Array(1)), ReadOnlyError);
    await assert.rejects(host.volumeDelete('workspace', '/a.txt'), ReadOnlyError);
    await assert.rejects(host.volumeMkdir('workspace', '/d'), ReadOnlyError);
    await assert.rejects(host.volumeRename('workspace', '/a.txt', '/z.txt'), ReadOnlyError);
    const before = flushes;
    await host.flushPage();
    assert.equal(flushes, before);   // its copy is never saved over the other tab's
    // The other tab changed the files: reading again shows them.
    data.set('/a.txt', 'changed elsewhere');
    assert.equal(new TextDecoder().decode(await host.volumeGetFile('workspace', '/a.txt')), 'one');
    await host.reload();
    assert.equal(new TextDecoder().decode(await host.volumeGetFile('workspace', '/a.txt')), 'changed elsewhere');
    assert.equal(opens, 2);
    readOnly = false;
    await host.volumePutFile('workspace', '/c.txt', new TextEncoder().encode('3'));
    clearInterval(host._timer);
});

await test('documents: their kinds, a viewer that loads nothing from the network', () => {
    assert.equal(previewKind('/r/report.PDF'), 'pdf');
    assert.equal(previewKind('/a.docx'), 'docx');
    for (const f of ['/a.xlsx', '/a.xlsm', '/a.xls', '/a.ods']) assert.equal(previewKind(f), 'sheet', f);
    assert.equal(previewKind('/deck.pptx'), 'pptx');
    assert.equal(previewKind('/old.doc'), null);
    assert.equal(previewKind('/old.ppt'), null);
    for (const k of ['pdf', 'docx', 'sheet', 'pptx']) assert.ok(isDocumentKind(k), k);
    for (const k of ['html', 'markdown', 'svg', 'file', null]) assert.ok(!isDocumentKind(k), String(k));
    assert.match(typeOf('/a.docx'), /wordprocessingml/);
    for (const k of ['pdf', 'docx', 'sheet', 'pptx']) {
        const csp = previewHeaders(k, 'text/html')['Content-Security-Policy'];
        assert.match(csp, /^sandbox allow-scripts[ ;]/, k);
        assert.doesNotMatch(csp, /allow-same-origin|allow-forms/, k);
        assert.match(csp, /default-src 'none'/, k);
        assert.match(csp, /script-src data:;/, k);
        assert.doesNotMatch(csp, /https?:|\*|'unsafe-eval'/, k);   // nothing from the network, no eval
        assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /unsafe-inline/, k);
    }
});

await test('a viewer page carries everything as base64 or data: URLs, and escapes its title', () => {
    const evil = '</script><script>alert(1)</script><!--';
    const file = new TextEncoder().encode(evil);
    const html = documentPage({ title: `<b>&"${evil}.pdf`, kind: 'pdf', file, scripts: ['window.a = "' + evil + '";', 'b()'], assets: { 'pdf-worker': evil } });
    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.equal(html.split('</script>').length - 1, 4);   // the file, one asset, two scripts: nothing of theirs closes one
    assert.doesNotMatch(html, /<script>/);                 // no inline script runs
    assert.doesNotMatch(html, /<script>alert|<\/script><script>|<!--/);   // the title's text is escaped
    assert.ok(html.includes('<title>&lt;b&gt;&amp;&quot;&lt;/script&gt;'));
    assert.ok(html.includes('<body data-kind="pdf">'));
    const b64 = /<script type="application\/octet-stream" id="file">([^<]*)<\/script>/.exec(html)[1];
    assert.equal(Buffer.from(b64, 'base64').toString(), evil);
    assert.ok(html.includes(`<script type="application/octet-stream" id="asset-pdf-worker">${textDataUrl(evil)}</script>`));
    const srcs = [...html.matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
    assert.deepEqual(srcs, [textDataUrl('window.a = "' + evil + '";'), textDataUrl('b()')]);
    assert.equal(Buffer.from(srcs[1].split(',')[1], 'base64').toString(), 'b()');
    assert.ok(textDataUrl('é').startsWith('data:text/javascript;base64,'));
    assert.equal(Buffer.from(textDataUrl('é').split(',')[1], 'base64').toString(), 'é');
    assert.throws(() => documentPage({ title: 't', kind: 'pdf', file, scripts: [], assets: { 'a"b': 'x' } }), /bad asset id/);
});

await test('code is coloured by its file name', async () => {
    const { languageOf } = await import('../src/app/highlight.js');
    assert.equal(languageOf('/a/b.py'), 'py');
    assert.equal(languageOf('/a/App.tsx'), 'typescript');
    assert.equal(languageOf('/Makefile'), 'makefile');
    assert.equal(languageOf('/x/Dockerfile'), 'dockerfile');
    assert.equal(languageOf('/notes.txt'), null);
    assert.equal(languageOf('/noext'), null);
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
