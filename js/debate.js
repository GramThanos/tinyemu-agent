// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * debate.js — the debate tool's runner: agents that take turns on one topic.
 *
 * The main agent names two or more agents, each with a role, and the topic. They
 * speak round robin, in the order given, in the caller's environment. Each is a
 * fork of the caller's provider (its own conversation, kept across its turns) with
 * the caller's tools less ask_user and debate, then the debater mode's policy
 * (`toolsFor`: delegate is off as it ships), plus end_debate of its own, in a
 * shell of its own. In a
 * turn an agent works with its tools and ends with a statement. The others get
 * only that statement, the files it changed, how many commands it ran, and
 * whether it agreed to end: never its calls or their results.
 *
 * Consensus: an agent agrees by calling end_debate in its turn. A turn without the
 * call withdraws its agreement, and a turn that changed a file withdraws everyone
 * else's, since they haven't seen the change. The debate ends when every agent
 * agrees, or when its rounds run out. Changes are edit and write, and bash
 * commands that wrote outside /tmp where the shell can tell (bash.js: the Agent's
 * toolEnd `written`). In the VM a command that changes files can't be told from
 * one that only looks (running the tests), and counting every command would never
 * let a reviewer agree, so there bash doesn't count.
 *
 * The whole debate takes one place among the sub-agents' (`running`, shared with
 * createDelegate), lent to the debaters' own sub-agents while they wait for them.
 * Its state is plain JSON, handed to `save` before and after every turn, so a
 * reload can carry it on (`resume`).
 */

'use strict';

import {
    Agent, chainHooks, createSlots, EMPTY_RETRIES, ERROR_RETRY_MS, NETWORK_RETRIES, NETWORK_RETRY_MS, SUBAGENT_MAX_STEPS, toolArg,
    WRAP_UP_STEPS, WRAP_UP_TRIES,
} from './Agent.js';
import {
    ASK_TOOL, BASH_TOOL, DEBATE_MAX_AGENTS, DEBATE_MIN_AGENTS, DEBATE_TOOL, EDIT_TOOL, END_DEBATE_DEF, ToolError, WRITE_TOOL,
} from './tools.js';
import { SCRATCHPADS } from './GuestBridge.js';

