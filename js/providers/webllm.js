// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * webllm.js — a model that runs entirely in the browser on WebGPU (WebLLM). No key
 * and no server; the weights download once and are cached by the browser.
 */

'use strict';

import { parseToolCalls, stripThinking, toolPrompt, VisibleTextFilter } from './toolProtocol.js';
import * as history from './history.js';

/* Tool results are a user message of <tool_response> blocks, answering the calls of
 * the reply before in order; for editing the history by turns (./history.js). */
const isResults = (m) => m.role === 'user' && m.content.startsWith('<tool_response');
const RESPONSE = /(<tool_response[^>]*>\n)([\s\S]*?)(\n<\/tool_response>)/g;
const TURNS = {
    start: 1,
    isTurnStart: (m) => m.role === 'user' && !isResults(m),
    calls: (m) => (m.role === 'assistant' ? parseToolCalls(m.content).calls.map((c) => ({ id: null, name: c.name || '' })) : []),
    results(m) {
        if (!isResults(m)) return [];
        const parts = [];
        let last = 0;
        for (const x of m.content.matchAll(RESPONSE)) {
            parts.push(m.content.slice(last, x.index + x[1].length), x[2]);
            last = x.index + x[1].length + x[2].length;
        }
        parts.push(m.content.slice(last));
        return parts.map((text, i) => (i % 2 ? { id: null, text, set(t) { parts[i] = t; m.content = parts.join(''); } } : null)).filter(Boolean);
    },
    withNote: (m, note) => ({ ...m, content: `${note}\n\n${m.content}` }),
};

const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm@0.2.87';
const CONTEXT_WINDOW = 8192;
const MAX_RESULT_CHARS = 6000;   // small context: one tool result must not fill it

const MAX_TOKENS = 2048;

export const WEBLLM_MODELS = [
    { id: 'Hermes-3-Llama-3.2-3B-q4f16_1-MLC', label: 'Hermes 3 3B (2.3 GB VRAM)' },
    { id: 'Qwen3-4B-q4f16_1-MLC', label: 'Qwen3 4B (3.4 GB VRAM)' },
    { id: 'Hermes-3-Llama-3.1-8B-q4f16_1-MLC', label: 'Hermes 3 8B (4.9 GB VRAM)' },
    { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Qwen2.5 1.5B (1.6 GB VRAM, weak with tools)' },
].map((m) => ({ ...m, contextWindow: CONTEXT_WINDOW }));

/* WebLLM keeps the downloaded weights, configs and wasm in Cache Storage, in caches
 * named `webllm/...` (it would use IndexedDB only with useIndexedDBCache, which the
 * page never sets). Read and deleted here without loading WebLLM. */
const isWebLLMCache = (name) => name.startsWith('webllm/');

/**
 * What WebLLM has cached in this browser: the models whose files are there, and
 * their size as far as the cached responses say (0 when none says).
 * @returns {Promise<{ models: string[], files: number, bytes: number }>}
 */
export async function webllmCacheStats() {
    const out = { models: [], files: 0, bytes: 0 };
    if (!globalThis.caches) return out;
    const models = new Set();
    for (const name of (await caches.keys()).filter(isWebLLMCache)) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
            out.files++;
            // Weights come from .../<model id>/resolve/...: name the model by that folder.
            const m = /\/([^/]+)\/resolve\//.exec(req.url);
            if (m) models.add(decodeURIComponent(m[1]));
            const res = await cache.match(req);
            out.bytes += Number(res?.headers.get('content-length')) || 0;
        }
    }
    out.models = [...models];
    return out;
}

/** Delete everything WebLLM cached. A loaded model keeps running; its next load downloads again. */
export async function deleteWebLLMCache() {
    if (!globalThis.caches) return;
    for (const name of (await caches.keys()).filter(isWebLLMCache)) await caches.delete(name);
}

