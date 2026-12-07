// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * pptx.js — the PowerPoint viewer, in its sandboxed page: a small renderer of
 * PresentationML over JSZip (a global, loaded before this script). Each slide is
 * drawn as positioned boxes, in pixels at 96 dpi (9525 EMU a pixel), then
 * scaled to the page's width. It draws what most decks are made of: text boxes
 * and placeholders (sizes, colours, bullets and alignment inherited from the
 * layout, the master and the theme), pictures, filled rectangles, ellipses and
 * lines, groups, tables and backgrounds. Charts, SmartArt, other shapes' outlines
 * and effects are approximated or shown as boxes. Text is drawn as text, never
 * as HTML.
 */

'use strict';

(async () => {
    const { viewer: v, JSZip } = window;
    const EMU = 9525;
    const px = (emu) => Number(emu || 0) / EMU;
    const zip = await JSZip.loadAsync(v.bytes());

    /* ---- the package ---------------------------------------------------- */

    const xmlCache = new Map();
    async function xml(path) {
        if (!path) return null;
        if (!xmlCache.has(path)) {
            const f = zip.file(path);
            xmlCache.set(path, f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null);
        }
        return xmlCache.get(path);
    }
    const kids = (el, name) => (el ? [...el.children].filter((c) => c.localName === name) : []);
    const kid = (el, name) => kids(el, name)[0] || null;
    const path = (el, ...names) => names.reduce((e, n) => kid(e, n), el);
    const attr = (el, name) => el?.getAttribute(name) ?? null;
    const rid = (el, name) => el?.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', name) ?? null;

    function resolve(from, target) {
        if (target.startsWith('/')) return target.slice(1);
        const parts = from.split('/').slice(0, -1);
        for (const seg of target.split('/')) {
            if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg);
        }
        return parts.join('/');
    }
    async function rels(part) {
        const dir = part.split('/').slice(0, -1).join('/');
        const doc = await xml(`${dir ? `${dir}/` : ''}_rels/${part.split('/').pop()}.rels`);   // '' is the package's own
        const map = new Map();
        for (const r of doc ? [...doc.documentElement.children] : []) {
            if (attr(r, 'TargetMode') === 'External') continue;
            map.set(attr(r, 'Id'), { type: attr(r, 'Type') || '', target: resolve(part, attr(r, 'Target') || '') });
        }
        return map;
    }
    const relOfType = (map, type) => [...map.values()].find((r) => r.type.endsWith(`/${type}`))?.target || null;

    const MEDIA = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml', webp: 'image/webp', tif: 'image/tiff', tiff: 'image/tiff' };
    const mediaCache = new Map();
    async function media(target) {
        if (!mediaCache.has(target)) {
            const type = MEDIA[(/\.([a-z0-9]+)$/i.exec(target)?.[1] || '').toLowerCase()];
            const f = zip.file(target);
            mediaCache.set(target, type && f ? URL.createObjectURL(new Blob([await f.async('uint8array')], { type })) : null);
        }
        return mediaCache.get(target);
    }

    /* ---- colours ------------------------------------------------------- */

    const PRESET = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', grey: '808080' };

    function rgbToHsl(r, g, b) {
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2;
        if (mx === mn) return [0, 0, l];
        const d = mx - mn, s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
        const h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
        return [h / 6, s, l];
    }
    function hslToRgb(h, s, l) {
        if (!s) return [l, l, l];
        const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
        const f = (t) => {
            t = (t + 1) % 1;
            return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p;
        };
        return [f(h + 1 / 3), f(h), f(h - 1 / 3)];
    }

    /* A colour element's parent (solidFill, a gradient stop, ...) as CSS, or null. */
    function color(parent, theme) {
        const el = parent && [...parent.children].find((c) => /^(srgbClr|schemeClr|sysClr|prstClr|scrgbClr|hslClr)$/.test(c.localName));
        if (!el) return null;
        let hex = null;
        if (el.localName === 'srgbClr') hex = attr(el, 'val');
        else if (el.localName === 'sysClr') hex = attr(el, 'lastClr') || (attr(el, 'val') === 'window' ? 'FFFFFF' : '000000');
        else if (el.localName === 'prstClr') hex = PRESET[attr(el, 'val')] || '000000';
        else if (el.localName === 'schemeClr') hex = theme.scheme(attr(el, 'val'));
        if (!hex) return null;
        let r = parseInt(hex.slice(0, 2), 16) / 255, g = parseInt(hex.slice(2, 4), 16) / 255, b = parseInt(hex.slice(4, 6), 16) / 255;
        let alpha = 1;
        for (const m of el.children) {
            const val = Number(attr(m, 'val')) / 100000;
            if (m.localName === 'alpha') alpha = val;
            else if (m.localName === 'lumMod' || m.localName === 'lumOff') {
                const [h, s, l] = rgbToHsl(r, g, b);
                [r, g, b] = hslToRgb(h, s, Math.min(1, Math.max(0, m.localName === 'lumMod' ? l * val : l + val)));
            } else if (m.localName === 'tint') { r += (1 - r) * (1 - val); g += (1 - g) * (1 - val); b += (1 - b) * (1 - val); }
            else if (m.localName === 'shade') { r *= val; g *= val; b *= val; }
        }
        const c = (x) => Math.round(Math.min(1, Math.max(0, x)) * 255);
        return `rgb(${c(r)} ${c(g)} ${c(b)} / ${alpha})`;
    }

    /* A shape's fill as CSS background, from spPr (or a background's bgPr). */
    async function fill(spPr, theme, relMap, styleEl) {
        if (!spPr) return null;
        if (kid(spPr, 'noFill')) return 'none';
        const solid = kid(spPr, 'solidFill');
        if (solid) return color(solid, theme);
        const grad = kid(spPr, 'gradFill');
        if (grad) {
            const stops = kids(path(grad, 'gsLst'), 'gs').map((gs) => `${color(gs, theme) || 'transparent'} ${Number(attr(gs, 'pos')) / 1000}%`);
            const ang = Number(attr(kid(grad, 'lin'), 'ang') || 5400000) / 60000 + 90;
            return stops.length ? `linear-gradient(${ang}deg, ${stops.join(', ')})` : null;
        }
        const blip = path(spPr, 'blipFill', 'blip');
        if (blip) {
            const url = await media(relMap.get(rid(blip, 'embed'))?.target);
            return url ? `center / cover no-repeat url("${url}")` : null;
        }
        const ref = styleEl && kid(styleEl, 'fillRef');
        if (ref && Number(attr(ref, 'idx')) > 0) return color(ref, theme);
        return null;
    }

    /* ---- the theme, masters and layouts ------------------------------------ */

    async function themeOf(masterPath, masterDoc) {
        const tPath = relOfType(await rels(masterPath), 'theme');
        const tDoc = await xml(tPath);
        const scheme = {};
        for (const c of path(tDoc?.documentElement, 'themeElements', 'clrScheme')?.children || []) {
            const e = c.firstElementChild;
            scheme[c.localName] = e?.localName === 'sysClr' ? attr(e, 'lastClr') : attr(e, 'val');
        }
        const map = {};
        const clrMap = kid(masterDoc.documentElement, 'clrMap');
        for (const a of clrMap?.attributes || []) map[a.name] = a.value;
        const fonts = path(tDoc?.documentElement, 'themeElements', 'fontScheme');
        return {
            scheme: (name) => scheme[map[name] || name] || scheme[name] || null,
            major: attr(path(fonts, 'majorFont', 'latin'), 'typeface'),
            minor: attr(path(fonts, 'minorFont', 'latin'), 'typeface'),
        };
    }

    const phType = (sp) => {
        const ph = path(sp, 'nvSpPr', 'nvPr', 'ph') || path(sp, 'nvPicPr', 'nvPr', 'ph');
        return ph ? { type: attr(ph, 'type') || 'body', idx: attr(ph, 'idx') } : null;
    };
    function findPh(tree, ph) {
        if (!tree || !ph) return null;
        const all = [...tree.getElementsByTagNameNS('*', 'sp')].map((sp) => ({ sp, ph: phType(sp) })).filter((x) => x.ph);
        return (ph.idx != null && all.find((x) => x.ph.idx === ph.idx))?.sp
            || all.find((x) => x.ph.type === ph.type)?.sp
            || (ph.type === 'ctrTitle' && all.find((x) => x.ph.type === 'title')?.sp)
            || (ph.type === 'subTitle' && all.find((x) => x.ph.type === 'body')?.sp)
            || null;
    }

    /* ---- text -------------------------------------------------------------- */

    /* Where a paragraph's properties come from, most specific first. */
    function levelProps(lists, lvl) {
        const name = `lvl${lvl + 1}pPr`;
        return lists.map((l) => kid(l, name)).filter(Boolean);
    }
    function first(els, get) {
        for (const el of els) { const x = get(el); if (x != null && x !== '') return x; }
        return null;
    }

    function textBody(txBody, ctx) {
        const { theme, lists, fontScale, fontColor, isTitle } = ctx;
        const box = document.createElement('div');
        box.className = 'tx';
        const bodyPr = kid(txBody, 'bodyPr');
        const ins = (name, d) => px(attr(bodyPr, name) ?? d);
        box.style.padding = `${ins('tIns', 45720)}px ${ins('rIns', 91440)}px ${ins('bIns', 45720)}px ${ins('lIns', 91440)}px`;
        const anchor = attr(bodyPr, 'anchor') || ctx.anchor || 't';
        box.style.justifyContent = anchor === 'ctr' ? 'center' : anchor === 'b' ? 'flex-end' : 'flex-start';
        if (attr(bodyPr, 'wrap') === 'none') box.style.whiteSpace = 'pre';
        const scale = Number(attr(kid(bodyPr, 'normAutofit'), 'fontScale') || 100000) / 100000 * (fontScale || 1);
        const own = kid(txBody, 'lstStyle');
        const allLists = [own, ...lists].filter(Boolean);
        const counters = [];
        for (const p of kids(txBody, 'p')) {
            const pPr = kid(p, 'pPr');
            const lvl = Number(attr(pPr, 'lvl') || 0);
            const chain = [pPr, ...levelProps(allLists, lvl)].filter(Boolean);
            const defs = chain.map((e) => kid(e, 'defRPr')).filter(Boolean);
            const para = document.createElement('p');
            const algn = first(chain, (e) => attr(e, 'algn'));
            para.style.textAlign = { ctr: 'center', r: 'right', just: 'justify', dist: 'justify' }[algn] || 'left';
            const marL = first(chain, (e) => attr(e, 'marL'));
            const indent = first(chain, (e) => attr(e, 'indent'));
            if (marL) para.style.paddingLeft = `${px(marL)}px`;
            if (indent) para.style.textIndent = `${px(indent)}px`;
            const lnPct = first(chain, (e) => attr(path(e, 'lnSpc', 'spcPct'), 'val'));
            para.style.lineHeight = String(1.2 * (lnPct ? Number(lnPct) / 100000 : 1));
            const before = first(chain, (e) => attr(path(e, 'spcBef', 'spcPts'), 'val'));
            const after = first(chain, (e) => attr(path(e, 'spcAft', 'spcPts'), 'val'));
            if (before) para.style.marginTop = `${Number(before) / 100 * 4 / 3 * scale}px`;
            if (after) para.style.marginBottom = `${Number(after) / 100 * 4 / 3 * scale}px`;

            const runStyle = (rPr) => {
                const all = [rPr, ...defs].filter(Boolean);
                const sz = first(all, (e) => attr(e, 'sz'));
                const css = { fontSize: `${(sz ? Number(sz) / 100 : 18) * 4 / 3 * scale}px` };
                const b = first(all, (e) => attr(e, 'b'));
                const i = first(all, (e) => attr(e, 'i'));
                const u = first(all, (e) => attr(e, 'u'));
                const strike = first(all, (e) => attr(e, 'strike'));
                if (b === '1' || b === 'true') css.fontWeight = '700';
                if (i === '1' || i === 'true') css.fontStyle = 'italic';
                const deco = [u && u !== 'none' ? 'underline' : '', strike && strike !== 'noStrike' ? 'line-through' : ''].filter(Boolean);
                if (deco.length) css.textDecoration = deco.join(' ');
                // The run's own colour, then the shape's style (white text on a filled shape), then inherited.
                const c = color(kid(rPr, 'solidFill'), theme) || fontColor || first(defs, (e) => color(kid(e, 'solidFill'), theme));
                if (c) css.color = c;
                let face = first(all, (e) => attr(kid(e, 'latin'), 'typeface'));
                if (face === '+mj-lt') face = theme.major; else if (face === '+mn-lt' || !face) face = face ? theme.minor : (isTitle ? theme.major : theme.minor);
                if (face) css.fontFamily = `"${face.replace(/"/g, '')}", system-ui, sans-serif`;
                const baseline = first(all, (e) => attr(e, 'baseline'));
                if (baseline && Number(baseline)) { css.verticalAlign = Number(baseline) > 0 ? 'super' : 'sub'; css.fontSize = `calc(${css.fontSize} * .7)`; }
                return css;
            };

            const runs = kids(p, 'r').length + kids(p, 'fld').length;
            // Bullets: buNone wins; a character or numbering from the nearest that sets one.
            const bu = runs ? first(chain, (e) => (kid(e, 'buNone') ? 'none' : kid(e, 'buChar') ? kid(e, 'buChar') : kid(e, 'buAutoNum') ? kid(e, 'buAutoNum') : null)) : null;
            counters[lvl] = bu && bu !== 'none' && bu.localName === 'buAutoNum' ? (counters[lvl] || Number(attr(bu, 'startAt') || 1) - 1) + 1 : 0;
            counters.length = lvl + 1;
            if (bu && bu !== 'none') {
                const span = document.createElement('span');
                span.className = 'bu';
                span.textContent = bu.localName === 'buChar' ? attr(bu, 'char') || '•' : autoNum(attr(bu, 'type'), counters[lvl]);
                Object.assign(span.style, runStyle(kid(p, 'r') && kid(kid(p, 'r'), 'rPr')));
                const buClr = first(chain, (e) => color(kid(e, 'buClr'), theme));
                if (buClr) span.style.color = buClr;
                para.append(span);
            }
            for (const r of p.children) {
                if (r.localName === 'r' || r.localName === 'fld') {
                    const span = document.createElement('span');
                    span.textContent = kid(r, 't')?.textContent || '';
                    Object.assign(span.style, runStyle(kid(r, 'rPr')));
                    para.append(span);
                } else if (r.localName === 'br') {
                    para.append(document.createElement('br'));
                }
            }
            if (!runs) {
                // An empty paragraph still takes a line of its end size.
                const span = document.createElement('span');
                span.textContent = '​';
                Object.assign(span.style, runStyle(kid(p, 'endParaRPr')));
                para.append(span);
            }
            box.append(para);
        }
        return box;
    }

    function autoNum(type, n) {
        const t = type || 'arabicPeriod';
        const letters = (k) => { let s = ''; while (k > 0) { k--; s = String.fromCharCode(97 + (k % 26)) + s; k = Math.floor(k / 26); } return s; };
        const roman = (k) => [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']]
            .reduce((s, [v2, r]) => { while (k >= v2) { s += r; k -= v2; } return s; }, '');
        let s = t.startsWith('alphaLc') ? letters(n) : t.startsWith('alphaUc') ? letters(n).toUpperCase()
            : t.startsWith('romanLc') ? roman(n) : t.startsWith('romanUc') ? roman(n).toUpperCase() : String(n);
        if (t.endsWith('ParenBoth')) s = `(${s})`; else if (t.endsWith('ParenR')) s += ')'; else s += '.';
        return `${s} `;
    }

    /* ---- shapes -------------------------------------------------------------- */

    /* A transform for children of a group: their coordinates to the slide's. */
    const IDENTITY = { x: (x) => x, y: (y) => y, sx: 1, sy: 1 };
    function groupXf(xfrm, outer) {
        const off = kid(xfrm, 'off'), ext = kid(xfrm, 'ext'), chOff = kid(xfrm, 'chOff'), chExt = kid(xfrm, 'chExt');
        const sx = Number(attr(ext, 'cx')) / (Number(attr(chExt, 'cx')) || 1) || 1;
        const sy = Number(attr(ext, 'cy')) / (Number(attr(chExt, 'cy')) || 1) || 1;
        return {
            x: (x) => outer.x(Number(attr(off, 'x')) + (x - Number(attr(chOff, 'x'))) * sx),
            y: (y) => outer.y(Number(attr(off, 'y')) + (y - Number(attr(chOff, 'y'))) * sy),
            sx: outer.sx * sx, sy: outer.sy * sy,
        };
    }

    function place(el, xfrm, xf) {
        const off = kid(xfrm, 'off'), ext = kid(xfrm, 'ext');
        if (!off || !ext) return false;
        el.style.left = `${px(xf.x(Number(attr(off, 'x'))))}px`;
        el.style.top = `${px(xf.y(Number(attr(off, 'y'))))}px`;
        el.style.width = `${px(Number(attr(ext, 'cx')) * xf.sx)}px`;
        el.style.height = `${px(Number(attr(ext, 'cy')) * xf.sy)}px`;
        const t = [];
        const rot = Number(attr(xfrm, 'rot') || 0);
        if (rot) t.push(`rotate(${rot / 60000}deg)`);
        if (attr(xfrm, 'flipH') === '1') t.push('scaleX(-1)');
        if (attr(xfrm, 'flipV') === '1') t.push('scaleY(-1)');
        if (t.length) el.style.transform = t.join(' ');
        return true;
    }

    function outline(spPr, theme, styleEl) {
        const ln = kid(spPr, 'ln');
        if (ln && kid(ln, 'noFill')) return null;
        const c = (ln && color(kid(ln, 'solidFill'), theme)) || (styleEl && Number(attr(kid(styleEl, 'lnRef'), 'idx')) > 0 ? color(kid(styleEl, 'lnRef'), theme) : null);
        if (!c) return null;
        return { color: c, width: Math.max(1, px(attr(ln, 'w') || 9525)) };
    }

    async function shapes(tree, ctx, xf, out) {
        for (const el of tree.children) {
            const name = el.localName;
            if (name === 'sp') out.push(await shape(el, ctx, xf));
            else if (name === 'pic') out.push(await picture(el, ctx, xf));
            else if (name === 'cxnSp') out.push(connector(el, ctx, xf));
            else if (name === 'grpSp') {
                const xfrm = path(el, 'grpSpPr', 'xfrm');
                await shapes(el, ctx, xfrm ? groupXf(xfrm, xf) : xf, out);
            } else if (name === 'graphicFrame') out.push(await frame(el, ctx, xf));
            else if (name === 'AlternateContent') {
                const pick = kid(el, 'Fallback') || kid(el, 'Choice');
                if (pick) await shapes(pick, ctx, xf, out);
            }
        }
        return out;
    }

    async function shape(sp, ctx, xf) {
        const ph = phType(sp);
        if (ph && ctx.layer !== 'slide') return null;   // a layout's or master's prompts aren't drawn
        const layoutSp = ph ? findPh(ctx.layoutTree, ph) : null;
        const masterSp = ph ? findPh(ctx.masterTree, ph) : null;
        const spPr = kid(sp, 'spPr');
        const styleEl = kid(sp, 'style');
        const el = document.createElement('div');
        el.className = 'sp';
        const xfrm = kid(spPr, 'xfrm') || path(layoutSp, 'spPr', 'xfrm') || path(masterSp, 'spPr', 'xfrm');
        if (!place(el, xfrm, xf)) return null;
        const bg = await fill(spPr, ctx.theme, ctx.rels, styleEl) || (ph ? await fill(kid(layoutSp, 'spPr'), ctx.theme, ctx.layoutRels) : null);
        if (bg && bg !== 'none') el.style.background = bg;
        const ln = outline(spPr, ctx.theme, styleEl);
        if (ln) el.style.outline = `${ln.width}px solid ${ln.color}`, el.style.outlineOffset = `-${ln.width}px`;
        const prst = kid(spPr, 'prstGeom');
        const geom = attr(prst, 'prst');
        if (geom === 'ellipse') el.style.borderRadius = '50%';
        else if (geom === 'roundRect') {
            const adj = attr(kids(kid(prst, 'avLst'), 'gd').find((g) => attr(g, 'name') === 'adj'), 'fmla');
            const k = adj ? Number(adj.split(' ').pop()) / 100000 : 0.16667;
            el.style.borderRadius = `${Math.min(parseFloat(el.style.width), parseFloat(el.style.height)) * k}px`;
        }
        const txBody = kid(sp, 'txBody');
        if (txBody) {
            const isTitle = !!ph && /^(title|ctrTitle)$/.test(ph.type);
            const master = ctx.txStyles;
            const fromStyle = ph ? (isTitle ? kid(master, 'titleStyle') : /^(body|subTitle|obj)$/.test(ph.type) || !ph.type ? kid(master, 'bodyStyle') : kid(master, 'otherStyle'))
                : kid(master, 'otherStyle');
            const lists = [path(layoutSp, 'txBody', 'lstStyle'), path(masterSp, 'txBody', 'lstStyle'), fromStyle];
            const anchor = attr(path(layoutSp, 'txBody', 'bodyPr'), 'anchor') || attr(path(masterSp, 'txBody', 'bodyPr'), 'anchor');
            const fontColor = styleEl ? color(kid(styleEl, 'fontRef'), ctx.theme) : null;
            el.append(textBody(txBody, { theme: ctx.theme, lists, fontColor, isTitle, anchor }));
        }
        return el;
    }

    async function picture(pic, ctx, xf) {
        const el = document.createElement('div');
        el.className = 'sp';
        const ph = phType(pic);
        const xfrm = path(pic, 'spPr', 'xfrm') || (ph && path(findPh(ctx.layoutTree, ph), 'spPr', 'xfrm'));
        if (!place(el, xfrm, xf)) return null;
        const blip = path(pic, 'blipFill', 'blip');
        const url = await media(ctx.rels.get(rid(blip, 'embed'))?.target);
        if (url) {
            const img = document.createElement('img');
            img.src = url;
            img.alt = attr(path(pic, 'nvPicPr', 'cNvPr'), 'descr') || '';
            el.append(img);
        } else el.classList.add('missing');
        return el;
    }

    function connector(cxn, ctx, xf) {
        const el = document.createElement('div');
        el.className = 'sp';
        const spPr = kid(cxn, 'spPr');
        const xfrm = kid(spPr, 'xfrm');
        if (!place(el, xfrm, xf)) return null;
        el.style.transform = '';   // the line's own direction comes from the flips, drawn below
        const ln = outline(spPr, ctx.theme, kid(cxn, 'style')) || { color: '#000', width: 1 };
        const flipH = attr(xfrm, 'flipH') === '1', flipV = attr(xfrm, 'flipV') === '1';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.setAttribute('viewBox', '0 0 100 100');
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', flipH ? '100' : '0'); line.setAttribute('y1', flipV ? '100' : '0');
        line.setAttribute('x2', flipH ? '0' : '100'); line.setAttribute('y2', flipV ? '0' : '100');
        line.setAttribute('stroke', ln.color);
        line.setAttribute('stroke-width', String(ln.width));
        line.setAttribute('vector-effect', 'non-scaling-stroke');
        svg.append(line);
        el.append(svg);
        el.style.overflow = 'visible';
        return el;
    }

    async function frame(gf, ctx, xf) {
        const el = document.createElement('div');
        el.className = 'sp';
        if (!place(el, kid(gf, 'xfrm'), xf)) return null;
        const data = path(gf, 'graphic', 'graphicData');
        const tbl = kid(data, 'tbl');
        if (!tbl) {
            el.classList.add('missing');
            const uri = attr(data, 'uri') || '';
            el.dataset.what = /chart/.test(uri) ? 'Chart' : /diagram/.test(uri) ? 'SmartArt' : 'Object';
            return el;
        }
        const table = document.createElement('table');
        const cols = kids(kid(tbl, 'tblGrid'), 'gridCol');
        const colgroup = document.createElement('colgroup');
        for (const c of cols) {
            const col = document.createElement('col');
            col.style.width = `${px(attr(c, 'w'))}px`;
            colgroup.append(col);
        }
        table.append(colgroup);
        for (const tr of kids(tbl, 'tr')) {
            const row = table.insertRow();
            row.style.height = `${px(attr(tr, 'h'))}px`;
            for (const tc of kids(tr, 'tc')) {
                if (attr(tc, 'hMerge') === '1' || attr(tc, 'vMerge') === '1') continue;
                const td = row.insertCell();
                if (attr(tc, 'gridSpan')) td.colSpan = Number(attr(tc, 'gridSpan'));
                if (attr(tc, 'rowSpan')) td.rowSpan = Number(attr(tc, 'rowSpan'));
                const bg = await fill(kid(tc, 'tcPr'), ctx.theme, ctx.rels);
                if (bg && bg !== 'none') td.style.background = bg;
                const txBody = kid(tc, 'txBody');
                if (txBody) td.append(textBody(txBody, { theme: ctx.theme, lists: [kid(ctx.txStyles, 'otherStyle')] }));
            }
        }
        el.append(table);
        return el;
    }

    async function background(docs, ctx) {
        for (const [doc, relMap] of docs) {
            const bg = path(doc?.documentElement, 'cSld', 'bg');
            if (!bg) continue;
            const bgPr = kid(bg, 'bgPr');
            if (bgPr) { const f = await fill(bgPr, ctx.theme, relMap); if (f && f !== 'none') return f; }
            const ref = kid(bg, 'bgRef');
            if (ref) { const c = color(ref, ctx.theme); if (c) return c; }
        }
        return 'white';
    }

    /* ---- the deck ---------------------------------------------------------- */

    const presPath = relOfType(await rels(''), 'officeDocument') || 'ppt/presentation.xml';
    const pres = await xml(presPath);
    if (!pres) throw new Error('this is not a PowerPoint file (no presentation part)');
    const presRels = await rels(presPath);
    const size = kid(pres.documentElement, 'sldSz');
    const W = px(attr(size, 'cx') || 12192000), H = px(attr(size, 'cy') || 6858000);
    const slidePaths = kids(kid(pres.documentElement, 'sldIdLst'), 'sldId').map((s) => presRels.get(rid(s, 'id'))?.target).filter(Boolean);

    const style = document.createElement('style');
    style.textContent = `
 #doc { display: flex; flex-direction: column; align-items: center; gap: 16px; background: #8882; padding: 16px 0; min-height: 100vh; }
 .frame { position: relative; box-shadow: 0 1px 4px #0004; overflow: hidden; }
 .slide { position: absolute; left: 0; top: 0; width: ${W}px; height: ${H}px; transform-origin: 0 0; overflow: hidden;
   color: black; color-scheme: only light; font-family: system-ui, sans-serif; }
 .sp { position: absolute; box-sizing: border-box; }
 .sp img { width: 100%; height: 100%; display: block; object-fit: fill; }
 .sp svg { width: 100%; height: 100%; overflow: visible; display: block; }
 .sp.missing { background: repeating-linear-gradient(45deg, #8881 0 8px, #8882 8px 16px); outline: 1px dashed #8888; }
 .sp.missing[data-what]::after { content: attr(data-what); position: absolute; inset: 0; display: grid; place-items: center; color: #666; font-size: 20px; }
 .tx { position: absolute; inset: 0; display: flex; flex-direction: column; box-sizing: border-box; overflow-wrap: break-word; }
 .tx p { margin: 0; white-space: pre-wrap; }
 .tx .bu { display: inline-block; min-width: 1em; text-indent: 0; }
 .sp table { border-collapse: collapse; width: 100%; height: 100%; table-layout: fixed; }
 .sp td { border: 1px solid #fff8; vertical-align: top; position: relative; padding: 0; }
 .sp td .tx { position: static; }
 .num { position: absolute; right: 6px; bottom: 4px; font: 11px system-ui; color: #888; background: #fffc; padding: 0 4px; border-radius: 3px; }
`;
    document.head.append(style);
    v.label(`${slidePaths.length} slide${slidePaths.length === 1 ? '' : 's'}`);

    const frames = [];
    const fit = () => {
        const w = Math.min(document.documentElement.clientWidth - 32, 1280);
        for (const { frame: f, slide } of frames) {
            const k = w / W;
            f.style.width = `${W * k}px`;
            f.style.height = `${H * k}px`;
            slide.style.transform = `scale(${k})`;
        }
    };
    window.addEventListener('resize', fit);

    v.status('');
    let n = 0;
    for (const sPath of slidePaths) {
        n++;
        const f = document.createElement('div');
        f.className = 'frame';
        f.setAttribute('aria-label', `Slide ${n}`);
        const slide = document.createElement('div');
        slide.className = 'slide';
        f.append(slide);
        const num = document.createElement('span');
        num.className = 'num';
        num.textContent = String(n);
        f.append(num);
        v.doc.append(f);
        frames.push({ frame: f, slide });
        fit();
        try {
            const sDoc = await xml(sPath);
            const sRels = await rels(sPath);
            const layoutPath = relOfType(sRels, 'slideLayout');
            const layoutDoc = await xml(layoutPath);
            const layoutRels = layoutPath ? await rels(layoutPath) : new Map();
            const masterPath = relOfType(layoutRels, 'slideMaster');
            const masterDoc = await xml(masterPath);
            const masterRels = masterPath ? await rels(masterPath) : new Map();
            const theme = masterDoc ? await themeOf(masterPath, masterDoc) : { scheme: () => null };
            if (sDoc?.documentElement && attr(sDoc.documentElement, 'show') === '0') f.style.opacity = '.5';
            const ctx = {
                theme, txStyles: kid(masterDoc?.documentElement, 'txStyles'),
                layoutTree: path(layoutDoc?.documentElement, 'cSld', 'spTree'),
                masterTree: path(masterDoc?.documentElement, 'cSld', 'spTree'),
                layoutRels,
            };
            slide.style.background = await background([[sDoc, sRels], [layoutDoc, layoutRels], [masterDoc, masterRels]], ctx);
            const drawn = [];
            const showMaster = (doc) => attr(doc?.documentElement, 'showMasterSp') !== '0';
            if (showMaster(sDoc) && showMaster(layoutDoc) && ctx.masterTree) await shapes(ctx.masterTree, { ...ctx, layer: 'master', rels: masterRels }, IDENTITY, drawn);
            if (showMaster(sDoc) && ctx.layoutTree) await shapes(ctx.layoutTree, { ...ctx, layer: 'layout', rels: layoutRels }, IDENTITY, drawn);
            const tree = path(sDoc?.documentElement, 'cSld', 'spTree');
            if (tree) await shapes(tree, { ...ctx, layer: 'slide', rels: sRels }, IDENTITY, drawn);
            slide.append(...drawn.filter(Boolean));
        } catch (e) {
            console.warn(`slide ${n}:`, e);
            const p = document.createElement('p');
            p.className = 'num';
            p.textContent = `Slide ${n} could not be drawn: ${e.message}`;
            slide.append(p);
        }
    }
    if (!slidePaths.length) v.status('This presentation has no slides.');
})().catch((e) => window.viewer.fail(e));
