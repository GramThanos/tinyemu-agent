// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * context.js — context engineering: the strategies the agent can use to keep the
 * model's context useful as a conversation grows, their settings, and presets.
 *
 * The strategies follow the usual four groups (LangChain, "Context engineering
 * for agents"; Anthropic, "Effective context engineering for AI agents"):
 *   write     keep things outside the window: a scratchpad per chat (the
 *             scratchpad tool), and a project memory file the agent may update;
 *   select    bring the right things in: the memory file in every system prompt,
 *             the first request carried word for word, the scratchpad and the to-do
 *             list carried through every compaction;
 *   compress  keep only what's needed: clearing old tool results (observation
 *             masking), summarizing (compaction, optionally keeping the latest
 *             turns as they were), or trimming old turns (a sliding window);
 *   isolate   split the work: sub-agents (delegate), each in a context of its own.
 * Agent.js does the work at its checks (before a message and between steps);
 * this file holds what doesn't depend on the loop or the page.
 */

'use strict';

import { ASK_TOOL, DEBATE_TOOL, DELEGATE_TOOL, END_DEBATE_TOOL, formatTodos, SCRATCHPAD_TOOL, TODO_READ, TODO_WRITE } from './tools.js';
import { SKILL_TOOL } from './skills.js';

export const COMPACT_METHODS = ['summarize', 'trim'];
export const CONTEXT_LEVELS = [30, 40, 50, 60, 70, 80, 90, 95];   // % of the window

/* Tools whose results are never cleared: the user's answers, plans, skills'
 * instructions and sub-agents' reports are short and stay relevant. */
export const KEEP_RESULTS_OF = [ASK_TOOL, TODO_WRITE, TODO_READ, SKILL_TOOL, DELEGATE_TOOL, DEBATE_TOOL, END_DEBATE_TOOL, SCRATCHPAD_TOOL];

export const MEMORY_PATH = '/workspace/AGENTS.md';
export const MEMORY_MAX = 20000;      // characters of the memory file put in the prompt

/* Number settings: [default, min, max]. */
export const CONTEXT_LIMITS = {
    compactKeepTurns: [0, 0, 20],     // latest turns a summary keeps as they were
    trimKeepTurns: [4, 1, 50],        // latest turns a trim keeps
    clearKeep: [3, 0, 100],           // latest tool results never cleared
    clearMinChars: [1000, 0, 1000000],   // results shorter than this aren't worth clearing
};

/* The settings of context engineering, as Settings keeps them. */
export const CONTEXT_DEFAULTS = {
    compactAuto: true,          // compress when the context is full...
    compactAt: 80,              // ...at this % of the window less a reply's room
    compactMethod: 'summarize', // ...by summarizing or trimming
    compactPrompt: null,        // the summarizer's prompt; null: COMPACT_PROMPT
    keepFirst: false,           // carry the user's first request word for word
    clearResults: false,        // clear old tool results...
    clearAt: 60,                // ...at this % of the window
    scratchpad: false,          // offer the scratchpad tool
    carryNotes: true,           // carry the scratchpad and the to-do list through compactions
    memory: false,              // put the project's memory file in the system prompt...
    memoryPath: MEMORY_PATH,
    memoryWrite: true,          // ...and ask the agent to keep it up to date
    ...Object.fromEntries(Object.entries(CONTEXT_LIMITS).map(([k, [d]]) => [k, d])),
};

/* Ready-made combinations; anything else shows as Custom. Each names only the
 * keys it sets, and a preset is applied over the defaults. */
export const CONTEXT_PRESETS = [
    { id: 'balanced', name: 'Balanced', description: 'The default: summarize the conversation when it reaches 80% of the window. Nothing else.', values: {} },
    {
        id: 'long',
        name: 'Long tasks',
        description: 'For work that runs for hours: old tool output is cleared from 50%, a summary at 90% keeps the latest two exchanges and the first request, and the agent gets a scratchpad that survives every summary.',
        values: { clearResults: true, clearAt: 50, clearKeep: 5, compactAt: 90, compactKeepTurns: 2, keepFirst: true, scratchpad: true },
    },
    {
        id: 'small',
        name: 'Small window',
        description: 'For in-browser and local models with a few thousand tokens: old tool output goes from 40%, and at 70% the oldest exchanges are dropped instead of summarized, which costs no extra request.',
        values: { clearResults: true, clearAt: 40, clearKeep: 2, clearMinChars: 400, compactAt: 70, compactMethod: 'trim', trimKeepTurns: 2, keepFirst: true },
    },
    {
        id: 'memory',
        name: 'Project memory',
        description: 'Balanced, plus a memory file in the project (AGENTS.md in the workspace) that every chat reads and the agent keeps up to date, and a scratchpad.',
        values: { memory: true, scratchpad: true, keepFirst: true },
    },
    {
        id: 'manual',
        name: 'Manual',
        description: 'Nothing happens by itself: compact from the context meter when you choose to.',
        values: { compactAuto: false },
    },
];

