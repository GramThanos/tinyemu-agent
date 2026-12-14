// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * ChatLog.jsx — one chat's log: its items (src/app/sessions.js), the waiting line,
 * and the messages queued during a turn, which stay last. Guest and model text
 * only ever go in as text (React's children), never as HTML; the model's replies
 * as Markdown, rebuilt from an allowlist (Markdown.jsx).
 *
 * It follows the end while the reader is there: a new item scrolls to it, and
 * more text in the last one keeps it in view, unless the reader scrolled up.
 *
 * Only the last WINDOW items are drawn: a long chat would otherwise keep
 * thousands of cards in the page. Scrolling near the top draws WINDOW more above,
 * keeping the view where it was; back at the end, the window shrinks again.
 */

import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { toolArgText } from '../../js/Agent.js';
import {
    ASK_TOOL, BASH_TOOL, DEBATE_TOOL, DELEGATE_TOOL, EDIT_TOOL, END_DEBATE_TOOL, GLOB_TOOL, GREP_TOOL, READ_TOOL,
    resolveToolName, SCRATCHPAD_TOOL, TODO_READ, TODO_WRITE, WRITE_TOOL,
} from '../../js/tools.js';
import { useTopics } from '../app/store.js';
import { fmt, seconds } from '../app/state.js';
import { envLabelOf } from '../app/machines.js';
import { envKeyOf, projectOf } from '../app/world.js';
import { cardsOpen, debatersOf, logTopic, subChatOf, touch } from '../app/sessions.js';
import { switchChat } from '../app/chatOps.js';
import { Markdown } from './Markdown.jsx';
import { canRewind, copyMessage, forkAt, isLastReply, retryLast, rollBack } from '../app/messages.js';
import { startsTurn } from '../../js/rewind.js';
import { humanSize } from '../../js/attachments.js';
import Icon from './Icon.jsx';

const Stat = ({ stat }) => (stat ? <span className="mstat" title={stat.title}>{stat.text}</span> : null);

/* The buttons under a message you sent or a reply, shown on hover (src/app/messages.js). */
function MessageActions({ it, s, idle, last }) {
    const [copied, setCopied] = useState(false);
    const mine = s.chat.kind !== 'sub';
    const turn = it.ev && startsTurn(it.ev);
    const act = (icon, label, title, fn, disabled = false) => (
        <button type="button" title={title} aria-label={label} disabled={disabled} onClick={fn}><Icon name={icon} size={12} /></button>
    );
    const busy = idle ? '' : ' (when the agent has finished)';
    return (
        <div className="macts">
            {act('copy', copied ? 'Copied' : 'Copy', copied ? 'Copied' : it.cls === 'assistant' ? 'Copy the reply (as Markdown)' : 'Copy the message', async () => {
                if (await copyMessage(it)) { setCopied(true); setTimeout(() => setCopied(false), 1500); }
            })}
            {copied && <span className="mnote" role="status">copied</span>}
            {mine && turn && act('rollback', 'Roll back to here', `Roll back to this message: it and everything after go, and it comes back in the box to change and send again${busy}`, () => rollBack(s, it), !idle)}
            {mine && last && act('reload', 'Retry', `Ask for this reply again: it goes, and your message is sent again${busy}`, () => retryLast(s), !idle)}
            {mine && it.ev && (turn || it.cls === 'assistant') && act('fork', 'Fork from here', (turn
                ? 'Fork: a new chat with the conversation before this message, the message in its box'
                : 'Fork: a new chat with the conversation up to this reply') + busy, () => forkAt(s, it), !idle)}
        </div>
    );
}

const Message = memo(function Message({ it, s, idle, last }) {
    const [actions, setActions] = useState(true);
    const own = s && it.ev && (it.cls === 'user' || it.cls === 'assistant');
    return (
        <div className={`msg ${it.cls}`}>
            {it.cls === 'assistant' ? <Markdown text={it.text} /> : it.text}
            {!!it.files?.length && (
                <div className="attachments">
                    {it.files.map((f) => <span key={f.name} className="attachment" title={f.path}><Icon name="attach" size={12} />{f.name}<span className="meta">{humanSize(f.size)}</span></span>)}
                </div>
            )}
            {it.actions && actions && (
                <div className="actions">
                    {it.actions.map(([label, fn]) => (
                        <button key={label} onClick={() => { setActions(false); it.actions = null; fn(); }}>{label}</button>
                    ))}
                </div>
            )}
            <Stat stat={it.stat} />
            {own && <MessageActions it={it} s={s} idle={idle} last={last} />}
        </div>
    );
});

const Thinking = memo(function Thinking({ it }) {
    return (
        <details className="thinking">
            <summary><Icon name="thinking" size={12} /> Thinking<Stat stat={it.stat} /></summary>
            <pre>{it.text}</pre>
        </details>
    );
});

/* How long a running call has run, each second. */
function Clock({ since }) {
    const [, tick] = useState(0);
    useEffect(() => {
        const t = setInterval(() => tick((n) => n + 1), 1000);
        return () => clearInterval(t);
    }, []);
    return seconds(Math.round((Date.now() - since) / 1000) * 1000);
}

/* The chats a call's card opens: a delegate call's sub-agent, a debate's debaters. */
function subChatsOf(s, call) {
    const name = resolveToolName(call.name);
    if (name === DELEGATE_TOOL) {
        const c = subChatOf(s.chat.id, call.id);
        return c ? [{ id: c.id, label: 'open', title: 'Open this sub-agent\'s conversation (read-only)' }] : [];
    }
    if (name === DEBATE_TOOL) {
        return debatersOf(s.chat.id, call.id).map((c) => ({ id: c.id, label: c.subName, title: `Open ${c.subName}'s side of the debate (read-only)` }));
    }
    return [];
}

/* A call's icon on its card: what kind of tool it is. MCP tools have their own. */
const TOOL_ICONS = {
    [READ_TOOL]: 'fileText', [EDIT_TOOL]: 'edit', [WRITE_TOOL]: 'save', [GLOB_TOOL]: 'folder', [GREP_TOOL]: 'search',
    [BASH_TOOL]: 'console', [DELEGATE_TOOL]: 'delegate', [DEBATE_TOOL]: 'debate', [END_DEBATE_TOOL]: 'check',
    [ASK_TOOL]: 'ask', [SCRATCHPAD_TOOL]: 'notes', [TODO_WRITE]: 'todo', [TODO_READ]: 'todo',
};
const toolIcon = (name) => (String(name).startsWith('mcp__') ? 'integrations' : TOOL_ICONS[resolveToolName(name)] || 'tools');

/* Redrawn when its item moves on (v) or the chats it opens change (subsKey). */
const sameCard = (a, b) => a.it === b.it && a.v === b.v && a.s === b.s && a.subsKey === b.subsKey;

const ToolCard = memo(function ToolCard({ it, s, subs }) {
    const [open] = useState(cardsOpen.get);
    const card = useRef(null);
    const out = useRef(null);
    useLayoutEffect(() => { if (it.running && out.current) out.current.scrollTop = out.current.scrollHeight; });
    const call = it.call;
    const button = (cls, icon, label, title, fn, disabled = false) => (
        <button type="button" className={`tbtn ${cls}`} title={title} disabled={disabled}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); fn(); }}>{icon && <Icon name={icon} size={12} />}{label}</button>
    );
    const stop = () => {
        if (s.agent?.cancelTool(call.id)) { it.stopping = true; touch(it, s); }
    };
    return (
        <details ref={card} open={open} className={it.isError && !it.running ? 'failed' : undefined} title={it.title || undefined}>
            {/* A click on the summary (or Enter/Space on it) toggles the card after the
                handlers run: that becomes the way new cards start. */}
            <summary onClick={() => setTimeout(() => cardsOpen.set(card.current?.open))}>
                {it.running && <span className="spinner" title="running" />}
                <span className="tstat" title={it.statTitle}>{it.running ? <Clock since={it.started} /> : it.statText}</span>
                {it.running && button('stop', 'stop', it.stopping ? 'stopping…' : 'stop', 'Stop this call only; the agent carries on and is told', stop, it.stopping)}
                {subs.length > 0 && (
                    // One float, so a debate's debaters keep their speaking order.
                    <span className="tsubs">{subs.map((x) => <span key={x.id}>{button('open', 'external', x.label, x.title, () => switchChat(x.id))}</span>)}</span>
                )}
                <Icon name={toolIcon(call.name)} size={12} className="ticon" />
                <span className="name">{call.name}</span>
                {resolveToolName(call.name) === BASH_TOOL && call.input?.shell && <span className="tshell">{` [${call.input.shell}]`}</span>}
                {` ${toolArgText(call)}`}
            </summary>
            <pre className="input">{JSON.stringify(call.input, null, 2)}</pre>
            <pre ref={out}>{it.output}</pre>
        </details>
    );
}, sameCard);

