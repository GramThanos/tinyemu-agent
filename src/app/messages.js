// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * messages.js — what a message's own buttons do (components/ChatLog), and the
 * notice when a reply comes while the page isn't looked at.
 *
 * - copy: its text (a reply as the Markdown it was written in);
 * - roll back: to a message you sent, which goes back in the box to edit and send
 *   again; it and everything after it go, from the chat and the model's history;
 * - retry: the last reply asked for again, from the message that started its turn;
 * - fork: a new chat with the conversation up to a message (the end of a reply's
 *   turn; for a message you sent, up to it, the message in the new box).
 *
 * The model's history is cut where the message recorded it (js/rewind.js), or, if
 * a compaction rewrote it since, told again from the chat's events. Files the
 * agent changed stay as they are: only the conversation goes back.
 */

'use strict';

import { newChat } from '../../js/chats.js';
import { eventsTranscript, lastTurnStart, markBefore, nextTurnStart, startsTurn } from '../../js/rewind.js';
import { SCRATCHPADS } from '../../js/GuestBridge.js';
import { emit } from './store.js';
import { descendsFrom, S } from './state.js';
import { settings } from './settings.js';
import { envOf, removeScratchpad } from './world.js';
import { addMessage, addWelcome, chatStore, dropSession, inSession, redrawSession, saveChatSoon, sessionOf, unsaved } from './sessions.js';
import { ensureAgent, startTurn } from './agents.js';
import { ensureChatShape } from './stats.js';
import { choose } from './dialogs.js';
import { announceChat, ownsChat } from './tabs.js';
import { copyScratchpad } from './attachments.js';

/** Whether a chat can go back now: one you started, idle, in a project this tab owns. */
export const canRewind = (s) => !!s && s.chat.kind !== 'sub' && !s.running && !s.building && ownsChat(s.chat);

/** The message's text on the clipboard. @returns {Promise<boolean>} */
export async function copyMessage(it) {
    try {
        await navigator.clipboard.writeText(it.text || '');
        return true;
    } catch {
        // No clipboard permission (an insecure origin, an embedded browser): the old way.
        const ta = document.createElement('textarea');
        ta.value = it.text || '';
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.append(ta);
        ta.select();
        let ok = false;
        try { ok = document.execCommand('copy'); } catch { /* not copied */ }
        ta.remove();
        return ok;
    }
}

/* The chats of sub-agents and debaters whose calls were in `events`, and theirs:
 * they belong to the part of the conversation that goes. */
async function dropSubChats(c, events) {
    const calls = new Set(events.filter((e) => e.k === 'tool' && e.call?.id).map((e) => e.call.id));
    if (!calls.size) return;
    for (const id of calls) if (c.debates?.[id]) delete c.debates[id];
    const direct = S.chats.filter((x) => x.kind === 'sub' && x.parent === c.id && calls.has(x.callId));
    const gone = [...direct, ...S.chats.filter((x) => direct.some((d) => descendsFrom(x, d)))];
    if (!gone.length) return;
    S.chats = S.chats.filter((x) => !gone.includes(x));
    for (const x of gone) {
        S.sessions.get(x.id)?.running?.abort();
        unsaved.delete(x);
        dropSession(x);
        await chatStore.delete(x.id).then(() => announceChat(x, true)).catch(() => {});
        await removeScratchpad(x);
    }
}

/* Cut chat `s` back to before event `i`: its events, the model's history, its log. */
async function cutAt(s, i) {
    const c = s.chat;
    await ensureAgent(s);
    const kept = c.events.slice(0, i);
    const removed = c.events.slice(i);
    const mark = markBefore(c.events, i, c.histEpoch);
    if (s.agent) {
        const how = s.agent.rewind(mark, mark === null ? eventsTranscript(kept) : '');
        if (how === 'rebuilt') c.histEpoch = (c.histEpoch || 0) + 1;
        try { c.history = s.agent.provider.exportHistory?.() ?? null; } catch { /* saved at the next send */ }
    } else if (c.history?.messages && mark !== null) {
        c.history = { ...c.history, messages: c.history.messages.slice(0, mark) };
    } else {
        // No model to cut: the next one is told the conversation again (buildAgent).
        c.history = null;
        if (kept.length) c.restoreText = eventsTranscript(kept);
        c.histEpoch = (c.histEpoch || 0) + 1;
    }
    c.events = kept;
    c.turn = null;
    await dropSubChats(c, removed);
    redrawSession(s);
    if (!kept.length) addWelcome(s);
    saveChatSoon(c, 0);
    emit('ui');
}

