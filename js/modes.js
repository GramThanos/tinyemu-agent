// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * modes.js — the agent's modes: each a system prompt and a choice of tools.
 *
 * A chat works in one mode (c.mode), picked next to its message box; sub-agents
 * work in the sub-agent one, a debate's agents in the debater one. Four are built
 * in and can be edited (and reset):
 *   build      does the work: reads, changes and runs things (the default);
 *   plan       looks and plans, changes nothing: edit, write, delegate and debate are off;
 *   sub-agent  what delegate's sub-agents get; hidden from the picker, and
 *              delegate and ask_user off (ask_user and debate the page never gives them);
 *   debater    what a debate's agents get (js/debate.js); hidden, delegate and
 *              ask_user off (ask_user and debate never given), end_debate always theirs.
 * The user can add more. A mode is
 *   { id, name, description, prompt, hidden, sub, debater, tools: { [tool]: 'on'|'off' }, known, builtin }
 * where `prompt` is a template ({{VAR_...}}, see Agent.js renderPrompt), `hidden`
 * keeps it out of the picker, `sub` and `debater` mark the ones sub-agents and
 * debaters use, and `tools` overrides the Tools settings for that mode (a tool not
 * named follows them). `known` is the tools there were when it was last saved: a
 * built-in mode saved before a tool existed gets the built-in choice for it.
 *
 * Kept in localStorage as the list of modes, built-in ones included as edited (a
 * built-in prompt only if edited, so an unedited one follows the release); a
 * built-in one missing from the list is its default. Before modes, Settings had one
 * edited system prompt: the first load makes it the build mode's.
 */

'use strict';

import { ALL_TOOL_NAMES, DEBATE_TOOL, DELEGATE_TOOL, ASK_TOOL, EDIT_TOOL, WRITE_TOOL, resolveToolName } from './tools.js';

export const MODES_KEY = 'tinyemu-agent-modes';
export const DEFAULT_MODE = 'build';
export const SUB_MODE = 'sub-agent';
export const DEBATER_MODE = 'debater';

/* What every built-in prompt starts with: who the agent is, on which model, where. */
const BASE = 'You are TinyEMU, an AI agent running on {{VAR_MODEL_NAME}} (model id {{VAR_MODEL_ID}}). '
    + 'You have access to a sandbox ({{VAR_ARCH}}, {{VAR_OS_NAME}}), a bit slow and without internet access (no need to install anything). '
    + 'You work under the `/workspace` folder, which every agent of the project shares. '
    + 'Your own scratchpad folder is `{{VAR_SCRATCHPAD_DIR}}`: for temporary files only you use (drafts, logs, intermediate results); it is deleted with your chat, so put anything to keep in `/workspace`, and leave the other folders under `/scratchpads` alone. '
    + 'Keep a to-do list (todo_write) for work of several steps, so the user can follow it.';

export const BUILD_PROMPT = `${BASE}

You are in {{VAR_MODE}} mode: do what the user asks, end to end. Read before you change things, make the changes, and check them (build, run, test) when you can. Feel free to delegate independent pieces of work to sub-agents and orchestrate them.`;

export const PLAN_PROMPT = `${BASE}

You are in {{VAR_MODE}} mode: investigate and plan, but change nothing. Read files, search, and run commands that only look (listing, reading, running the tests is fine; installing, writing, moving or deleting is not). Ask the user when a decision is theirs. End with a plan: the steps in order, the files each one touches, and how to check the result. The user switches to another mode to carry it out.`;

export const SUB_PROMPT = `${BASE}

You are a sub-agent: another agent gave you this task through its delegate tool, and the user is not reading along. Do the task, then end with a report for that agent: what you did, what you found, the paths of anything you created or changed, and anything that failed or is left undone. Your final message is the only thing it receives, so put everything it needs there.`;