const Compaction = memo(function Compaction({ it }) {
    const { c, who } = it;
    const how = { auto: 'automatically', overflow: 'after the model reported a full context', manual: 'by hand' }[c.reason] || '';
    // Context engineering's other edits (js/context.js): a trim drops old exchanges,
    // a clear replaces old tool output; neither has a summary to show.
    if (c.method === 'clear') {
        return <div className="compaction"><Icon name="compact" size={12} />{` Cleared ${c.cleared} old tool result${c.cleared === 1 ? '' : 's'} of ${who} ${how} `
            + `(${fmt(c.chars)} characters): ${fmt(c.before)} → ~${fmt(c.after)} tokens`}</div>;
    }
    if (c.method === 'trim') {
        return <div className="compaction"><Icon name="compact" size={12} />{` Trimmed ${who} ${how}: dropped ${c.dropped} earlier exchange${c.dropped === 1 ? '' : 's'}, `
            + `kept the last ${c.kept}: ${fmt(c.before)} → ~${fmt(c.after)} tokens`}</div>;
    }
    const kept = c.kept ? `, the last ${c.kept === 1 ? 'exchange' : `${c.kept} exchanges`} kept as ${c.kept === 1 ? 'it was' : 'they were'}` : '';
    return (
        <details className="compaction">
            <summary><Icon name="compact" size={12} />{` Compacted ${who} ${how}: ${fmt(c.before)} → ~${fmt(c.after)} tokens (compaction ${c.count}${kept})`}</summary>
            <pre>{c.summary}</pre>
        </details>
    );
});

