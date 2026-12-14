// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * rewind.js — going back in a chat: rolling back to a message you sent, retrying
 * the last reply, forking a chat at a message. What is cut here is the chat's
 * events (js/chats.js); the model's own history is cut by the Agent (rewind),
 * at the mark the message recorded when it was sent.
 *
 * A message that started a turn records `hist: { mark, epoch }`: the provider's
 * historyMark() just before it went in, and the chat's history epoch, which a
 * compaction or a trim moves on (they rewrite the history, so earlier marks no
 * longer point where they did), as does a model that couldn't take the chat's
 * history. A mark of an older epoch isn't used: the history is then told again
 * from the chat's events (eventsTranscript), as a compaction would have.
 *
 * Only messages that started a turn are places to go back to: a message sent
 * while the agent worked, or an answer to ask_user, went in among a turn's tool
 * results, and cutting there would leave a call without its result.
 */

'use strict';

import { attachmentsNote } from './attachments.js';

/** Whether an event is a message you sent that started a turn. */
export const startsTurn = (ev) => ev?.k === 'user' && !ev.took && !ev.answer;

/** The index of the first event that starts a turn after `i`, or events.length. */
export function nextTurnStart(events, i) {
    for (let j = i + 1; j < events.length; j++) if (startsTurn(events[j])) return j;
    return events.length;
}

/** The index of the last event that starts a turn, or -1. */
export function lastTurnStart(events) {
    for (let j = events.length - 1; j >= 0; j--) if (startsTurn(events[j])) return j;
    return -1;
}

/**
 * Where the model's history stood before event `i`: its mark, when the event
 * recorded one in the current epoch; else null (tell it again from the events).
 * Before the first turn it is 0. At the end (i === events.length) it is `end`,
 * the history's mark now.
 */
export function markBefore(events, i, epoch, end = null) {
    if (i >= events.length) return end;
    if (!events.slice(0, i).some(startsTurn)) return 0;
    const h = events[i]?.hist;
    return h && Number.isInteger(h.mark) && (h.epoch || 0) === (epoch || 0) ? h.mark : null;
}

const ENTRY_MAX = 4000;
const TOTAL_MAX = 60000;
const cut = (text, max = ENTRY_MAX) => {
    const s = String(text ?? '');
    return s.length <= max ? s : `${s.slice(0, max / 2)}\n[… ${s.length - max} characters cut …]\n${s.slice(-max / 2)}`;
};

/**
 * The conversation in `events`, as one message for a model that starts it
 * again: your messages, its replies, its tool calls and what they returned (cut
 * when long). Thinking, notes and problems are left out. Empty when there is
 * nothing to tell.
 */
export function eventsTranscript(events) {
    const blocks = [];
    for (const ev of events) {
        if (ev.k === 'user') blocks.push(`USER${ev.answer ? ' (answering your question)' : ''}:\n${cut(ev.text)}${attachmentsNote(ev.files)}`);
        else if (ev.k === 'assistant' && ev.text) blocks.push(`ASSISTANT:\n${cut(ev.text)}`);
        else if (ev.k === 'tool' && ev.call) {
            blocks.push(`TOOL CALL ${ev.call.name} ${cut(JSON.stringify(ev.call.input ?? {}), 1000)}`);
            if (ev.done) blocks.push(`RESULT${ev.isError ? ' (error)' : ''}:\n${cut(ev.output)}`);
        } else if (ev.k === 'compaction' && ev.c?.summary) blocks.push(`SUMMARY OF EARLIER WORK:\n${cut(ev.c.summary, 12000)}`);
    }
    if (!blocks.length) return '';
    let text = blocks.join('\n\n');
    if (text.length > TOTAL_MAX) text = `[… the start of the conversation is cut …]\n${text.slice(-TOTAL_MAX)}`;
    return '[The conversation so far, told again because it was rolled back to an earlier point. '
        + 'Your tool calls in it ran then; their effects on files are still there.]\n\n' + text;
}