/** Rounds a debate may take, unless Settings say otherwise (a round: every agent speaks once). */
export const DEBATE_MAX_ROUNDS = 6;
/* The most of one statement the other agents get. */
const STATEMENT_MAX = 20000;
const NAME = /^[\p{L}\p{N} _.'-]{1,40}$/u;

const valueOf = (v) => (typeof v === 'function' ? v() : v);
const isScratch = (p) => p === SCRATCHPADS || p.startsWith(`${SCRATCHPADS}/`);
const sleep = (ms, signal) => new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const listOf = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** Said to a debater resumed in the middle of its turn after the page reloaded. */
export const DEBATE_RESUME_NOTE = '[The page was reloaded during your turn, and your work was interrupted. Any tool call '
    + 'that was running did not finish (its result says so); check its effects before relying on them. Carry on with '
    + 'your turn, then end it with your statement for the others.]';

/* Why a debater is asked once more for its statement, by how its turn stopped. */
const NO_STATEMENT = {
    max_tokens: 'Your last response was cut off: it hit the output limit.',
    max_steps: 'You have used all the steps of this turn.',
    empty: 'Your last response was empty.',
    end: 'You ended your turn without a statement.',
};
const statementPrompt = (why) => `[${why} Stop working now and write your statement for the other agents, without calling `
    + 'any tools except end_debate if you agree to end: what you did and found, what you changed, and where you stand. It is '
    + 'all they see of your turn.]';

/**
 * A debate call's input, checked: { description, topic, agents: [{ name, role }],
 * maxRounds } (at most `limit` rounds). Throws a ToolError the model can act on.
 */
export function debateInput(input, limit = DEBATE_MAX_ROUNDS) {
    const topic = typeof input?.topic === 'string' ? input.topic.trim() : '';
    if (!topic) throw new ToolError('Give the "topic": what the agents are to settle or do.');
    const list = Array.isArray(input.agents) ? input.agents : [];
    if (list.length < DEBATE_MIN_AGENTS || list.length > DEBATE_MAX_AGENTS) {
        throw new ToolError(`A debate has ${DEBATE_MIN_AGENTS} to ${DEBATE_MAX_AGENTS} agents; "agents" has ${list.length}.`);
    }
    const agents = list.map((a, i) => {
        if (!a || typeof a !== 'object' || Array.isArray(a)) throw new ToolError(`agents[${i}] must be an object with a "name" and a "role".`);
        const name = typeof a.name === 'string' ? a.name.trim() : '';
        const role = typeof a.role === 'string' ? a.role.trim() : '';
        if (!NAME.test(name)) throw new ToolError(`agents[${i}].name must be 1 to 40 letters, digits, spaces, dots, dashes or underscores.`);
        if (!role) throw new ToolError(`agents[${i}] (${name}) needs a "role".`);
        return { name, role };
    });
    const seen = new Set();
    for (const a of agents) {
        const key = a.name.toLowerCase();
        if (seen.has(key)) throw new ToolError(`Two agents are called ${a.name}: give each a name of its own.`);
        seen.add(key);
    }
    const most = Number.isInteger(limit) && limit > 0 ? limit : DEBATE_MAX_ROUNDS;
    let maxRounds = most;
    if (input.max_rounds !== undefined) {
        if (!Number.isInteger(input.max_rounds) || input.max_rounds < 1) throw new ToolError('"max_rounds" must be a whole number, 1 or more.');
        maxRounds = Math.min(input.max_rounds, most);
    }
    const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim() : 'debate';
    return { description, topic, agents, maxRounds };
}

/** A debater's system prompt: the debater mode's (`base`), then who it is and who the others are. */
export function debaterPrompt(base, agents, i) {
    const me = agents[i];
    const others = agents.filter((_, j) => j !== i).map((a) => `- ${a.name}: ${a.role}`).join('\n');
    return `${base}\n\nYou are ${me.name} in this debate. Your role: ${me.role}\n\nThe other agents:\n${others}`;
}

/* A debater's shell: a name the tools accept, its own for this debate. */
const shellName = (n, i, name) => `debate-${n}-${i + 1}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16) || 'agent'}`;

/* What the others get of a turn. */
function entryText(e) {
    const statement = e.statement.length > STATEMENT_MAX
        ? `${e.statement.slice(0, STATEMENT_MAX)}\n[... ${(e.statement.length - STATEMENT_MAX).toLocaleString()} more characters of the statement left out]`
        : e.statement;
    const notes = [];
    if (e.files.length) notes.push(`changed ${e.files.join(', ')}`);
    if (e.commands) notes.push(`ran ${plural(e.commands, 'shell command')}`);
    notes.push(e.verdict ? `agreed to end the debate: ${e.verdict}` : 'did not agree to end the debate');
    const said = `${e.name} ${notes.join('; ')}`;
    return `── ${e.name}, round ${e.round} ──\n${statement}\n[${said}${/[.!?]$/.test(said) ? '' : '.'}]`;
}

/* The message that starts debater i's turn: the topic the first time, then what the others said since. */
function turnMessage(d, i) {
    const parts = [];
    const n = d.agents.length;
    if (!d.spoken[i]) {
        parts.push(`[Debate: ${d.description}]\n\nTopic:\n${d.topic}\n\nThe agents speak in turn: ${d.agents.map((a) => a.name).join(', then ')}; `
            + `at most ${plural(d.maxRounds, 'round')}. You are ${d.agents[i].name}.`);
    }
    if (d.inbox[i].length) parts.push(`${d.spoken[i] ? 'Since your last turn' : 'So far'}:\n\n${d.inbox[i].join('\n\n')}`);
    const agreed = d.agents.filter((_, j) => j !== i && d.votes[j]).map((a) => a.name);
    const waiting = d.agents.filter((_, j) => j !== i && !d.votes[j]).map((a) => a.name);
    let status = `[Round ${d.round} of ${d.maxRounds}: your turn.`;
    if (n > 1 && d.turns > 0) status += agreed.length ? ` Agreed to end: ${listOf(agreed)}.` : ' Nobody has agreed to end yet.';
    if (agreed.length && waiting.length) status += ` Not yet: ${listOf(waiting)}.`;
    status += ' Work with your tools as you need (change files with edit and write, so the others are told), then end your turn '
        + 'with your statement for the others; call end_debate in this turn if you agree the topic is settled.]';
    parts.push(status);
    return parts.join('\n\n');
}

/** The debate's result for the agent that started it. */
export function debateReport(d) {
    const n = d.agents.length;
    const agreed = d.agents.filter((_, j) => d.votes[j]).map((a) => a.name);
    const head = d.outcome === 'agreed'
        ? `The debate ended in agreement in round ${d.round} (${plural(d.turns, 'turn')}).`
        : (d.outcome === 'failed' ? `The debate stopped in round ${d.round} of ${d.maxRounds}, after ${plural(d.turns, 'turn')}. `
            : `The debate ended without agreement: its ${plural(d.maxRounds, 'round')} ran out (${plural(d.turns, 'turn')}). `)
            + (agreed.length ? `Agreed to end: ${listOf(agreed)}; not: ${listOf(d.agents.filter((_, j) => !d.votes[j]).map((a) => a.name))}.` : 'Nobody agreed to end.');
    const verdicts = d.agents.map((a, j) => `- ${a.name}: ${d.votes[j] || '(no verdict)'}`).join('\n');
    const files = d.changed.length ? d.changed.join('\n') : '(none with edit or write)';
    const last = d.agents.map((a, j) => `### ${a.name}\n${d.last[j] || '(it did not speak)'}`).join('\n\n');
    return `${head}\n\nVerdicts:\n${verdicts}\n\nFiles changed during the debate:\n${files}\n\nLast statements (${plural(n, 'agent')}):\n\n${last}`;
}

/**
 * The debate tool's runner, for createTools({ debate }). Options as createDelegate's
 * (Agent.js; `tools` when the caller passes none), and: `system(ctx, meta)` a debater's prompt before its part (the
 * debater mode's), `maxRounds` the most rounds a debate may take (a number or a
 * function), `running` the places it shares with sub-agents, `save(state, ctx)`
 * gets the debate's state (plain JSON) before and after every turn, and null at
 * its end. `view(info)` is told about each debater as it joins:
 * { index, name, role, description, parent, callId, shell, resume }, and may
 * return { hooks, meta, log(entry), attach(agent), turn(text), done(status, text),
 * state } where `state` (plain JSON) comes back as `resume` after a reload.
 *
 * The returned function has `resume(input, ctx, { state, providers })`: carry on
 * the debate a reload cut off, from its saved state and each debater's provider
 * (its history imported; null for one that hasn't spoken).
 */
export function createDebate({
    tools = null, system = () => '', maxSteps = SUBAGENT_MAX_STEPS, maxRounds = DEBATE_MAX_ROUNDS, running = null, maxConcurrent = 0,
    on = {}, context = {}, log = null, emptyRetries = EMPTY_RETRIES, toolOutputMax = null, view = null, save = null,
    networkRetryMs = NETWORK_RETRY_MS, networkRetries = NETWORK_RETRIES, toolsFor = null,
}) {
    running ??= createSlots(maxConcurrent);
    let count = 0;
    const run = async (input, ctx = {}, resume = null) => {
        const { provider, signal, onOutput, agent: parent, callId, meta, delegation: up = null } = ctx;
        const callerTools = ctx.tools ?? tools;
        if (up) throw new Error('Only the main agent can start a debate.');
        const x = resume?.state ? null : debateInput(input, valueOf(maxRounds));
        if (!resume && !provider?.fork) throw new Error('This model connection cannot start a debate.');
        if (!callerTools?.without) throw new Error('A debate needs the caller\'s tools.');
        let lineStart = true;
        const out = (t) => { if (t) { lineStart = t.endsWith('\n'); onOutput?.(t); } };
        const line = (t) => out(`${lineStart ? '' : '\n'}${t}\n`);
        const keep = (d) => { try { save?.(d ? structuredClone(d) : null, ctx); } catch { /* the page's store never fails the call */ } };

        let d;
        if (resume?.state) {
            d = resume.state;
        } else {
            const n = ++count;
            d = {
                v: 1, ...x, round: 1, next: 0, speaking: null, turns: 0, outcome: null,
                agents: x.agents.map((a, i) => ({ ...a, shell: shellName(n, i, a.name), view: null })),
                spoken: x.agents.map(() => false), votes: x.agents.map(() => null), inbox: x.agents.map(() => []),
                last: x.agents.map(() => ''), changed: [],
            };
        }
        const n = d.agents.length;
        // The debate holds one place; its debaters lend it to sub-agents they wait for.
        const mine = { depth: 1, held: false, lent: 0, over: false, signal };
        if (!running.tryAcquire()) {
            line('… waiting: as many sub-agents as Settings allow are running');
            await running.acquire(signal);
        }
        mine.held = true;
        const debaters = [];
        let status = 'failed';
        let failure = '';
        try {
            // The caller's tools, in each debater's own shell; never ask_user or another debate.
            const base = callerTools.without(ASK_TOOL, DEBATE_TOOL);
            const make = (i) => {
                const a = d.agents[i];
                // The view first: its `meta` (the page's chat for it) goes to the prompt.
                const v = view?.({
                    index: i, name: a.name, role: a.role, description: d.description, parent: meta ?? null,
                    callId: callId ?? null, shell: a.shell, resume: a.view ?? null,
                }) || {};
                if (v.state !== undefined) a.view = v.state;
                const baseSystem = valueOf(typeof system === 'function' ? system(ctx, v.meta ?? null) : system) || '';
                const prompt = debaterPrompt(baseSystem, d.agents, i);
                const inShell = base.forShell(a.shell);
                const policied = toolsFor ? toolsFor(inShell, ctx) : inShell;
                const me = { turn: null, report: '', earlier: '' };
                const tools = policied.withOwn([{
                    def: END_DEBATE_DEF,
                    run({ verdict }) {
                        const text = String(verdict).trim();
                        if (!text) throw new ToolError('Give the "verdict": what was settled.');
                        if (me.turn) me.turn.verdict = text;
                        return 'Recorded: you agree to end the debate. It ends once every agent agrees and nobody changes a file after; '
                            + 'if someone does, you will be asked again. End your turn now with a short statement.';
                    },
                }]);
                const given = resume?.providers?.[i] ?? null;
                if (resume && !given) {
                    // Its conversation wasn't kept: it starts again from the topic.
                    if (d.speaking === i) d.speaking = null;
                    d.spoken[i] = false;
                }
                if (!given && !provider?.fork) throw new Error('This model connection cannot start a debate.');
                const p = given ?? provider.fork({ system: prompt, tools: tools.defs });
                const own = {
                    stepStart() { if (me.report.trim()) me.earlier = me.report; me.report = ''; if (!lineStart) out('\n'); },
                    text(t) { me.report += t; out(t); },
                    toolStart(call) { line(`▸ ${call.name} ${toolArg(call)}`); },
                    toolEnd(call, result, stats) {
                        if (result.isError) line(`  ✗ ${call.name}: ${result.content.split('\n')[0].slice(0, 200)}`);
                        // A debater's own scratchpad folder is its own: writing there changes nothing the others see.
                        const changed = (path) => { if (!isScratch(path) && !me.turn.files.includes(path)) me.turn.files.push(path); };
                        if (!me.turn) { /* between turns: nothing to tell */ } else if (call.name === BASH_TOOL) {
                            me.turn.commands++;
                            // bash.js says what a command wrote, even one that failed; the VM can't.
                            if (stats?.written?.length) for (const p of stats.written) changed(p);
                        } else if (!result.isError && (call.name === EDIT_TOOL || call.name === WRITE_TOOL) && typeof call.input?.path === 'string') {
                            changed(call.input.path.startsWith('/') ? call.input.path : `${tools.cwd}/${call.input.path}`);
                        }
                        on.toolEnd?.(call, result, stats, ctx);
                    },
                    usage: (u, kind) => on.usage?.(u, kind, ctx),
                    retrying(why) { line(`  ↻ ${why}`); },
                    compacted(c) {
                        line(`⟲ ${a.name} ${c.method === 'trim' ? 'trimmed' : 'compacted'} its context: ${c.before.toLocaleString()} → ~${c.after.toLocaleString()} tokens`);
                        on.compacted?.(c, ctx);
                    },
                    contextEdited(c) {
                        line(`⟲ ${a.name} cleared ${plural(c.cleared, 'old tool result')}: ${c.before.toLocaleString()} → ~${c.after.toLocaleString()} tokens`);
                        on.contextEdited?.(c, ctx);
                    },
                    compactFailed(e) { line(`  ✗ ${a.name}'s compaction failed: ${e.message}`); },
                };
                const agent = new Agent({
                    name: `debater ${a.name}`, provider: p, tools, maxSteps, emptyRetries, context,
                    task: `The debate's topic:\n${d.topic}`, meta: v.meta ?? null, delegation: mine, toolOutputMax,
                    networkRetryMs, networkRetries,
                    log: (entry) => { log?.(entry, ctx); try { v.log?.(entry); } catch { /* never stops it */ } },
                    on: chainHooks(own, v.hooks),
                });
                v.attach?.(agent);
                if (!given) {
                    agent._log('start', { parent: parent ?? null, callId: callId ?? null, description: `${d.description}: ${a.name}`, system: prompt, tools: tools.defs.map((x) => x.name), shell: a.shell });
                } else {
                    agent._log('start', { resumed: true, parent: parent ?? null, callId: callId ?? null, description: `${d.description}: ${a.name}` });
                }
                return { agent, provider: p, view: v, me };
            };
            for (let i = 0; i < n; i++) debaters.push(make(i));
            keep(d);

            // One turn of debater i: its statement, files changed, commands run, and verdict.
            const takeTurn = async (i) => {
                const { agent, provider: p, view: v, me } = debaters[i];
                const a = d.agents[i];
                me.turn = { files: [], commands: 0, verdict: null };
                me.report = '';
                me.earlier = '';
                line(`${d.turns ? '\n' : ''}── ${a.name} · round ${d.round} of ${d.maxRounds} ──`);
                const attempt = async (work) => {
                    try {
                        return await work();
                    } catch (e) {
                        if (signal?.aborted) return { stop: 'aborted' };
                        line(`  ✗ ${String(e.message).split('\n')[0].slice(0, 200)}; asking again`);
                        await sleep(ERROR_RETRY_MS, signal);
                        if (signal?.aborted) return { stop: 'aborted' };
                        try { return await agent.retry(signal); } catch (e2) { return { stop: 'error', detail: e2.message }; }
                    }
                };
                let r;
                if (d.speaking === i) {
                    // Cut off by a reload in this turn: it may have finished just before.
                    const last = p.transcript?.().at(-1);
                    if (!p.pendingCalls?.().length && last?.role === 'assistant' && last.text?.trim()) {
                        me.report = last.text;
                        r = { stop: 'end' };
                    } else {
                        r = await attempt(() => agent.resumePending(signal, () => null, DEBATE_RESUME_NOTE));
                    }
                } else {
                    const text = turnMessage(d, i);
                    d.inbox[i] = [];
                    d.speaking = i;
                    keep(d);
                    try { v.turn?.(text); } catch { /* the view never fails the turn */ }
                    r = await attempt(() => agent.send(text, signal));
                }
                for (let tries = 0; tries < WRAP_UP_TRIES && !signal?.aborted; tries++) {
                    const why = NO_STATEMENT[r.stop];
                    if (!why || (r.stop === 'end' && me.report.trim())) break;
                    line(`  ↻ asking ${a.name} for its statement: ${why}`);
                    const steps = agent.maxSteps;
                    agent.maxSteps = WRAP_UP_STEPS;
                    try { r = await attempt(() => agent.send(statementPrompt(why), signal)); } finally { agent.maxSteps = steps; }
                }
                if (r.stop === 'aborted' || signal?.aborted) throw Object.assign(new Error('Stopped by the user.'), { stopped: true });
                const statement = me.report.trim() || me.earlier.trim();
                if (r.stop === 'error' && !statement) throw new Error(`${a.name} failed in round ${d.round}: ${r.detail || 'an error'}`);
                const turn = me.turn;
                me.turn = null;
                const entry = {
                    name: a.name, round: d.round, statement: statement || '(no statement)', files: turn.files,
                    commands: turn.commands, verdict: turn.verdict,
                };
                d.spoken[i] = true;
                d.speaking = null;
                d.turns++;
                d.last[i] = entry.statement;
                d.votes[i] = turn.verdict;
                // Nobody else has seen these changes: their agreement is withdrawn.
                if (turn.files.length) for (let j = 0; j < n; j++) if (j !== i) d.votes[j] = null;
                for (const f of turn.files) if (!d.changed.includes(f)) d.changed.push(f);
                const text = entryText(entry);
                for (let j = 0; j < n; j++) if (j !== i) d.inbox[j].push(text);
                line(turn.verdict ? `✓ ${a.name} agrees to end: ${turn.verdict.split('\n')[0].slice(0, 200)}`
                    : `· ${a.name} does not agree to end yet`);
            };

            while (d.round <= d.maxRounds) {
                await takeTurn(d.next);
                if (d.votes.every(Boolean)) { d.outcome = 'agreed'; break; }
                d.next = (d.next + 1) % n;
                if (d.next === 0) {
                    if (d.round === d.maxRounds) { d.outcome = 'rounds'; break; }
                    d.round++;
                }
                keep(d);
            }
            d.outcome ??= 'rounds';
            status = 'done';
            return debateReport(d);
        } catch (e) {
            if (e.stopped || signal?.aborted) status = 'stopped';
            failure = e.message;
            // What it got to, so the caller can use it.
            if (!e.stopped && d.turns) throw new Error(`${e.message}\n\nThe debate so far:\n\n${debateReport({ ...d, outcome: 'failed' })}`);
            throw e;
        } finally {
            mine.over = true;
            if (mine.held) { mine.held = false; running.release(); }
            for (let i = 0; i < debaters.length; i++) {
                try { debaters[i].view.done?.(status, status === 'done' ? d.last[i] : failure); } catch { /* never fails the call */ }
            }
            // Finished or failed: nothing to resume. Stopped by a reload never gets here.
            keep(null);
        }
    };
    const debate = (input, ctx) => run(input, ctx);
    debate.resume = (input, ctx, state) => run(input, ctx, state);
    return debate;
}