export const DEBATER_PROMPT = `${BASE}

You are one of the agents in a debate, which another agent started with its debate tool; the user is not reading along. The agents take turns, round robin. In your turn, work with your tools as you need (read, run, test, and change files under /workspace with edit and write), then end the turn with a statement for the others. They see only your statements and the files you changed, never your tool calls or their results; changes made with edit and write are always reported, so make them that way. Say in your statement what you did, what you found, and where you stand. Argue from evidence (what you read, ran or tested), concede a point only when it is shown, and say plainly what you still disagree with. When you agree that the topic is settled, call end_debate with your verdict in that turn. The debate ends once every agent agrees and nobody changed a file after: if someone does, you will be asked again.`;

export const BUILTIN_MODES = [
    { id: 'build', name: 'Build', description: 'Does the work: reads, changes and runs things.', prompt: BUILD_PROMPT, hidden: false, sub: false, tools: {} },
    { id: 'plan', name: 'Plan', description: 'Looks around and writes a plan; changes nothing.', prompt: PLAN_PROMPT, hidden: false, sub: false,
        tools: { [EDIT_TOOL]: 'off', [WRITE_TOOL]: 'off', [DELEGATE_TOOL]: 'off', [DEBATE_TOOL]: 'off' } },
    { id: SUB_MODE, name: 'Sub-agent', description: 'What sub-agents work in (delegate).', prompt: SUB_PROMPT, hidden: true, sub: true,
        tools: { [DELEGATE_TOOL]: 'off', [ASK_TOOL]: 'off' } },
    { id: DEBATER_MODE, name: 'Debater', description: 'What a debate\'s agents work in (debate).', prompt: DEBATER_PROMPT, hidden: true, sub: false,
        debater: true, tools: { [DELEGATE_TOOL]: 'off', [ASK_TOOL]: 'off' } },
].map((m) => ({ ...m, builtin: true }));

const OVERRIDES = new Set(['on', 'off']);
const builtinOf = (id) => BUILTIN_MODES.find((m) => m.id === id) || null;