/** Roll back to a message you sent: it and what followed go; it goes back in the box. */
export async function rollBack(s, it) {
    const c = s.chat;
    const i = c.events.indexOf(it.ev);
    if (!canRewind(s) || i < 0 || !startsTurn(it.ev)) return;
    const after = c.events.length - i - 1;
    const choice = await choose('Roll back to this message?',
        `This message${after ? ` and the ${after} thing${after === 1 ? '' : 's'} after it (replies, tool calls, notes)` : ''} `
        + 'will be deleted from the chat and from the model\'s memory of it, and the message goes back in the box for you to change and send again. '
        + 'Files the agent changed stay as they are.', [
            { value: 'go', label: 'Roll back', hint: 'This can\'t be undone.' },
            { value: 'keep', label: 'Keep the chat as it is' },
        ]);
    if (choice !== 'go' || !canRewind(s)) return;
    const ev = it.ev;
    await cutAt(s, c.events.indexOf(ev));
    s.draft = /^\(attached /.test(ev.text) && ev.files?.length ? '' : ev.text;
    if (ev.files?.length) s.attachments = [...(s.attachments || []), ...ev.files];
    s.scrollToEnd = true;
    emit('composer', 'focus-prompt');
}

/** Whether `it` is the chat's last reply, which retry asks for again. */
export function isLastReply(s, it) {
    const ev = it.ev;
    if (!ev || ev.k !== 'assistant') return false;
    const evs = s.chat.events;
    const i = evs.indexOf(ev);
    return i >= 0 && lastTurnStart(evs) >= 0 && lastTurnStart(evs) < i && !evs.slice(i + 1).some((e) => e.k === 'assistant' || e.k === 'user');
}

/** Ask for the last reply again: its turn goes, and its message is sent again. */
export async function retryLast(s) {
    const c = s.chat;
    if (!canRewind(s)) return;
    const i = lastTurnStart(c.events);
    if (i < 0) return;
    const ev = c.events[i];
    await cutAt(s, i);
    if (!s.agent) { inSession(s, () => addMessage('problem', 'Pick a model to ask again (the model button below the box).')); return; }
    s.scrollToEnd = true;
    await startTurn(s, ev.text, null, ev.files);
}

/** A new chat with this one's conversation up to `it` (see the top), opened. */
export async function forkAt(s, it) {
    const c = s.chat;
    const ev = it.ev;
    const i = c.events.indexOf(ev);
    if (!canRewind(s) || i < 0) return;
    const own = startsTurn(ev);
    const cut = own ? i : nextTurnStart(c.events, i);
    let history = null;
    try { history = s.agent?.provider.exportHistory?.() ?? c.history; } catch { history = c.history; }
    const end = history?.messages?.length ?? null;
    const mark = markBefore(c.events, cut, c.histEpoch, end);
    const n = ensureChatShape(newChat());
    Object.assign(n, {
        project: c.project, env: c.env, pick: c.pick, mode: c.mode, model: c.model,
        title: `${c.title} (fork)`, titled: true,
        histEpoch: c.histEpoch || 0,
        todos: structuredClone(c.todos || []),
        scratchpad: c.scratchpad, notesInFile: c.notesInFile,
    });
    // Attachments' paths name the chat's folder, which the fork gets a copy of.
    const moveFiles = (files) => files?.map((f) => ({ ...f, path: f.path?.replace(`${SCRATCHPADS}/${c.id}/`, `${SCRATCHPADS}/${n.id}/`) }));
    n.events = structuredClone(c.events.slice(0, cut)).map((e) => (e.files ? { ...e, files: moveFiles(e.files) } : e));
    if (history?.messages && mark !== null) n.history = { ...history, messages: structuredClone(history.messages.slice(0, mark)) };
    else if (n.events.length) n.restoreText = eventsTranscript(n.events);
    S.chats.push(n);
    await copyScratchpad(c, n).catch(() => {});
    await chatStore.put(n).then(() => announceChat(n)).catch(() => {});
    envOf(n).join(n.id);
    const { switchChat } = await import('./chatOps.js');   // chatOps imports this module's importers
    await switchChat(n.id);
    const ns = sessionOf(n);
    if (own) {
        ns.draft = /^\(attached /.test(ev.text) && ev.files?.length ? '' : ev.text;
        if (ev.files?.length) ns.attachments = moveFiles(ev.files);
    }
    inSession(ns, () => addMessage('note', `Forked from “${c.title}”${own ? ', before your message, which is in the box' : ''}. `
        + 'Both chats share the workspace; this one has a copy of the other\'s scratchpad folder.'));
    emit('composer', 'focus-prompt', 'ui');
}

/* ---- notices ------------------------------------------------------------------ */

/** Ask the browser for notices (Settings turns them on). @returns {Promise<string>} the permission */
export async function askNotifications() {
    if (typeof Notification === 'undefined') return 'unsupported';
    if (Notification.permission !== 'default') return Notification.permission;
    try { return await Notification.requestPermission(); } catch { return 'denied'; }
}

/** A notice that chat `c` needs you (a reply, a question), when the page isn't in view. */
export function notifyChat(c, body) {
    if (!settings.notify || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (document.visibilityState === 'visible' && document.hasFocus()) return;
    try {
        const n = new Notification(c.title || 'TinyEMU Agent', { body: String(body || '').slice(0, 200), tag: `chat-${c.id}` });
        n.onclick = () => {
            window.focus();
            import('./chatOps.js').then(({ switchChat }) => switchChat(c.id));
            n.close();
        };
    } catch { /* the browser refused (a page needs a service worker for notices on some) */ }
}
