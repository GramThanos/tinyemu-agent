// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Agent.js — the provider-independent agent loop.
 *
 * A provider owns its conversation history and wire format, and exposes:
 *   addUser(text, images?)  images: [{ mediaType, data (base64) }], for a model that
 *                    accepts them (`images` true after setTuning); others ignore them
 *   step({ onText, onThinking, onUsage, signal }) -> { toolCalls:[{id,name,input,error?}], stop }
 *       onUsage({ input, cacheWrite, cacheRead, output, thinking }) once per API
 *       response: `input` is uncached input, `output` includes any thinking, and
 *       `thinking` is null when the API doesn't count it apart.
 *       stop: 'end' | 'tool_use' | 'refusal' | 'max_tokens' | 'empty' | 'aborted';
 *       `detail` optionally explains it. 'empty' is a reply with no text and no
 *       tool calls, which the provider must leave out of its history, so that the
 *       same request can be sent again. A call with `error` is not run: the error
 *       is its result.
 *   addToolResults([{ id, content, isError }])
 *   setTools(defs)   replace the tool list (it changes with skills and settings)
 *   setSystem(text)  replace the system prompt (the user can edit it in Settings)
 *   fork({ system, tools })  a new, empty conversation with the same model, for
 *                    the Delegate tool's sub-agents and for compaction summaries
 *   transcript()     the history as [{ role: user|assistant|call|result, text, isError? }]
 *   resetHistory(text)  replace the history with one user message (a compaction)
 *   historyMark(), truncateHistory(mark)  where the history ends (the count of
 *                    exportHistory()'s messages), and cutting it back there (a rollback)
 *   pendingCalls()   the calls of a last reply that have no results yet (a turn
 *                    the page reloaded under): [{ id, name, input }]
 *   contextWindow    the model's window in tokens, or null if unknown
 *   maxOutput        tokens a reply may take, kept free in the window (optional)
 */

'use strict';

import {
    COMPACT_PROMPT, compactedMessage, DEFAULT_CONTEXT_WINDOW, estimateTokens, firstRequest, isContextOverflow, renderTranscript,
    trimmedNote,
} from './compaction.js';
import { pauses } from './pause.js';
import {
    ASK_TOOL, BASH_TOOL, DEBATE_TOOL, DELEGATE_TOOL, EDIT_TOOL, END_DEBATE_TOOL, GLOB_TOOL, GREP_TOOL, READ_TOOL, TODO_READ, TODO_WRITE,
    WRITE_TOOL, limitToolOutput,
} from './tools.js';

/* The built-in system prompt. {{VAR_ARCH}} and {{VAR_OS_NAME}} are filled in by
 * renderPrompt() with the running machine's processor and system, in the
 * built-in prompt and in a user's edited one alike. */
export const SYSTEM_PROMPT = `You are an agent named TinyEMU. You have access to a sandbox VM ({{VAR_ARCH}}, {{VAR_OS_NAME}}), a bit slow and without internet access (no need to install anything). You work under the \`/workspace\` folder. Feel free to delegate work to sub-agents and orchestrate them.`;

/**
 * Fill a prompt's {{VAR_NAME}} placeholders from vars ({ ARCH: 'x86', ... }).
 * A placeholder with no value is left as it is, so a typo stays visible.
 * @param {string} text
 * @param {Object<string,string>} vars
 */
export function renderPrompt(text, vars = {}) {
    return text.replace(/\{\{VAR_([A-Z0-9_]+)\}\}/g, (all, name) =>
        (typeof vars[name] === 'string' && vars[name] ? vars[name] : all));
}

/** A sub-agent's prompt: the agent's own (the default, or the user's edit) plus its role. */
export function subagentPrompt(system = SYSTEM_PROMPT) {
    return `${system}

You are a sub-agent: another agent gave you this task through its delegate tool, and the user is not reading along. Do the task, then end with a report for that agent: what you did, what you found, the paths of anything you created or changed, and anything that failed or is left undone. Your final message is the only thing it receives, so put everything it needs there.`;
}

export const SUBAGENT_PROMPT = subagentPrompt();

export const MAX_STEPS = 100;
export const SUBAGENT_MAX_STEPS = 50;
/** How deep sub-agents may delegate in turn (when their mode gives them Delegate): 1 is a sub-agent. */
export const SUBAGENT_MAX_DEPTH = 3;
export const EMPTY_RETRIES = 2;     // an empty reply is asked for again this many times
const EMPTY_RETRY_MS = 1000;
/* No tool result may take more than this share of the context window. */
const TOOL_OUTPUT_SHARE = 0.25;

/** The result of a call that never finished: the page reloaded under it. */
export const INTERRUPTED = 'Interrupted: the page was reloaded while this call ran, so it did not finish and its result '
    + 'is lost. It may have partly run; check its effects before relying on them.';

/* A number, or a function giving one when it is read (a setting). */
const valueOf = (v) => (typeof v === 'function' ? v() : v);

const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/* Waits before asking again after a network failure: 5 s twice, 10 s twice, then
 * 20 s. A turn waits until the connection is back, the user stops it, or it has
 * asked `networkRetries` times in a row; the count starts over once a request
 * gets through. */
export const NETWORK_RETRY_MS = [5000, 5000, 10000, 10000, 20000];
/* How many times in a row a turn asks again while the model can't be reached,
 * before it fails; 0: for as long as it takes. A setting (Settings → Agent). */
export const NETWORK_RETRIES = 15;

/** The wait before network retry number `attempt` (0-based). */
export function networkRetryDelay(attempt, schedule = NETWORK_RETRY_MS) {
    return schedule[Math.min(attempt, schedule.length - 1)];
}

/* What browsers, Node and the SDKs say when a request never reached the server or
 * its connection broke: Chrome "Failed to fetch", Firefox "NetworkError ...",
 * Safari "Load failed", the Anthropic SDK "Connection error." and "Request timed
 * out.", Node's undici "fetch failed"/"terminated" and its socket codes. */
const NETWORK_MESSAGE = new RegExp([
    'failed to fetch', 'networkerror', 'network error', 'load failed', 'network connection was lost',
    'err_internet_disconnected', 'err_network', 'err_connection', 'err_name_not_resolved', 'connection error',
    'request timed out', 'fetch failed', '^terminated$', 'socket hang up', 'error in input stream',
    'econnreset', 'econnrefused', 'enotfound', 'etimedout', 'eai_again', 'enetunreach',
].join('|'), 'i');

/** Whether an error means the model couldn't be reached (no internet, a dropped connection). */
export function isNetworkError(e) {
    if (!e || isContextOverflow(e)) return false;
    // An HTTP status means the server answered: that is not this.
    if (Number.isInteger(e.status)) return false;
    if (globalThis.navigator?.onLine === false) return true;
    if (e.name === 'APIConnectionError' || e.name === 'APIConnectionTimeoutError') return true;
    return [e, e.cause].some((x) => x && (NETWORK_MESSAGE.test(String(x.message ?? '')) || NETWORK_MESSAGE.test(String(x.code ?? ''))));
}

/* Sleep, but wake early when the browser says it is back online. */
const waitForNetwork = (ms, signal) => new Promise((resolve) => {
    let t;
    const done = () => {
        clearTimeout(t);
        globalThis.removeEventListener?.('online', done);
        signal?.removeEventListener('abort', done);
        resolve();
    };
    t = setTimeout(done, ms);
    globalThis.addEventListener?.('online', done);
    signal?.addEventListener('abort', done, { once: true });
});

/** At most `limit()` holders at once (0 or less: no limit); the rest wait in turn.
 * Sub-agents and debates share one (createDelegate's and createDebate's `running`). */
export function createSlots(limit) {
    let active = 0;
    let queue = [];
    const max = () => { const n = valueOf(limit); return Number.isInteger(n) && n > 0 ? n : Infinity; };
    const pump = () => { while (queue.length && active < max()) queue.shift().go(); };
    return {
        tryAcquire() {
            if (queue.length || active >= max()) return false;
            active++;
            return true;
        },
        acquire(signal) {
            return new Promise((resolve, reject) => {
                if (active < max()) { active++; resolve(); return; }
                const entry = {};
                const onAbort = () => { queue = queue.filter((e) => e !== entry); reject(new Error('Stopped by the user.')); };
                entry.go = () => { active++; signal?.removeEventListener('abort', onAbort); resolve(); };
                if (signal?.aborted) { reject(new Error('Stopped by the user.')); return; }
                signal?.addEventListener('abort', onAbort, { once: true });
                queue.push(entry);
            });
        },
        release() { active--; pump(); },
    };
}

/* Why a sub-agent is asked once more for its report, by how its turn stopped. */
const WRAP_UP = {
    max_tokens: 'Your last response was cut off: it hit the output limit.',
    max_steps: 'You have used all the steps you were given.',
    empty: 'Your last response was empty.',
    end: 'You stopped without writing a final message.',
};
export const WRAP_UP_TRIES = 2;
export const WRAP_UP_STEPS = 2;
export const ERROR_RETRY_MS = 2000;
const wrapUpPrompt = (why) => `[${why} Stop working now and write your final report for the agent that gave you `
    + 'this task, without calling any more tools: what you did, what you found, the paths of what you created or '
    + 'changed, and what failed or is left undone. Keep it concise: it is all that agent receives.]';

/** Said to a sub-agent resumed after the page reloaded. */
export const RESUME_NOTE = '[The page was reloaded while you worked, and your work was interrupted. Any tool call '
    + 'that was running did not finish (its result says so); check its effects before relying on them. Carry on with '
    + 'your task from where you were.]';

/** Call every hook of `a`, then the same one of `b`. */
export function chainHooks(a, b) {
    if (!b) return a;
    const out = { ...b };
    for (const [k, fn] of Object.entries(a)) {
        out[k] = b[k] ? (...args) => { fn(...args); b[k](...args); } : fn;
    }
    return out;
}

/**
 * The Delegate tool's runner, for createTools({ delegate }): forks the calling
 * agent's provider into a new conversation, runs the task with the caller's tools
 * less ask_user and debate (`tools` when the caller passes none) and resolves to the
 * sub-agent's final message: only that reaches the caller, never its steps.
 * Delegate stays unless `toolsFor` takes it out (the page's sub-agent mode does,
 * by default). A sub-agent that delegates in turn goes one level deeper, up to
 * `maxDepth`; while it waits for its own sub-agents it gives up its place among
 * the `maxConcurrent`, which they would otherwise wait for for ever. `running`
 * (createSlots) shares those places with a debate (debate.js); without it the
 * runner has its own, of `maxConcurrent`.
 *
 * Each sub-agent gets its own shell (tools.forShell), so its `cd` and variables
 * don't move the caller's. Its progress goes to the call's onOutput; its usage to
 * `on.usage(u, kind, ctx)`, its compactions to `on.compacted(c, ctx)` and its tool
 * calls to `on.toolEnd(call, result, stats, ctx)` (ctx: the Delegate call's).
 * `context` is passed to its Agent, which compacts its context like any other,
 * keeping its task word for word; `log(entry, ctx)` gets its exchanges. `system`
 * is a prompt, or a function giving one when each sub-agent starts. `maxSteps`,
 * `maxConcurrent` (how many run at once; more wait for a turn) and
 * `toolOutputMax` are numbers or functions read when needed. `toolsFor(tools, ctx)`,
 * if given, adjusts a sub-agent's tools (a policy: tools.withPolicy) after ask_user
 * is taken out, which it can't put back.
 *
 * A turn that ends without a report (cut off at the output limit, out of steps,
 * an empty reply) is asked for one, without tools, up to WRAP_UP_TRIES times; an
 * error is retried once. Only then does the call fail.
 *
 * `view(info)`, if given, is told about each sub-agent as it starts: info is
 * { name, description, prompt, parent (the caller's meta), callId, shell, resume }.
 * It may return { hooks (more Agent callbacks), meta, log(entry), attach(agent),
 * done(status, text) } with status 'done', 'failed' or 'stopped': the page shows
 * each sub-agent in a chat of its own with these.
 *
 * The returned function has `resume(input, ctx, state)`: carry on a sub-agent the
 * page was reloaded under, from state { provider (its history imported), name,
 * shell, view }. Calls left unanswered in that history get an "interrupted"
 * result, and it is told so (RESUME_NOTE).
 */
export function createDelegate({
    tools, system = SUBAGENT_PROMPT, maxSteps = SUBAGENT_MAX_STEPS, maxConcurrent = 0, on = {}, context = {}, log = null,
    emptyRetries = EMPTY_RETRIES, toolOutputMax = null, view = null, networkRetryMs = NETWORK_RETRY_MS,
    networkRetries = NETWORK_RETRIES, toolsFor = null, maxDepth = SUBAGENT_MAX_DEPTH, running = null,
}) {
    running ??= createSlots(maxConcurrent);
    let count = 0;
    // A sub-agent waiting for its own sub-agents lends them its place, and takes it
    // back (waiting if need be) once the last of them is done.
    const lend = (d) => { if (d.lent++ === 0 && d.held) { d.held = false; running.release(); } };
    const takeBack = async (d) => {
        if (--d.lent > 0 || d.held || d.over) return;
        try { await running.acquire(d.signal); d.held = true; } catch { /* stopped: it ends anyway */ }
    };
    const run = async ({ prompt, description }, ctx = {}, resume = null) => {
        const { provider, signal, onOutput, agent: parent, callId, meta, tools: callerTools, delegation: up = null } = ctx;
        if (!resume && !provider?.fork) throw new Error('This model connection cannot start a sub-agent.');
        const depth = (up?.depth ?? 0) + 1;
        const deepest = valueOf(maxDepth);
        if (Number.isInteger(deepest) && deepest > 0 && depth > deepest) {
            throw new Error(`Sub-agents can delegate only ${deepest} level${deepest === 1 ? '' : 's'} deep: do this task yourself.`);
        }
        let lineStart = true;
        const out = (t) => { if (t) { lineStart = t.endsWith('\n'); onOutput?.(t); } };
        const line = (t) => out(`${lineStart ? '' : '\n'}${t}\n`);

        const mine = { depth, held: false, lent: 0, over: false, signal };
        if (up) lend(up);
        let v = {};
        let status = 'failed';
        let final = '';
        try {
            if (!running.tryAcquire()) {
                line('… waiting: as many sub-agents as Settings allow are running');
                await running.acquire(signal);
            }
            mine.held = true;
        } catch (e) {
            if (up) await takeBack(up);
            throw e;
        }
        try {
            // The caller's tools, so the shell starts where the caller's is. A debate
            // is the main agent's only.
            const base = callerTools?.without ? callerTools.without(ASK_TOOL, DEBATE_TOOL) : tools;
            // A number no shell has yet: the count starts over after a reload, while
            // resumed sub-agents keep their shells.
            const taken = new Set((base.shells?.() || []).map((x) => x.name));
            let n = ++count;
            if (!resume) while (taken.has(`sub-agent-${n}`)) n = ++count;
            const name = resume?.name ?? `sub-agent ${n}`;
            const shell = resume?.shell ?? `sub-agent-${n}`;
            // The view first: its `meta` (the page's chat for it) goes to the prompt.
            v = view?.({
                name, description, prompt, parent: meta ?? null, callId: callId ?? null, shell, resume: resume?.view ?? null,
            }) || {};
            // The caller's ctx, so the prompt can be the delegating chat's (its machine, its
            // model), and the sub-agent's own meta (its scratchpad folder).
            const subSystem = typeof system === 'function' ? system(ctx, v.meta ?? null) : system;
            const inShell = base.forShell ? base.forShell(shell) : base;
            // The page's choice of tools for sub-agents (their mode's); never ask_user.
            const subTools = toolsFor ? toolsFor(inShell, ctx) : inShell;
            const subProvider = resume?.provider ?? provider.fork({ system: subSystem, tools: subTools.defs });
            let report = '';   // the text of the latest step: after its last tool call, the report
            let earlier = '';  // the last step's text that wasn't empty, if asking for a report fails
            const own = {
                stepStart() { if (report.trim()) earlier = report; report = ''; if (!lineStart) out('\n'); },
                text(t) { report += t; out(t); },
                toolStart(call) { line(`▸ ${call.name} ${toolArg(call)}`); },
                toolEnd(call, result, stats) {
                    if (result.isError) line(`  ✗ ${call.name}: ${result.content.split('\n')[0].slice(0, 200)}`);
                    on.toolEnd?.(call, result, stats, ctx);
                },
                usage: (u, kind) => on.usage?.(u, kind, ctx),
                retrying(why) { line(`  ↻ ${why}`); },
                compacted(c) {
                    line(`⟲ ${c.method === 'trim' ? 'trimmed' : 'compacted'} the context: ${c.before.toLocaleString()} → ~${c.after.toLocaleString()} tokens`);
                    on.compacted?.(c, ctx);
                },
                contextEdited(c) {
                    line(`⟲ cleared ${c.cleared} old tool result${c.cleared === 1 ? '' : 's'}: ${c.before.toLocaleString()} → ~${c.after.toLocaleString()} tokens`);
                    on.contextEdited?.(c, ctx);
                },
                compactFailed(e) { line(`  ✗ compaction failed: ${e.message}`); },
            };
            const sub = new Agent({
                name,
                provider: subProvider,
                tools: subTools,
                maxSteps,
                emptyRetries,
                context,
                task: prompt,
                meta: v.meta ?? null,
                delegation: mine,
                toolOutputMax,
                networkRetryMs,
                networkRetries,
                log: (entry) => { log?.(entry, ctx); try { v.log?.(entry); } catch { /* never stops it */ } },
                on: chainHooks(own, v.hooks),
            });
            v.attach?.(sub);
            if (!resume) {
                sub._log('start', { parent: parent ?? null, callId: callId ?? null, description, system: subSystem, tools: subTools.defs.map((d) => d.name), shell });
            } else {
                sub._log('start', { resumed: true, parent: parent ?? null, callId: callId ?? null, description });
            }

            // An error is asked again once, from where the history stands.
            const attempt = async (work) => {
                try {
                    return await work();
                } catch (e) {
                    if (signal?.aborted) return { stop: 'aborted' };
                    line(`  ✗ ${String(e.message).split('\n')[0].slice(0, 200)}; asking again`);
                    await sleep(ERROR_RETRY_MS, signal);
                    if (signal?.aborted) return { stop: 'aborted' };
                    try { return await sub.retry(signal); } catch (e2) { return { stop: 'error', detail: e2.message }; }
                }
            };
            const start = () => {
                if (!resume) return sub.send(prompt, signal);
                // It may have finished just before the reload: its last word is the report.
                const last = subProvider.transcript?.().at(-1);
                if (!subProvider.pendingCalls?.().length && last?.role === 'assistant' && last.text?.trim()) {
                    report = last.text;
                    return { stop: 'end' };
                }
                // Its own cut-off calls are not run again: they come back "interrupted".
                return sub.resumePending(signal, () => null, RESUME_NOTE);
            };
            let r = await attempt(start);
            for (let tries = 0; tries < WRAP_UP_TRIES && !signal?.aborted; tries++) {
                const why = WRAP_UP[r.stop];
                if (!why || (r.stop === 'end' && report.trim())) break;
                line(`  ↻ asking for its final report: ${why}`);
                const steps = sub.maxSteps;
                sub.maxSteps = WRAP_UP_STEPS;
                try { r = await attempt(() => sub.send(wrapUpPrompt(why), signal)); } finally { sub.maxSteps = steps; }
            }
            if (r.stop === 'aborted' || signal?.aborted) { status = 'stopped'; throw new Error('Stopped by the user.'); }
            const text = report.trim() || (r.stop !== 'end' ? earlier.trim() : '');
            if (r.stop !== 'end') {
                const why = r.detail || r.stop;
                if (!text) throw new Error(`The sub-agent stopped without a report: ${why}`);
                final = `${text}\n\n[The sub-agent stopped early: ${why}]`;
            } else {
                final = text || '(The sub-agent finished without writing a report.)';
            }
            status = 'done';
            return final;
        } catch (e) {
            final = e.message;
            throw e;
        } finally {
            mine.over = true;
            if (mine.held) { mine.held = false; running.release(); }
            try { v.done?.(status, final); } catch { /* the page's view never fails the call */ }
            if (up) await takeBack(up);
        }
    };
    const delegate = (input, ctx) => run(input, ctx);
    delegate.resume = (input, ctx, state) => run(input, ctx, state);
    return delegate;
}

/* The argument that identifies a call best, for one-line progress. */
export const TOOL_ARG = {
    [READ_TOOL]: 'path', [EDIT_TOOL]: 'path', [WRITE_TOOL]: 'path', [GLOB_TOOL]: 'pattern', [GREP_TOOL]: 'pattern',
    [BASH_TOOL]: 'command', skill: 'name', [DELEGATE_TOOL]: 'description', [DEBATE_TOOL]: 'description',
    [END_DEBATE_TOOL]: 'verdict',
};

/** That argument's text; for ask_user, its first question; for todo_write, the list's state. */
export function toolArgText(call) {
    const input = call?.input || {};
    if (call?.name === TODO_WRITE && Array.isArray(input.todos)) {
        const done = input.todos.filter((x) => x?.status === 'completed').length;
        const now = input.todos.find((x) => x?.status === 'in_progress')?.content;
        return `${done} of ${input.todos.length} done${now ? ` · now: ${now}` : ''}`;
    }
    if (call?.name === TODO_READ) return '';
    if (call?.name === ASK_TOOL) {
        const q = Array.isArray(input.questions) ? input.questions[0]?.question : input.question;
        const more = Array.isArray(input.questions) && input.questions.length > 1 ? ` (+${input.questions.length - 1} more)` : '';
        return `${String(q ?? '')}${more}`;
    }
    const key = TOOL_ARG[call?.name];
    if (key) return String(input[key] ?? '');
    // Another tool (an MCP server's): its arguments in short, `a=1 b="x"`.
    return Object.entries(input).map(([k, v]) => `${k}=${typeof v === 'string' ? JSON.stringify(v.length > 60 ? `${v.slice(0, 60)}…` : v) : JSON.stringify(v)}`)
        .join(' ').slice(0, 200);
}

/** toolArgText, on one line of at most 120 characters: for progress lines. */
export function toolArg(call) {
    const v = toolArgText(call);
    const line = v.split('\n')[0];
    return line.length > 120 || v.includes('\n') ? `${line.slice(0, 120)}…` : line;
}

/* Each turn's size in characters of text, from transcript entries with `turn`
 * (entries without one count as turn 0): to estimate what a trim keeps. */
export function turnSizes(entries) {
    const sizes = [];
    for (const e of entries) {
        const t = Number.isInteger(e.turn) && e.turn >= 0 ? e.turn : 0;
        while (sizes.length <= t) sizes.push(0);
        sizes[t] += String(e.text ?? '').length + 20;
    }
    return sizes;
}

/* A message the user sent while the agent worked, as the model gets it. */
const interjection = (text) => `[The user sent this while you were working:]\n${text}`;

export class Agent {
    /**
     * @param {object} opts
     * @param {object} opts.provider  see above
     * @param {object} opts.tools     from createTools()
     * @param {object} [opts.on]      UI callbacks: text, thinking, stepStart,
     *                                toolStart(call), toolOutput(call, text),
     *                                toolEnd(call, result, { ms, written }) (written:
     *                                the paths a bash call changed, or null when its
     *                                shell can't tell, as the VM's can't), usage(u, kind)
     *                                with kind 'compaction' for a summary's own
     *                                request, context(info), compactStart(reason),
     *                                compacted(c) (c.method 'summarize' or 'trim'),
     *                                contextEdited(c) (old tool results cleared),
     *                                compactFailed(error), retrying(why), injected(item)
     * @param {number|() => number} [opts.maxSteps]  steps per turn, read at each step
     * @param {object} [opts.context] functions read at each check: auto() whether
     *                                to compact by itself, threshold() the share of
     *                                the window that triggers it, limit(provider)
     *                                the window in tokens. Optional, given `meta`
     *                                (js/context.js): method() 'summarize' or 'trim',
     *                                keepTurns() turns a summary keeps as they were,
     *                                trimKeep() turns a trim keeps, prompt() the
     *                                summarizer's (null: COMPACT_PROMPT), keepFirst()
     *                                carry the first request word for word, clearing()
     *                                null or { threshold, keep, minChars, exclude } to
     *                                clear old tool results, carry() text kept through
     *                                both (a scratchpad, a to-do list)
     * @param {() => string} [opts.system]  the system prompt, read at each message;
     *                                a change goes to the provider (setSystem). Leave
     *                                it out to keep the provider's own.
     * @param {string} [opts.name]    who this is, in the log ('main', 'sub-agent 2')
     * @param {(entry:object) => void} [opts.log]  every exchange, as plain JSON:
     *                                { agent, type, ... } with type user, response,
     *                                tool, compaction or error
     * @param {number|() => number} [opts.emptyRetries]  how often an empty reply is asked for again
     * @param {*} [opts.meta]        passed to every tool call as ctx.meta
     * @param {string} [opts.task]    a sub-agent's task, repeated after each compaction
     * @param {object} [opts.delegation]  a sub-agent's place among createDelegate's
     *                                (its depth), passed to its tool calls as ctx.delegation
     * @param {number|() => number} [opts.toolOutputMax]  characters of one tool result the
     *                                model gets (also capped at a quarter of the window)
     * @param {number[]} [opts.networkRetryMs]  waits between asks while the model can't be
     *                                reached; the last one repeats (NETWORK_RETRY_MS)
     * @param {number|() => number} [opts.networkRetries]  how many times in a row to ask
     *                                again while the model can't be reached; 0: no limit
     */
    constructor({
        provider, tools, on = {}, maxSteps = MAX_STEPS, context = {}, system = null, name = 'main', log = null,
        emptyRetries = EMPTY_RETRIES, meta = null, task = null, toolOutputMax = null, networkRetryMs = NETWORK_RETRY_MS,
        networkRetries = NETWORK_RETRIES, delegation = null,
    }) {
        this.delegation = delegation;
        this.networkRetryMs = networkRetryMs;   // waits after network failures (tests shorten them)
        this.networkRetries = networkRetries;   // how many in a row, read when needed; 0: no limit
        this.provider = provider;
        this.tools = tools;
        this.on = on;
        this.maxSteps = maxSteps;
        this.name = name;
        this.log = log;
        this.emptyRetries = emptyRetries;
        this.meta = meta;           // handed to tools in ctx.meta (the page: which chat)
        this.task = task;           // a sub-agent's task, kept through compactions
        this.toolOutputMax = toolOutputMax;
        this.calls = new Map();     // running tool calls: id -> AbortController
        this._defsKey = null;   // the tool list the provider last got
        this.system = system;
        this._system = provider.system ?? null;   // the prompt the provider has
        this.context = {
            auto: () => true,
            threshold: () => 0.8,
            limit: (p) => p.contextWindow || DEFAULT_CONTEXT_WINDOW,
            ...context,
        };
        // Tokens in the context at the last response: what was sent plus the reply,
        // which goes back with the next request. After a compaction, an estimate
        // until the next response says.
        this.used = 0;
        this.estimated = false;
        this.compactions = 0;
        this.lastCompaction = null;
        // Messages the user sent during a turn, given to the model at its next step.
        this.pending = [];
        this._pendingSeq = 0;
    }

    _log(type, data) {
        try { this.log?.({ agent: this.name, type, ...data }); } catch { /* the log never stops the agent */ }
    }

    /** Queue a message for the turn in progress. @returns {number} its id, for unqueue */
    queue(text, images = null) {
        const item = { id: ++this._pendingSeq, text, images };
        this.pending.push(item);
        return item.id;
    }

    /** Take a queued message back, if the model hasn't had it yet. */
    unqueue(id) {
        const before = this.pending.length;
        this.pending = this.pending.filter((p) => p.id !== id);
        return this.pending.length !== before;
    }

    /** Every queued message, removed from the queue (a turn ended without them). */
    takePending() {
        const items = this.pending;
        this.pending = [];
        return items;
    }

    /**
     * Go back in the conversation (a rollback, a retry): cut the history at `mark`
     * (historyMark() as it was then; the caller passes null when the history was
     * rewritten since, js/rewind.js) when it is within the history, else start it
     * again from `text`, the conversation so far told as one message (a compaction
     * since then moved everything), or from nothing when `text` is empty. Never
     * during a turn. @returns {'cut'|'rebuilt'}
     */
    rewind(mark, text = '') {
        const p = this.provider;
        const now = p.historyMark?.();
        let how = 'rebuilt';
        if (Number.isInteger(mark) && Number.isInteger(now) && mark >= 0 && mark <= now && p.truncateHistory) {
            p.truncateHistory(mark);
            how = 'cut';
        } else if (text) {
            p.resetHistory(text);
        } else {
            p.truncateHistory?.(0);
        }
        this.pending = [];
        // The context's size, estimated from its text until the next response says.
        const entries = p.transcript?.() || [];
        this.used = estimateTokens(String(p.system ?? '')) + entries.reduce((n, e) => n + estimateTokens(String(e.text ?? '')), 0);
        this.estimated = true;
        return how;
    }

    /* Give the model what the user sent meanwhile: one user message. */
    _inject(midTurn) {
        if (!this.pending.length) return false;
        const items = this.takePending();
        const text = items.map((p) => p.text).join('\n\n');
        const images = items.flatMap((p) => p.images || []);
        this.provider.addUser(midTurn ? interjection(text) : text, images);
        this._log('user', { text, injected: true });
        for (const item of items) this.on.injected?.(item);
        return true;
    }

    /** What the context meter shows. */
    contextInfo() {
        const limit = this.context.limit(this.provider);
        return {
            used: this.used,
            estimated: this.estimated,
            limit,
            trigger: this._trigger(limit),
            compactions: this.compactions,
            last: this.lastCompaction,
            clears: this.clears || 0,
            lastClear: this.lastClear || null,
        };
    }

    /* Compact at threshold() of the window less the reply's room, which has to fit too. */
    _trigger(limit = this.context.limit(this.provider)) {
        const room = Math.min(this.provider.maxOutput || 0, limit / 2);
        return Math.floor((limit - room) * this.context.threshold());
    }

    _noteUsage(u, kind) {
        this.on.usage?.(u, kind);
        if (kind === 'compaction') return;
        this.used = (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0);
        this.estimated = false;
        if (this.lastCompaction && this.lastCompaction.measured === null) this.lastCompaction.measured = this.used;
        this.on.context?.(this.contextInfo());
    }

    /**
     * Replace the history with a summary of it, written by a fork of the same model.
     * @param {object} [o]
     * @param {AbortSignal} [o.signal]
     * @param {string} [o.reason]   'auto' | 'overflow' | 'manual', for the counters
     * @param {boolean} [o.midTurn] the agent was in the middle of a task
     * @returns {Promise<object|null>} what was done, or null if there was nothing to do
     */
    async compact({ signal, reason = 'manual', midTurn = false } = {}) {
        const { provider, on } = this;
        if (!provider.transcript || !provider.resetHistory || !provider.fork) {
            throw new Error('This model connection cannot compact its context.');
        }
        const all = provider.transcript();
        if (!all.length) return null;
        const limit = this.context.limit(provider);
        // The latest turns may stay as they were (a provider that can edit by turns),
        // as long as they take at most half of what triggers a compaction.
        const turns = turnSizes(all);
        let kept = provider.dropTurns ? Math.max(0, Math.min(this._opt('keepTurns', 0), turns.length - 1)) : 0;
        const total = turns.reduce((a, b) => a + b, 0) || 1;
        const tailShare = (k) => turns.slice(turns.length - k).reduce((a, b) => a + b, 0) / total;
        while (kept > 0 && this.used * tailShare(kept) > this._trigger(limit) / 2) kept--;
        const entries = kept ? all.filter((e) => e.turn < turns.length - kept) : all;
        // The transcript has to fit the summarizer's own request, with room to answer.
        const text = renderTranscript(entries, Math.floor((limit - (provider.maxOutput || 0)) * 0.6 * 4));
        on.compactStart?.(reason);
        const prompt = this._opt('prompt', null);
        const writer = provider.fork({ system: typeof prompt === 'string' && prompt.trim() ? prompt : COMPACT_PROMPT, tools: [] });
        writer.addUser(`${text}\n\n[End of the transcript. Write the summary now.]`);
        let summary = '';
        const step = await writer.step({
            onText: (t) => { summary += t; },
            onThinking: () => {},
            onUsage: (u) => this._noteUsage(u, 'compaction'),
            signal,
        });
        if (step.stop === 'aborted' || signal?.aborted) return { aborted: true };
        if (!summary.trim()) throw new Error(step.detail || `the summary came back empty (${step.stop})`);

        const message = compactedMessage(summary, midTurn, this.task, { first: this._first(all), carry: this._carry(), kept });
        const before = this.used;
        if (kept) provider.resetHistory(message, kept);
        else provider.resetHistory(message);
        this.compactions++;
        // Every request also carries the system prompt and the tool definitions.
        this.used = estimateTokens(message) + estimateTokens(String(provider.system ?? ''))
            + estimateTokens(JSON.stringify(this.tools.defs ?? [])) + (kept ? Math.ceil(Math.max(0, before - this._overhead()) * tailShare(kept)) : 0);
        this.estimated = true;
        // measured: the real context size, filled in at the next response.
        this.lastCompaction = { method: 'summarize', reason, kept, before, after: this.used, measured: null, at: Date.now(), summary: summary.trim() };
        this._log('compaction', { method: 'summarize', reason, kept, before, after: this.used, summary: summary.trim() });
        on.compacted?.({ ...this.lastCompaction, count: this.compactions });
        on.context?.(this.contextInfo());
        return this.lastCompaction;
    }

    /* The page's context options that aren't always given (tests, older callers). */
    _opt(name, fallback) {
        const fn = this.context[name];
        try { return typeof fn === 'function' ? fn(this.meta) ?? fallback : fallback; } catch { return fallback; }
    }

    /* What the page keeps for this agent outside the history (its scratchpad, its
     * to-do list), to carry through a compaction or a trim. */
    _carry() { const t = this._opt('carry', null); return typeof t === 'string' && t.trim() ? t : null; }

    /* The first request to carry word for word, when the settings say so (a sub-agent has its task). */
    _first(entries) { return !this.task && this._opt('keepFirst', false) ? firstRequest(entries) : null; }

    /* What every request carries besides the messages: the system prompt and the tools. */
    _overhead() {
        return estimateTokens(String(this.provider.system ?? '')) + estimateTokens(JSON.stringify(this.tools.defs ?? []));
    }

    /* When old tool results are cleared: at this share of the window, less a reply's room. */
    _clearTrigger(clearing, limit = this.context.limit(this.provider)) {
        const room = Math.min(this.provider.maxOutput || 0, limit / 2);
        return Math.floor((limit - room) * clearing.threshold);
    }

    /**
     * Replace the output of old tool results with a short note (observation
     * masking): all but the last `keep`, of at least `minChars` characters, and not
     * of the tools in `exclude`. Cheap: no model call. A provider without
     * clearToolResults (the tests' fakes) skips it.
     * @returns {object|null} { cleared, chars, before, after } or null if nothing was cleared
     */
    clearToolResults({ keep = 3, minChars = 1000, exclude = [], reason = 'manual' } = {}) {
        if (!this.provider.clearToolResults) return null;
        const r = this.provider.clearToolResults({ keep, minChars, exclude: new Set(exclude) });
        if (!r?.cleared) return null;
        const before = this.used;
        this.used = Math.max(0, this.used - Math.ceil(r.chars / 4));
        this.estimated = true;
        const done = { method: 'clear', reason, cleared: r.cleared, chars: r.chars, before, after: this.used, at: Date.now() };
        this.lastClear = done;
        this.clears = (this.clears || 0) + 1;
        this._log('context', done);
        this.on.contextEdited?.(done);
        this.on.context?.(this.contextInfo());
        return done;
    }

    /**
     * Drop the oldest turns, keeping the last `keep` (trimming, a sliding window):
     * no model call, but what was dropped is gone. The user's first request (or a
     * sub-agent's task) and what the page carries go into a note before what is
     * left; a compaction summary at the start stays. Fewer turns are kept when the
     * last ones alone are still over the trigger. A provider without dropTurns
     * can't trim. @returns {object|null} what was done, or null if nothing could go
     */
    trim({ keep = 4, reason = 'manual' } = {}) {
        const { provider } = this;
        if (!provider.dropTurns || !provider.transcript) return null;
        const entries = provider.transcript();
        const turns = turnSizes(entries);
        const n = turns.length;
        if (n < 2) return null;
        const firstText = String(entries.find((e) => e.role === 'user')?.text ?? '');
        // An earlier summary is all that is left of what came before it: keep it.
        const from = /^\[Context (compacted|trimmed)/.test(firstText) ? 1 : 0;
        const total = turns.reduce((a, b) => a + b, 0) || 1;
        const trigger = this._trigger();
        keep = Math.max(1, Math.min(keep, n - from - 1));
        if (keep < 1 || n - keep <= from) return null;
        // Kept turns' share of the context, by their text: fewer when they don't fit.
        const share = (k) => turns.slice(n - k).reduce((a, b) => a + b, 0) / total;
        while (keep > 1 && this.used * share(keep) >= trigger) keep--;
        const note = trimmedNote(n - keep - from, { task: this.task, first: from === 0 ? this._first(entries) : null, carry: this._carry() });
        const dropped = provider.dropTurns(from, n - keep, note);
        if (!dropped) return null;
        const before = this.used;
        const keptShare = (turns.slice(0, from).reduce((a, b) => a + b, 0) + turns.slice(n - keep).reduce((a, b) => a + b, 0)) / total;
        // The system prompt and the tools stay whole; the messages shrink by what was dropped.
        const overhead = Math.min(before, this._overhead());
        this.used = overhead + Math.ceil((before - overhead) * keptShare) + estimateTokens(note);
        this.estimated = true;
        this.compactions++;
        this.lastCompaction = { method: 'trim', reason, dropped, kept: keep, before, after: this.used, measured: null, at: Date.now() };
        this._log('compaction', { method: 'trim', reason, dropped, kept: keep, before, after: this.used });
        this.on.compacted?.({ ...this.lastCompaction, count: this.compactions });
        this.on.context?.(this.contextInfo());
        return this.lastCompaction;
    }

    /*
     * Before a message and between steps: clear old tool results when the context
     * passes their trigger, then, past the compaction trigger, trim or summarize
     * (as the settings say). A trim that can drop nothing falls back to a summary.
     * A failure is reported and the turn goes on without it.
     */
    async _autoCompact(signal, midTurn) {
        const limit = this.context.limit(this.provider);
        const clearing = this._opt('clearing', null);
        if (clearing && this.used >= this._clearTrigger(clearing, limit)) {
            try { this.clearToolResults({ ...clearing, reason: 'auto' }); } catch (e) { this.on.compactFailed?.(e); }
        }
        if (!this.context.auto() || this.used < this._trigger(limit)) return;
        try {
            if (this._opt('method', 'summarize') === 'trim' && this.trim({ keep: this._opt('trimKeep', 4), reason: 'auto' })) return;
            await this.compact({ signal, reason: 'auto', midTurn });
        } catch (e) {
            this.on.compactFailed?.(e);
        }
    }

    /* Hand the provider what changed since the last turn: tools and system prompt. */
    _prepare() {
        const { provider, tools } = this;
        // Skills and settings can change between turns, and with them the tools.
        const defsKey = JSON.stringify(tools.defs);
        if (defsKey !== this._defsKey) {
            provider.setTools?.(tools.defs);
            this._defsKey = defsKey;
        }
        // So can the system prompt.
        const system = this.system?.();
        if (system && system !== this._system) {
            provider.setSystem?.(system);
            this._system = system;
        }
    }

    /** Run one user turn to completion. @returns {Promise<{stop:string, detail?:string}>} */
    async send(text, signal, images = null) {
        this._prepare();
        await this._autoCompact(signal, false);
        if (signal?.aborted) return { stop: 'aborted' };
        this.provider.addUser(text, images || []);
        this._log('user', { text, ...(images?.length ? { images: images.map((i) => ({ mediaType: i.mediaType, bytes: Math.floor(i.data.length * 0.75) })) } : {}) });
        return this._run(signal);
    }

    /**
     * Ask the model again from where the history stands, adding nothing: after an
     * empty reply, an error, or a stop. The history then ends with a user message or
     * tool results, so the request is a valid one.
     */
    async retry(signal) {
        this._prepare();
        if (signal?.aborted) return { stop: 'aborted' };
        this._log('user', { retry: true });
        return this._run(signal);
    }

    /* One model step, with empty replies asked for again. */
    async _step(signal, index) {
        const { provider, on } = this;
        for (let attempt = 0; ; attempt++) {
            const started = Date.now();
            let text = '';
            let thinking = '';
            let usage = null;
            let firstMs = null;   // until the first token: the wait before streaming
            const first = () => { if (firstMs === null) firstMs = Date.now() - started; };
            const step = await provider.step({
                onText: (t) => { first(); text += t; on.text?.(t); },
                onThinking: (t) => { first(); thinking += t; on.thinking?.(t); },
                onUsage: (u) => { usage = u; this._noteUsage(u); },
                signal,
            });
            this._log('response', {
                step: index, stop: step.stop, detail: step.detail ?? null, text, thinking: thinking || undefined,
                toolCalls: step.toolCalls?.map((c) => ({ id: c.id, name: c.name, input: c.input, ...(c.error ? { error: c.error } : {}) })),
                usage, ms: Date.now() - started, firstMs,
            });
            if (step.stop !== 'empty' || attempt >= valueOf(this.emptyRetries) || signal?.aborted) {
                return step.stop === 'empty'
                    ? { ...step, detail: step.detail || `The model returned an empty response${attempt ? ` ${attempt + 1} times` : ''}.` }
                    : step;
            }
            on.retrying?.('The model returned an empty response; asking again.');
            await sleep(EMPTY_RETRY_MS * (attempt + 1), signal);
            if (signal?.aborted) return { stop: 'aborted' };
            on.stepStart?.();
        }
    }

    /** Stop one running tool call; the turn goes on, and the model is told. */
    cancelTool(id) {
        const ctl = this.calls.get(id);
        if (!ctl || ctl.signal.aborted) return false;
        ctl.abort();
        return true;
    }

    /** Ids of the tool calls running now. */
    runningCalls() { return [...this.calls.keys()]; }

    /* The most of one tool result the model gets: the setting, and never more
     * than a quarter of the context window (about 4 characters a token). */
    _outputCap() {
        const set = valueOf(this.toolOutputMax);
        const byWindow = Math.floor(this.context.limit(this.provider) * 4 * TOOL_OUTPUT_SHARE);
        return Math.min(Number.isFinite(set) && set > 0 ? set : Infinity, byWindow > 0 ? byWindow : Infinity);
    }

    /*
     * One tool call, with its own stop: the turn's signal stops it too. `run`,
     * if given, does the work instead of the tools (a resumed sub-agent; one that
     * returns null gets the "interrupted" result).
     */
    async _runCall(call, signal, run = null) {
        const { tools, on, provider } = this;
        if (signal?.aborted) return { id: call.id, content: 'Stopped by the user.', isError: true };
        const ctl = new AbortController();
        const out = {};
        const stop = () => ctl.abort();
        signal?.addEventListener('abort', stop, { once: true });
        this.calls.set(call.id, ctl);
        on.toolStart?.(call);
        const started = Date.now();
        let result;
        try {
            if (call.error) {
                result = { content: call.error, isError: true };
            } else {
                const ctx = {
                    signal: ctl.signal,
                    onOutput: (t) => on.toolOutput?.(call, t),
                    provider,   // Delegate forks it for a sub-agent
                    agent: this.name,
                    callId: call.id,
                    meta: this.meta,
                    tools,      // Delegate gives its sub-agent these, less ask_user
                    delegation: this.delegation,   // a sub-agent's depth, if it delegates in turn
                    out,        // the tool's report for the log: where it ran, the guest's health
                };
                const work = run ? run(call, ctx) : tools.run(call.name, call.input, ctx);
                // A stopped call answers at once, even if its tool doesn't watch the signal.
                const stopped = new Promise((resolve) => {
                    if (ctl.signal.aborted) resolve(null);
                    ctl.signal.addEventListener('abort', () => resolve(null), { once: true });
                });
                result = await Promise.race([
                    Promise.resolve(work).then(
                        // A runner may answer with plain text, as Delegate's does.
                        (r) => (typeof r === 'string' ? { content: r, isError: false } : r),
                        (e) => ({ content: run ? e.message : `Tool failed: ${e.message}`, isError: true }),
                    ),
                    stopped,
                ]);
                result ??= ctl.signal.aborted ? { content: 'Stopped by the user.', isError: true } : { content: INTERRUPTED, isError: true };
            }
        } finally {
            signal?.removeEventListener('abort', stop);
            this.calls.delete(call.id);
        }
        let content = String(result.content ?? '');
        const stoppedByUser = ctl.signal.aborted && !signal?.aborted;
        if (stoppedByUser) {
            content = `${content}${content ? '\n' : ''}[The user stopped this tool call; the rest of your work goes on. `
                + 'Don\'t simply run it again: consider why it was stopped.]';
        }
        const chars = content.length;
        const via = out.via ?? null;          // where it ran: vm, page, user or model (tools.js)
        const health = out.health ?? null;    // the guest's memory and load after a Bash call
        // The paths a bash call changed, when its shell can tell (bash.js); null: unknown.
        const written = Array.isArray(out.written) ? out.written : null;
        result = { content: limitToolOutput(content, this._outputCap()), isError: !!result.isError || ctl.signal.aborted };
        const ms = Date.now() - started;
        this._log('tool', {
            id: call.id, name: call.name, input: call.input, content: result.content, isError: result.isError, ms,
            chars, capped: result.content.length < chars, stopped: stoppedByUser, via, health,
            ...(written ? { written } : {}),
        });
        on.toolEnd?.(call, result, { ms, written });
        return { id: call.id, ...result };
    }

    /* All calls in a step run at once. They start in order, and a provider gets
     * one result per call, in order, even after a stop. Names are matched
     * loosely (Bash → bash, TodoWrite → todo_write), so the cards and the log show the tool that ran. */
    async _runCalls(calls, signal, run = null) {
        const resolved = calls.map((c) => ({ ...c, name: this.tools.resolve ? this.tools.resolve(c.name) : c.name }));
        return Promise.all(resolved.map((call) => this._runCall(call, signal, run)));
    }

    /**
     * Carry on a turn that was cut off (the page reloaded): the calls its history
     * left without results go to `run(call, ctx)`, which resolves to a result,
     * its text, or null for the "interrupted" result (with no `run`, the tools
     * run them again); `note` is added as a user message; then the model goes on.
     */
    async resumePending(signal, run = null, note = null) {
        this._prepare();
        const pending = this.provider.pendingCalls?.() ?? [];
        if (pending.length) this.provider.addToolResults(await this._runCalls(pending, signal, run));
        if (signal?.aborted) return { stop: 'aborted' };
        if (note) this.provider.addUser(note);
        this._log('user', { resumed: true, ...(note ? { text: note } : {}) });
        return this._run(signal);
    }

    /** Answer every call the history left open with `text`, without running anything. */
    closePending(text = INTERRUPTED) {
        const pending = this.provider.pendingCalls?.() ?? [];
        if (pending.length) this.provider.addToolResults(pending.map((c) => ({ id: c.id, content: text, isError: true })));
        return pending.length;
    }

    async _run(signal) {
        const { on } = this;
        let overflowRetried = false;
        let pauseRetried = false;
        let networkFails = 0;   // in a row: a request that gets through starts the count over
        for (let i = 0; i < valueOf(this.maxSteps); i++) {
            // A long turn can fill the context between its steps.
            if (i > 0) await this._autoCompact(signal, true);
            if (signal?.aborted) return { stop: 'aborted' };
            on.stepStart?.();
            const pausedBefore = pauses.total;
            let step;
            try {
                step = await this._step(signal, i);
                networkFails = 0;
            } catch (e) {
                if (signal?.aborted) return { stop: 'aborted' };
                // The browser stopped the page mid-request (a frozen tab, a sleeping
                // computer), and the connection didn't survive: ask once more.
                if (!pauseRetried && pauses.total > pausedBefore && !isContextOverflow(e)) {
                    pauseRetried = true;
                    on.retrying?.(`The page was paused while waiting for the model (${e.message}); asking again.`);
                    i--;
                    continue;
                }
                // No connection: wait and ask again, up to networkRetries times in a
                // row (0: for as long as it takes). Nothing of the failed request is
                // in the history, so the same one goes out.
                const maxNet = valueOf(this.networkRetries);
                if (isNetworkError(e) && Number.isInteger(maxNet) && maxNet > 0 && networkFails >= maxNet) {
                    this._log('error', { step: i, message: e.message, network: true, gaveUp: true, attempt: networkFails });
                    throw new Error(`Can't reach the model: gave up after ${maxNet} tries `
                        + `(${String(e.message).split('\n')[0].slice(0, 120)}).`);
                }
                if (isNetworkError(e)) {
                    const delayMs = networkRetryDelay(networkFails, this.networkRetryMs);
                    networkFails++;
                    this._log('error', { step: i, message: e.message, network: true, attempt: networkFails, retryInMs: delayMs });
                    const message = `Can't reach the model (${String(e.message).split('\n')[0].slice(0, 120)})`;
                    on.retrying?.(`${message}; trying again in ${Math.round(delayMs / 1000)} s.`,
                        { network: true, attempt: networkFails, delayMs, message });
                    await waitForNetwork(delayMs, signal);
                    if (signal?.aborted) return { stop: 'aborted' };
                    i--;
                    continue;
                }
                // The API said it doesn't fit: compact once and send it again.
                if (overflowRetried || !isContextOverflow(e)) {
                    this._log('error', { step: i, message: e.message });
                    throw e;
                }
                overflowRetried = true;
                const done = await this.compact({ signal, reason: 'overflow', midTurn: true });
                if (done?.aborted) return { stop: 'aborted' };
                if (!done) throw e;
                i--;
                continue;
            }
            if (step.stop !== 'tool_use') {
                // The model finished, but the user has said more meanwhile: go on.
                if (step.stop === 'end' && !signal?.aborted && this._inject(false)) continue;
                return step;
            }
            this.provider.addToolResults(await this._runCalls(step.toolCalls, signal));
            if (signal?.aborted) return { stop: 'aborted' };
            this._inject(true);
        }
        const max = valueOf(this.maxSteps);
        return { stop: 'max_steps', detail: `Stopped after ${max} steps.` };
    }
}