/* A short hash of a text (cyrb53), to recognise the prompts below without keeping them. */
function textHash(s) {
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        h1 = Math.imul(h1 ^ c, 2654435761);
        h2 = Math.imul(h2 ^ c, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/* The built-in prompts earlier releases shipped, by hash. Those saved every built-in
 * mode's prompt, edited or not: one of these was never edited, so it loads as today's.
 * Since then an unedited prompt isn't saved (ModeStore.save), so this list stays as it is. */
const PAST_PROMPTS = {
    build: ['2rnwvn5wf7', '2a3sxelep62'],
    plan: ['3orc7y74jv', 'lhq85dccu8'],
    [SUB_MODE]: ['1o4jii756vi', '175ejma2kcn'],
    [DEBATER_MODE]: ['phb5w1u3lj'],
};
const shippedBefore = (id, prompt) => typeof prompt === 'string' && !!PAST_PROMPTS[id]?.includes(textHash(prompt));

/** A mode record as kept: known fields only, a built-in one's defaults filled in. */
export function modeShape(m) {
    if (!m || typeof m !== 'object') return null;
    const base = builtinOf(m.id);
    const id = typeof m.id === 'string' && /^[\w-]{1,40}$/.test(m.id) ? m.id : null;
    if (!id) return null;
    const str = (v, d) => (typeof v === 'string' && v.trim() ? v : d);
    const tools = {};
    for (const [k, v] of Object.entries(m.tools && typeof m.tools === 'object' ? m.tools : base?.tools || {})) {
        // Names from before snake_case (Edit, Delegate) are kept under the new ones.
        if (OVERRIDES.has(v)) tools[resolveToolName(k)] = v;
    }
    // A built-in mode saved before a tool existed: that tool as it ships (Plan's debate off).
    // A record without `known` was saved before there was one: it knew the tools before debate.
    if (base && m.tools && typeof m.tools === 'object') {
        const known = Array.isArray(m.known) ? m.known : ALL_TOOL_NAMES.filter((n) => n !== DEBATE_TOOL);
        for (const [k, v] of Object.entries(base.tools)) if (!known.includes(k) && !(k in tools)) tools[k] = v;
    }
    return {
        id,
        name: str(m.name, base?.name || id).trim().slice(0, 40),
        description: typeof m.description === 'string' ? m.description.slice(0, 200) : base?.description || '',
        prompt: base && shippedBefore(id, m.prompt) ? base.prompt : str(m.prompt, base?.prompt || BUILD_PROMPT),
        hidden: typeof m.hidden === 'boolean' ? m.hidden : !!base?.hidden,
        // The sub-agent and debater modes are the built-in ones; others can't take their place.
        sub: !!base?.sub,
        debater: !!base?.debater,
        tools,
        known: [...ALL_TOOL_NAMES],
        builtin: !!base,
    };
}

/** A new mode's id from its name: lower case, unique among `modes`. */
export function newModeId(name, modes) {
    const stem = String(name || 'mode').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'mode';
    let id = stem;
    for (let n = 2; modes.some((m) => m.id === id); n++) id = `${stem}-${n}`;
    return id;
}

/* True if a built-in mode is as it ships (nothing to reset). */
export function isDefault(m) {
    const b = builtinOf(m.id);
    if (!b) return false;
    return m.name === b.name && m.description === b.description && m.prompt === b.prompt && m.hidden === b.hidden
        && JSON.stringify(sortKeys(m.tools)) === JSON.stringify(sortKeys(b.tools));
}
const sortKeys = (o) => Object.fromEntries(Object.entries(o || {}).sort(([a], [b]) => a.localeCompare(b)));
export const defaultOf = (id) => (builtinOf(id) ? modeShape(builtinOf(id)) : null);

/**
 * One mode's choice for a tool: true (on), false (off) or undefined (the Tools
 * settings decide). For tools.withPolicy.
 */
export function modePolicy(mode, name) {
    const v = mode?.tools?.[name];
    return v === 'on' ? true : v === 'off' ? false : undefined;
}

/* The page's localStorage, or null: with storage blocked (all cookies blocked, some
 * private modes), merely reading `localStorage` throws. */
function pageStorage() {
    try { return globalThis.localStorage ?? null; } catch { return null; }
}

export class ModeStore {
    constructor({ storage = pageStorage() } = {}) { this.storage = storage; }

    /**
     * The modes: built-in ones first, in their order, then the user's.
     * @param {{ systemPrompt?: string|null }} legacy  the edited prompt from before modes
     * @returns {{ modes: object[], migrated: boolean }}
     */
    load(legacy = {}) {
        let list = null;
        try { list = JSON.parse(this.storage?.getItem(MODES_KEY)); } catch { /* none */ }
        let migrated = false;
        if (!Array.isArray(list)) {
            list = [];
            if (typeof legacy.systemPrompt === 'string' && legacy.systemPrompt.trim()) {
                list.push({ ...BUILTIN_MODES[0], prompt: legacy.systemPrompt });
                migrated = true;
            }
        }
        const kept = list.map(modeShape).filter(Boolean);
        const seen = new Set();
        const modes = [];
        for (const b of BUILTIN_MODES) {
            modes.push(kept.find((m) => m.id === b.id) || modeShape(b));
            seen.add(b.id);
        }
        for (const m of kept) if (!seen.has(m.id)) { modes.push(m); seen.add(m.id); }
        return { modes, migrated };
    }

    /* A built-in mode's prompt is saved only if edited, so an unedited one follows
     * the release: a later release's prompt reaches it. */
    save(modes) {
        const kept = modes.map(modeShape).filter(Boolean).map((m) => {
            if (!m.builtin || m.prompt !== builtinOf(m.id).prompt) return m;
            const { prompt, ...rest } = m;
            return rest;
        });
        try { this.storage?.setItem(MODES_KEY, JSON.stringify(kept)); return true; } catch { return false; }
    }

    clear() { try { this.storage?.removeItem(MODES_KEY); } catch { /* nothing saved */ } }
}