/* navigator.gpu can exist with no adapter behind it, e.g. on a blocklisted GPU. */
export async function hasWebGPU() {
    try { return !!(await navigator.gpu?.requestAdapter()); } catch { return false; }
}

export class WebLLMProvider {
    constructor({ model, system, tools, onProgress }) {
        this.model = model;
        this.onProgress = onProgress;
        this.system = system;
        this.toolDefs = tools;   // for rewriting the prompt when the system part changes
        this.messages = [{ role: 'system', content: toolPrompt(system, tools) }];
        this.engine = null;
        this._seq = 0;
        // The engine is loaded with this window, and a reply needs room in it too.
        this.contextWindow = CONTEXT_WINDOW;
        this.maxOutput = MAX_TOKENS;
        this.temperature = 0.2;
        this.tuning = {};
    }

    /**
     * The user's settings for this model (Settings → Models): { contextWindow,
     * maxOutput, temperature, windowSet }. The window applies when the engine loads
     * (the next load of this model); the others from the next reply.
     */
    setTuning(t = {}) {
        this.tuning = { ...t };
        if (!this.engine) this.contextWindow = Number.isInteger(t.contextWindow) ? t.contextWindow : CONTEXT_WINDOW;
        this.maxOutput = Number.isInteger(t.maxOutput) ? t.maxOutput : MAX_TOKENS;
        this.temperature = Number.isFinite(t.temperature) ? t.temperature : 0.2;
    }

    /** The history as plain entries, for a compaction summary, each with its turn
     * (0-based, see ./history.js). Tool results come back as user messages of
     * <tool_response> blocks. */
    transcript() {
        const turns = history.turnOfEach(this.messages, TURNS);
        return this.messages.slice(1).map((m, i) => (isResults(m)
            ? { role: 'result', text: m.content, turn: turns[i + 1] }
            : { role: m.role, text: m.content, turn: turns[i + 1] }));
    }

    /** Keep the system prompt; replace the rest with one user message, or put it
     * before the last `keep` turns. */
    resetHistory(text, keep = 0) {
        this.messages = history.keepLastTurns(this.messages, TURNS, keep, text, (t) => ({ role: 'user', content: t }));
    }

    /** Drop turns [from, to), `note` before the next one. @returns {number} turns dropped */
    dropTurns(from, to, note) {
        const r = history.dropTurns(this.messages, TURNS, from, to, note);
        this.messages = r.messages;
        return r.dropped;
    }

    /** Clear old tool results in place (history.clearToolResults). */
    clearToolResults(opts) { return history.clearToolResults(this.messages, TURNS, opts); }

    /** Where the history ends now, as its exported messages count (a rollback goes back to it). */
    historyMark() { return this.messages.length - 1; }

    /** Cut the history back to a mark (the system prompt stays): what came after goes. */
    truncateHistory(mark) { this.messages = this.messages.slice(0, 1 + Math.max(0, mark)); }

    /** The history less the system prompt, as plain JSON, for the page's log export. */
    exportHistory() { return { format: 'webllm', messages: structuredClone(this.messages.slice(1)) }; }

    /** Put back an exported history (the page's log import), under the current system prompt. */
    importHistory(h) {
        if (h?.format !== 'webllm' || !Array.isArray(h.messages)) throw new Error('that is not a conversation of this kind');
        this.messages = [this.messages[0], ...structuredClone(h.messages)];
    }

    /* The tools are described in the system prompt, so it is rewritten. */
    setTools(tools) {
        this.toolDefs = tools;
        this.messages[0] = { role: 'system', content: toolPrompt(this.system, tools) };
    }

    /* The tools are described in the same prompt, so both go in again. */
    setSystem(system) {
        this.system = system;
        this.messages[0] = { role: 'system', content: toolPrompt(system, this.toolDefs) };
    }

