// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * tabs.js — the page open in several tabs at once. Each project is owned by one
 * tab: the one that runs its agents and VMs and writes its files and chats. A
 * project's volumes are loaded whole into a tab and saved back whole, and its
 * chats likewise, so two tabs writing one project would undo each other's work,
 * and a second tab would take a turn still running in the first for one a reload
 * cut off.
 *
 * Ownership is a Web Lock per project (navigator.locks), held for as long as the
 * tab owns it: the browser frees it when the tab closes or crashes, so a tab
 * waiting for it takes the project over then (and offers to resume a turn the
 * other tab was running). The tabs talk over a BroadcastChannel: an owner says
 * when it saved a chat, so other tabs show it; a tab that wants a project asks
 * its owner to let go, which it does once it is idle. Without Web Locks every
 * tab owns everything, as before.
 *
 * The page's side of it (what to save before letting go, what to reload after
 * taking over) comes in through configureTabs, from boot.js.
 */

'use strict';

import { emit } from './store.js';
import { mainChatOf, S } from './state.js';

const locks = globalThis.navigator?.locks || null;
const lockName = (pid) => `tinyemu-agent:project:${pid}`;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('tinyemu-agent') : null;

const held = new Map();      // pid -> release(): the projects this tab owns
const waiting = new Map();   // pid -> AbortController: lock requests queued
let hooks = {
    busy: () => false,              // (pid) a turn or a VM of the project is working here
    letGo: async () => {},          // (pid) save and stop what the project has here, before another tab takes it
    gained: async () => {},         // (pid) reload what another tab may have changed, then carry on
    lost: async () => {},           // (pid) another tab took it by force: stop, save nothing
    chatSaved: async () => {},      // (id, pid) a chat another tab owns was saved: show it
    chatGone: () => {},             // (id) a chat another tab owns was deleted
};

export function configureTabs(h) { hooks = { ...hooks, ...h }; }

/** Whether this tab may write project `pid` (always, without Web Locks). */
export const owns = (pid) => !locks || held.has(pid);
export const projectIdOf = (c) => (mainChatOf(c) || c)?.project;
export const ownsChat = (c) => !c || owns(projectIdOf(c));

const setElsewhere = (pid, on) => {
    S.elsewhere ||= {};
    if (on) S.elsewhere[pid] = S.elsewhere[pid] || 'open'; else delete S.elsewhere[pid];
    emit('ui', 'composer');
};

function hold(pid, release) {
    held.set(pid, release);
    setElsewhere(pid, false);
}

/**
 * Own project `pid` if no other tab does. Returns whether this tab owns it. A
 * project another tab owns is waited for in the background (`waitFor`).
 */
export function claim(pid) {
    if (owns(pid)) return Promise.resolve(true);
    return new Promise((resolve) => {
        locks.request(lockName(pid), { ifAvailable: true }, (lock) => {
            if (!lock) { resolve(false); return null; }
            return new Promise((release) => { hold(pid, release); resolve(true); });
        }).catch(() => lostIt(pid)).finally(() => resolve(false));
    }).then((ok) => {
        if (!ok) { setElsewhere(pid, true); waitFor(pid); }
        return ok;
    });
}

/* Queue for the lock: granted when the owning tab lets go or closes. */
function waitFor(pid) {
    if (!locks || held.has(pid) || waiting.has(pid)) return;
    const ac = new AbortController();
    waiting.set(pid, ac);
    locks.request(lockName(pid), { signal: ac.signal }, () => new Promise((release) => {
        waiting.delete(pid);
        hold(pid, release);
        Promise.resolve(hooks.gained(pid)).catch((e) => console.warn('tabs: taking over', e)).finally(() => emit('ui', 'composer'));
    })).catch(() => {
        if (waiting.get(pid) === ac) waiting.delete(pid);
        lostIt(pid);
    });
}

/* The lock was taken from this tab (steal): its work there must stop. */
function lostIt(pid) {
    if (!held.has(pid)) return;
    held.delete(pid);
    setElsewhere(pid, 'open');
    Promise.resolve(hooks.lost(pid)).catch(() => {}).finally(() => waitFor(pid));
}

/** Let go of a project (save and stop first), so the tab asking for it gets it. */
export async function letGo(pid) {
    const release = held.get(pid);
    if (!release) return;
    await hooks.letGo(pid);
    held.delete(pid);
    setElsewhere(pid, true);
    release();
    waitFor(pid);
}

/**
 * Ask the tab that owns `pid` for it. It lets go once nothing of the project
 * works there; until then it answers 'busy' (S.elsewhere[pid]). With `force`,
 * take it at once: that tab stops what it was doing, unsaved.
 */
export async function takeOver(pid, { force = false } = {}) {
    if (owns(pid)) return;
    if (force) {
        stopWaiting(pid);
        await new Promise((resolve) => {
            locks.request(lockName(pid), { steal: true }, () => new Promise((release) => {
                hold(pid, release);
                resolve();
                Promise.resolve(hooks.gained(pid)).catch((e) => console.warn('tabs: taking over', e)).finally(() => emit('ui', 'composer'));
            })).catch(() => { resolve(); lostIt(pid); });
        });
        return;
    }
    waitFor(pid);
    setElsewhere(pid, 'asked');
    channel?.postMessage({ type: 'release', pid });
}

function stopWaiting(pid) {
    waiting.get(pid)?.abort();
    waiting.delete(pid);
}

/** Tell the other tabs a chat was saved, or deleted. */
export function announceChat(c, gone = false) {
    if (!channel || !c) return;
    channel.postMessage({ type: gone ? 'chat-gone' : 'chat', id: c.id, pid: projectIdOf(c) });
}

/** Tell the tabs waiting for `pid` that its work here ended (they may ask again). */
export function announceIdle(pid) { channel?.postMessage({ type: 'idle', pid }); }

if (channel) {
    channel.onmessage = async (e) => {
        const m = e.data || {};
        if (m.type === 'release' && held.has(m.pid)) {
            if (hooks.busy(m.pid)) channel.postMessage({ type: 'busy', pid: m.pid });
            else await letGo(m.pid).catch((err) => console.warn('tabs: letting go', err));
        } else if (m.type === 'busy' && !held.has(m.pid)) {
            setElsewhere(m.pid, true);
            S.elsewhere[m.pid] = 'busy';
            emit('ui', 'composer');
        } else if (m.type === 'idle' && !held.has(m.pid) && S.elsewhere?.[m.pid] === 'busy') {
            // It finished: ask again.
            takeOver(m.pid);
        } else if (m.type === 'chat' && !held.has(m.pid)) {
            hooks.chatSaved(m.id, m.pid);
        } else if (m.type === 'chat-gone' && !held.has(m.pid)) {
            hooks.chatGone(m.id);
        }
    };
}

/** What a tab that doesn't own the open chat's project says about it, or ''. */
export function elsewhereText(pid) {
    const why = S.elsewhere?.[pid];
    if (!why) return '';
    if (why === 'busy') return 'This project is working in another tab of this page. It moves here once that tab is done; until then, its chats are shown here as that tab saves them.';
    if (why === 'asked') return 'Asking the other tab to let go of this project…';
    return 'This project is open in another tab of this page, which runs its agents and machines and writes its files. Here its chats are shown as that tab saves them.';
}