const sameValue = (a, b) => (a ?? null) === (b ?? null);
/* What the user wrote is theirs: a preset leaves the summarizer's prompt and the
 * memory file's path alone. */
const PRESET_KEYS = Object.keys(CONTEXT_DEFAULTS).filter((k) => k !== 'compactPrompt' && k !== 'memoryPath');

/** The preset these settings are, or null (Custom). */
export function presetOf(s) {
    return CONTEXT_PRESETS.find((p) => PRESET_KEYS
        .every((k) => sameValue(s[k], k in p.values ? p.values[k] : CONTEXT_DEFAULTS[k]))) || null;
}

/** The settings a preset sets: every other context setting too, so nothing of another stays. */
export function presetValues(id) {
    const p = CONTEXT_PRESETS.find((x) => x.id === id);
    return p ? Object.fromEntries(PRESET_KEYS.map((k) => [k, k in p.values ? p.values[k] : CONTEXT_DEFAULTS[k]])) : null;
}

/** Saved context settings made valid: anything wrong takes its default. */
export function normalizeContext(s) {
    const out = {};
    const d = CONTEXT_DEFAULTS;
    for (const k of ['compactAuto', 'keepFirst', 'clearResults', 'scratchpad', 'carryNotes', 'memory', 'memoryWrite']) {
        out[k] = typeof s[k] === 'boolean' ? s[k] : d[k];
    }
    out.compactAt = CONTEXT_LEVELS.includes(s.compactAt) ? s.compactAt : d.compactAt;
    out.clearAt = CONTEXT_LEVELS.includes(s.clearAt) ? s.clearAt : d.clearAt;
    out.compactMethod = COMPACT_METHODS.includes(s.compactMethod) ? s.compactMethod : d.compactMethod;
    out.compactPrompt = typeof s.compactPrompt === 'string' && s.compactPrompt.trim() ? s.compactPrompt : null;
    out.memoryPath = memoryPathOk(s.memoryPath) ? s.memoryPath : d.memoryPath;
    for (const [k, [def, min, max]] of Object.entries(CONTEXT_LIMITS)) {
        out[k] = Number.isInteger(s[k]) && s[k] >= min && s[k] <= max ? s[k] : def;
    }
    return out;
}

/** A memory file's path: absolute, under /workspace, no `..`. */
export function memoryPathOk(p) {
    return typeof p === 'string' && /^\/workspace\/[^\0]+$/.test(p) && !p.split('/').includes('..') && !p.endsWith('/');
}

/**
 * The Agent's context options from settings (`s` read at each check): what
 * contextOptions in the page adds to auto, threshold and limit. `notes(meta)`
 * gives the agent's { scratchpad, todos }, to carry.
 */
export function contextStrategies(s, notes = () => null) {
    return {
        method: () => s().compactMethod,
        keepTurns: () => s().compactKeepTurns,
        trimKeep: () => s().trimKeepTurns,
        prompt: () => s().compactPrompt,
        keepFirst: () => s().keepFirst,
        clearing: () => (s().clearResults
            ? { threshold: s().clearAt / 100, keep: s().clearKeep, minChars: s().clearMinChars, exclude: KEEP_RESULTS_OF }
            : null),
        carry: (meta) => (s().carryNotes ? carriedNotes(notes(meta)) : null),
    };
}

/** What goes through a compaction of the page's notes for one agent. */
export function carriedNotes(n) {
    if (!n) return null;
    const parts = [];
    if (typeof n.scratchpad === 'string' && n.scratchpad.trim()) {
        parts.push(`[Your scratchpad (the ${SCRATCHPAD_TOOL} tool), as you left it:]\n${n.scratchpad.trim()}`);
    }
    if (Array.isArray(n.todos) && n.todos.length) parts.push(`[Your to-do list:]\n${formatTodos(n.todos)}`);
    return parts.length ? parts.join('\n\n') : null;
}

/** The part of the system prompt the memory file gives. `text` null: no file yet;
 * undefined: not read yet. */
export function memoryPrompt(text, path, writable) {
    const body = typeof text === 'string' && text.trim()
        ? (text.length > MEMORY_MAX ? `${text.slice(0, MEMORY_MAX)}\n[… cut: the file is longer than ${MEMORY_MAX} characters]` : text.trim())
        : null;
    return '\n\n# Project memory\n'
        + `The file ${path} is this project's memory: it is read into these instructions at every message of every chat in the project. `
        + (writable
            ? 'Keep it up to date with your edit and write tools: durable facts about the project (how to build and test it, '
                + 'where things are, conventions, the user\'s preferences and decisions), not a log of this conversation. Keep it short and correct; remove what is no longer true.'
            : 'Treat it as the user\'s instructions for this project; don\'t change it unless asked.')
        + (body ? `\n\n<project-memory path="${path}">\n${body}\n</project-memory>`
            : text === undefined ? '\n\nRead it with your read tool before you start.' : '\n\nIt doesn\'t exist yet.');
}