/* An empty chat says what it is about. Not recorded: it goes with the first message. */
function Welcome({ s }) {
    const p = projectOf(s.chat);
    return (
        <div className="welcome">
            <Icon name="model" size={48} className="wicon" />
            <h2>What should the agent do?</h2>
            <p>{`In ${p.name}: its files are at /workspace. The agent works in ${envLabelOf(envKeyOf(s.chat))}, `
                + 'which you can change below, as you can the model.'}</p>
            <p>Type @ and a skill&apos;s id to include it. Several chats can work at once.</p>
        </div>
    );
}

/* "Waiting for the model… 12 s", or a countdown to `until`. */
function Waiting({ w }) {
    const [, tick] = useState(0);
    useEffect(() => {
        const t = setInterval(() => tick((n) => n + 1), 1000);
        return () => clearInterval(t);
    }, []);
    let label;
    if (w.until) label = w.text.replace('{s}', String(Math.max(0, Math.ceil((w.until - Date.now()) / 1000))));
    else {
        const secs = Math.floor((Date.now() - w.started) / 1000);
        label = secs ? `${w.text} ${secs} s` : w.text;
    }
    return <div className="msg note waiting"><span className="spinner" aria-hidden="true" /><span>{label}</span></div>;
}

function Queued({ q }) {
    return (
        <div className="msg user queued">
            {q.text}
            <div className="qnote">
                <span>Waiting: goes to the agent when its current step or tool calls finish.</span>
                <button title="Take this message back and put it in the box again" onClick={() => q.cancel()}>Cancel</button>
            </div>
        </div>
    );
}

const WINDOW = 150;

function ChatLog({ s, open }) {
    useTopics(logTopic(s.chat), 'ui');
    const idle = canRewind(s);
    // The last reply, which Retry asks for again.
    let lastId = null;
    for (let k = s.items.length - 1; k >= 0; k--) {
        const x = s.items[k];
        if (x.kind === 'msg' && (x.cls === 'assistant' || x.cls === 'user')) { if (isLastReply(s, x)) lastId = x.id; break; }
    }
    const el = useRef(null);
    const atEnd = useRef(true);
    // The first item drawn: null follows the end (the last WINDOW); a number holds
    // still while the reader is up the log, so new items don't shift the view.
    const [start, setStart] = useState(null);
    // The height before drawing more above, so the view stays on what was there.
    const grewFrom = useRef(null);
    const first = Math.min(start ?? Infinity, Math.max(0, s.items.length - WINDOW));
    useLayoutEffect(() => {
        const L = el.current;
        if (!L || !open) return;
        if (grewFrom.current !== null) {
            L.scrollTop += L.scrollHeight - grewFrom.current;
            grewFrom.current = null;
        } else if (s.scrollToEnd || atEnd.current) {
            L.scrollTop = L.scrollHeight;
        }
        s.scrollToEnd = false;
    });
    const more = () => {
        if (!first) return;
        grewFrom.current = el.current?.scrollHeight ?? null;
        setStart(Math.max(0, first - WINDOW));
    };
    const onScroll = () => {
        const L = el.current;
        atEnd.current = L.scrollTop + L.clientHeight >= L.scrollHeight - 80;
        if (L.scrollTop < 200 && first && grewFrom.current === null) more();
        else if (atEnd.current && start !== null) setStart(null);
        else if (!atEnd.current && start === null) setStart(first);
    };
    return (
        <div className="log" aria-live="polite" hidden={!open} ref={el} onScroll={onScroll}>
            {first > 0 && (
                <button type="button" className="earlier" onClick={more}>
                    <Icon name="up" size={12} />
                    {`Show earlier (${first.toLocaleString()} more)`}
                </button>
            )}
            {s.items.slice(first).map((it) => {
                if (it.kind === 'msg') return <Message key={it.id} it={it} v={it.v} s={s} idle={idle} last={it.id === lastId} />;
                if (it.kind === 'thinking') return <Thinking key={it.id} it={it} v={it.v} />;
                if (it.kind === 'compaction') return <Compaction key={it.id} it={it} v={it.v} />;
                if (it.kind === 'welcome') return <Welcome key={it.id} s={s} />;
                const subs = subChatsOf(s, it.call);
                return <ToolCard key={it.id} it={it} v={it.v} s={s} subs={subs} subsKey={subs.map((x) => x.id).join()} />;
            })}
            {s.waiting && <Waiting w={s.waiting} />}
            {[...s.queued.values()].map((q) => <Queued key={q.id} q={q} />)}
        </div>
    );
}

export default memo(ChatLog);