    async load() {
        if (!(await hasWebGPU())) throw new Error('No usable WebGPU adapter here, which in-browser models need.');
        const { CreateMLCEngine } = await import(/* @vite-ignore */ WEBLLM_URL);
        this.engine = await CreateMLCEngine(
            this.model,
            { initProgressCallback: (p) => this.onProgress?.(p.text) },
            { context_window_size: this.contextWindow },
        );
    }

    /** A new conversation on the same loaded engine, for a sub-agent: a second
     * engine would load the weights again. */
    fork({ system, tools }) {
        const p = new WebLLMProvider({ model: this.model, system, tools });
        p.setTuning(this.tuning);
        p.contextWindow = this.contextWindow;   // the loaded engine's
        p.engine = this.engine;
        return p;
    }

    /** The last reply's tool calls when nothing answered them (the page reloaded mid-turn). */
    pendingCalls() {
        const last = this.messages[this.messages.length - 1];
        if (this.messages.length < 2 || last.role !== 'assistant') return [];
        return parseToolCalls(last.content).calls
            .filter((c) => c.name)
            .map((c) => ({ id: `call_${++this._seq}`, name: c.name, input: c.input || {} }));
    }

    /* Text only: the in-browser models here take no images (`images` is false). */
    addUser(text) { this.messages.push({ role: 'user', content: text }); }
    get images() { return false; }

    addToolResults(results) {
        const body = results.map((r) => {
            const content = r.content.length > MAX_RESULT_CHARS
                ? `${r.content.slice(0, MAX_RESULT_CHARS)}\n[truncated]`
                : r.content;
            return `<tool_response${r.isError ? ' error="true"' : ''}>\n${content}\n</tool_response>`;
        }).join('\n');
        this.messages.push({ role: 'user', content: body });
    }

    /* An engine generates one reply at a time, and forks share it (parallel
     * sub-agents), so generations queue on the engine. */
    _exclusive(fn) {
        const engine = this.engine;
        const run = (engine._agentQueue || Promise.resolve()).then(fn);
        engine._agentQueue = run.catch(() => {});
        return run;
    }

    step(args) { return this._exclusive(() => this._step(args)); }

    async _step({ onText, onUsage, signal }) {
        if (signal?.aborted) return { stop: 'aborted' };
        const stream = await this.engine.chat.completions.create({
            messages: this.messages,
            stream: true,
            stream_options: { include_usage: true },
            temperature: this.temperature,
            max_tokens: this.maxOutput,
        });

        const filter = new VisibleTextFilter(onText);
        let reply = '';
        let finish = null;
        for await (const chunk of stream) {
            if (signal?.aborted) { this.engine.interruptGenerate(); break; }
            if (chunk.usage) {
                onUsage?.({
                    input: chunk.usage.prompt_tokens || 0, cacheWrite: 0, cacheRead: 0,
                    output: chunk.usage.completion_tokens || 0, thinking: null,
                });
            }
            const choice = chunk.choices[0];
            const delta = choice?.delta?.content || '';
            reply += delta;
            filter.push(delta);
            finish = choice?.finish_reason || finish;
        }
        filter.end();

        const clean = stripThinking(reply).trim();
        if (signal?.aborted) { this.messages.push({ role: 'assistant', content: clean }); return { stop: 'aborted' }; }
        // Left out of the history, so the same request can go again.
        if (!clean && finish !== 'length') return { stop: 'empty', detail: 'The model returned an empty response.' };
        this.messages.push({ role: 'assistant', content: clean });

        const { calls } = parseToolCalls(clean);
        if (!calls.length) {
            return finish === 'length'
                ? { stop: 'max_tokens', detail: 'The response hit the length limit.' }
                : { stop: 'end' };
        }
        return {
            stop: 'tool_use',
            // A call that did not parse carries `error`, so the model sees the
            // problem in its next message and can write it again.
            toolCalls: calls.map((c) => ({
                id: `call_${++this._seq}`,
                name: c.name || 'invalid',
                input: c.input || {},
                error: c.error,
            })),
        };
    }
}
