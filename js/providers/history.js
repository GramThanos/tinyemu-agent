// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * history.js — editing a provider's history by turns, for context engineering
 * (js/context.js): keeping the last turns through a summary, dropping old turns
 * (trimming), and clearing old tool results (observation masking).
 *
 * Every provider keeps its history in its own wire format, so each gives an
 * adapter that says what its messages are; the edits here are the same for all:
 *   start               index of the first history message (after a system message)
 *   isTurnStart(m)      a message the user wrote that starts a turn (not tool results)
 *   calls(m)            the tool calls an assistant message makes: [{ id, name }]
 *   results(m)          the tool results a message carries: [{ id?, text, set(text) }]
 *   withNote(m, note)   a copy of a turn's first message with `note` before its text
 *
 * A turn is a user message and everything up to the next one: the model's
 * replies, its calls and their results. Dropping whole turns never separates a
 * call from its result, and never edits a reply (Claude checks thinking blocks).
 */

'use strict';

/* Where each turn starts: indices into `messages`. Messages before the first
 * turn's start (none, normally) count as the first turn. */
export function turnStarts(messages, a) {
    const starts = [];
    for (let i = a.start; i < messages.length; i++) if (a.isTurnStart(messages[i])) starts.push(i);
    if (messages.length > a.start && starts[0] !== a.start) starts.unshift(a.start);
    return starts;
}

/** The turn of every message: an array as long as `messages` (-1 before the history). */
export function turnOfEach(messages, a) {
    const starts = turnStarts(messages, a);
    const out = new Array(messages.length).fill(-1);
    let t = -1;
    for (let i = a.start; i < messages.length; i++) {
        if (starts[t + 1] === i) t++;
        out[i] = t;
    }
    return out;
}

/**
 * The history with only its last `keep` turns, the first of them carrying `note`
 * before its own text (a summary of what came before). keep 0: `note` alone.
 * @returns {object[]} the new messages (those before `start` kept as they are)
 */
export function keepLastTurns(messages, a, keep, note, noteMessage) {
    const head = messages.slice(0, a.start);
    const starts = turnStarts(messages, a);
    if (!keep || keep <= 0 || !starts.length) return [...head, noteMessage(note)];
    const from = starts[Math.max(0, starts.length - keep)];
    const tail = messages.slice(from);
    return [...head, a.withNote(tail[0], note), ...tail.slice(1)];
}

/**
 * Remove turns [from, to) (0-based), and put `note` before the text of the
 * first turn after them. @returns {{ messages: object[], dropped: number }}
 */
export function dropTurns(messages, a, from, to, note) {
    const starts = turnStarts(messages, a);
    from = Math.max(0, from);
    to = Math.min(starts.length, to);
    if (to <= from || to >= starts.length) return { messages, dropped: 0 };   // the last turn always stays
    const cutStart = starts[from];
    const cutEnd = starts[to];
    const next = note ? a.withNote(messages[cutEnd], note) : messages[cutEnd];
    return {
        messages: [...messages.slice(0, cutStart), next, ...messages.slice(cutEnd + 1)],
        dropped: to - from,
    };
}

export const CLEARED_MARK = '[Tool result cleared';

/** What a cleared result says instead. */
export const clearedText = (name, chars) => `${CLEARED_MARK} to save context: ${chars.toLocaleString('en')} characters of `
    + `${name || 'tool'} output. Its effects (files, changes) are still there; run the call again if you need its output.]`;

/**
 * Replace the text of old tool results with a short note, in place: every result
 * but the last `keep`, of at least `minChars` characters, whose tool isn't in
 * `exclude` (a Set of names). Results cleared before are left as they are.
 * @returns {{ cleared: number, chars: number }} how many, and the characters saved
 */
export function clearToolResults(messages, a, { keep = 0, minChars = 0, exclude = new Set(), placeholder = clearedText } = {}) {
    const names = new Map();
    let lastCalls = [];
    const all = [];
    for (let i = a.start; i < messages.length; i++) {
        const m = messages[i];
        const calls = a.calls(m);
        if (calls.length) {
            lastCalls = calls;
            for (const c of calls) if (c.id) names.set(c.id, c.name);
        }
        a.results(m).forEach((r, k) => {
            // Without ids (a model that writes its calls as text), results answer the calls in order.
            const name = (r.id && names.get(r.id)) || (!r.id ? lastCalls[k]?.name : null) || null;
            all.push({ ...r, name });
        });
    }
    const old = keep > 0 ? all.slice(0, -keep) : all;
    let cleared = 0;
    let chars = 0;
    for (const r of old) {
        const text = String(r.text ?? '');
        if (text.startsWith(CLEARED_MARK) || text.length < minChars || (r.name && exclude.has(r.name))) continue;
        const note = placeholder(r.name, text.length);
        if (note.length >= text.length) continue;
        r.set(note);
        cleared++;
        chars += text.length - note.length;
    }
    return { cleared, chars };
}
