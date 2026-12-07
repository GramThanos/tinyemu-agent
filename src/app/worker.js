// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * worker.js — the page's service worker (public/sw.js): starting it when
 * something needs it (an imported machine, a preview), its state, stopping it,
 * and turning it off (Settings → Service worker). What it serves comes from
 * this page and its storage only; it caches nothing.
 */

'use strict';

import { readJSON, writeJSON } from './state.js';

const OFF_KEY = 'tinyemu-agent-worker';   // 'off': never registered

export function workerOff() {
    return readJSON(OFF_KEY) === 'off';
}

export const workerSupported = () => !!globalThis.navigator?.serviceWorker;

/* Started once, and controlling this page: imported machines and previews exist
 * only through it. */
let served = null;
export function serveMachines() {
    if (workerOff()) return Promise.reject(new Error('the service worker is turned off (Settings → Service worker), and imported machines and previews need it'));
    served ||= (async () => {
        const sw = navigator.serviceWorker;
        if (!sw) throw new Error('this browser gives the page no service worker (a private window?), which imported machines and previews need');
        await sw.register(new URL('sw.js', location.href).href, { scope: './' });
        const ready = await sw.ready;
        if (sw.controller) return;
        // A hard reload bypasses the worker: ask it to take this page.
        const taken = new Promise((resolve) => sw.addEventListener('controllerchange', resolve, { once: true }));
        ready.active?.postMessage('claim');
        let timer;
        await Promise.race([taken, new Promise((resolve, reject) => {
            timer = setTimeout(() => (sw.controller ? resolve() : reject(new Error('the service worker did not start'))), 10000);
        })]).finally(() => clearTimeout(timer));
    })();
    served.catch(() => { served = null; });
    return served;
}

/** { supported, off, state ('none' | 'installing' | 'waiting' | 'active'), controlling, scope } */
export async function workerStatus() {
    const sw = globalThis.navigator?.serviceWorker;
    if (!sw) return { supported: false, off: workerOff(), state: 'none', controlling: false, scope: null };
    const reg = await sw.getRegistration(new URL('./', location.href).href).catch(() => null);
    const state = !reg ? 'none' : reg.active ? 'active' : reg.waiting ? 'waiting' : reg.installing ? 'installing' : 'none';
    return { supported: true, off: workerOff(), state, controlling: !!sw.controller, scope: reg?.scope || null };
}

/** Unregister it. This page stays controlled until it reloads; nothing new is served. */
export async function stopWorker() {
    served = null;
    const sw = globalThis.navigator?.serviceWorker;
    const reg = await sw?.getRegistration(new URL('./', location.href).href).catch(() => null);
    if (reg) await reg.unregister();
}

/** Turn it off (stopped, and never started again) or back on. */
export async function setWorkerOff(off) {
    if (off) writeJSON(OFF_KEY, 'off');
    else { try { localStorage.removeItem(OFF_KEY); } catch { /* no storage */ } }
    if (off) await stopWorker();
}

/** How much this site keeps, of what the browser allows, and whether it may evict it. */
export async function storageFigures() {
    const st = globalThis.navigator?.storage;
    const est = await st?.estimate?.().catch(() => null);
    const persisted = await st?.persisted?.().catch(() => null);
    return { usage: est?.usage ?? null, quota: est?.quota ?? null, persisted: persisted ?? null };
}

/** Ask the browser not to evict this site's data when space runs low (it may refuse). */
export async function persistStorage() {
    return (await globalThis.navigator?.storage?.persist?.().catch(() => false)) || false;
}
