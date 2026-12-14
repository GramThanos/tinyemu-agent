// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * claude.js — Claude over the Anthropic API, called directly from the page with
 * the user's own key. The key stays in this page's memory: it is never stored, and
 * never reaches the guest.
 */

'use strict';


import { parseRateLimits } from '../figures.js';
import * as history from './history.js';
import { withExtraBody } from '../extraBody.js';

/* Claude's messages, for editing the history by turns (./history.js). A user
 * message with tool results is not a turn's start, even when a message the user
 * sent meanwhile rides along in it. */
const resultText = (c) => (typeof c === 'string' ? c
    : Array.isArray(c) ? c.map((b) => (b?.type === 'text' ? b.text : JSON.stringify(b))).join('\n') : JSON.stringify(c ?? ''));
const TURNS = {
    start: 0,
    isTurnStart: (m) => m.role === 'user' && (typeof m.content === 'string' || !m.content.some((b) => b.type === 'tool_result')),
    calls: (m) => (m.role === 'assistant' && Array.isArray(m.content)
        ? m.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name })) : []),
    results: (m) => (m.role === 'user' && Array.isArray(m.content)
        ? m.content.filter((b) => b.type === 'tool_result')
            .map((b) => ({ id: b.tool_use_id, text: resultText(b.content), set(t) { b.content = t; } }))
        : []),
    withNote: (m, note) => (typeof m.content === 'string'
        ? { ...m, content: `${note}\n\n${m.content}` }
        : { ...m, content: [{ type: 'text', text: note }, ...m.content] }),
};
const userMessage = (text) => ({ role: 'user', content: text });
const SDK_URL = 'https://esm.sh/@anthropic-ai/sdk@1.3.0';
const MAX_JSON_RETRIES = 2;

/** The models this key can use, newest first, as [{ id, label, contextWindow }].
 * The context window is the API's max_input_tokens, where it reports one. */
export async function listClaudeModels({ apiKey, baseURL, signal }) {
    const { default: Anthropic } = await import(/* @vite-ignore */ SDK_URL);
    const client = new Anthropic({ apiKey, baseURL: baseURL || undefined, dangerouslyAllowBrowser: true });
    const models = [];
    try {
        for await (const m of client.models.list({ limit: 100 }, { signal })) {
            models.push({
                id: m.id,
                label: m.display_name ? `${m.display_name} (${m.id})` : m.id,
                contextWindow: Number.isInteger(m.max_input_tokens) ? m.max_input_tokens : null,
                vision: true,
            });
        }
    } catch (e) {
        // The SDK's message is the raw response body; keep just the API's words.
        const message = e?.error?.error?.message;
        throw message ? Object.assign(new Error(`API error ${e.status}: ${message}`), { status: e.status }) : e;
    }
    return models;
}

/* Haiku has no server-side fallback; the others re-run a declined request elsewhere. */
const fallbackParams = (model) => (model.startsWith('claude-haiku')
    ? { betas: [] }
    : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });

/* Thinking depth: output_config.effort. Not every model takes every level, and
 * '' leaves it to the model's own default. */
export const CLAUDE_EFFORTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'];

const MAX_TOKENS = 64000;

export class ClaudeProvider {
    constructor({ apiKey, model, system, tools, baseURL, effort = 'high', contextWindow = null }) {
        this.apiKey = apiKey;
        this.baseURL = baseURL;
        this.model = model;
        this.system = system;
        this.effort = effort;
        this.contextWindow = contextWindow;   // tokens, or null if the API didn't say
        this.maxOutput = MAX_TOKENS;
        this.tuning = {};
        this.setTools(tools);
        this.messages = [];
        this.Anthropic = null;
        this.client = null;
        this.limits = { last: null };   // the latest rate limits; forks share it with the client
    }

    /** Applies from the next request; a change misses the prompt cache once. */
    setSystem(system) { this.system = system; }

    setTools(tools) {
        // Input is streamed unbuffered, which is why tools.js validates every call.
        this.tools = tools.map((t) => ({ ...t, eager_input_streaming: true }));
    }

    async load() {
        const { default: Anthropic } = await import(/* @vite-ignore */ SDK_URL);
        this.Anthropic = Anthropic;
        const limits = this.limits;
        this.client = new Anthropic({
            apiKey: this.apiKey,
            baseURL: this.baseURL || undefined,
            dangerouslyAllowBrowser: true,
            // Read the rate-limit headers of every response, for the page's figures.
            fetch: async (url, init) => {
                const r = await fetch(url, init);
                const parsed = parseRateLimits(r.headers);
                if (parsed) limits.last = parsed;
                return r;
            },
        });
    }

    /** Applies from the next request. A change mid-conversation costs a cache miss. */
    setEffort(effort) { this.effort = effort; }

    /**
     * The user's settings for this model (Settings → Models), from the next request:
     * { contextWindow, maxOutput, windowSet }. null keeps the listed window and
     * MAX_TOKENS. Temperature isn't sent: Claude refuses it with thinking on.
     */
    setTuning(t = {}) {
        this.tuning = { ...t };
        if (Number.isInteger(t.contextWindow)) this.contextWindow = t.contextWindow;
        this.maxOutput = Number.isInteger(t.maxOutput) ? t.maxOutput : MAX_TOKENS;
        this.extraBody = t.extraBody ?? null;
        this.images = t.images ?? true;   // every Claude model takes images
    }

    /** A new conversation with the same model and client, for a sub-agent or a compaction. */
    fork({ system, tools }) {
        const p = new ClaudeProvider({
            apiKey: this.apiKey, model: this.model, system, tools, baseURL: this.baseURL, effort: this.effort,
            contextWindow: this.contextWindow,
        });
        p.setTuning(this.tuning);
        p.Anthropic = this.Anthropic;
        p.client = this.client;
        p.limits = this.limits;
        return p;
    }

    /** The history as plain entries, for a compaction summary, each with its turn
     * (0-based, see ./history.js). Thinking is left out. */
    transcript() {
        const out = [];
        const turns = history.turnOfEach(this.messages, TURNS);
        this.messages.forEach((m, i) => {
            const turn = turns[i];
            if (typeof m.content === 'string') { out.push({ role: m.role, text: m.content, turn }); return; }
            for (const b of m.content) {
                if (b.type === 'text' && b.text) out.push({ role: m.role, text: b.text, turn });
                else if (b.type === 'image') out.push({ role: m.role, text: '[an image]', turn });
                else if (b.type === 'tool_use') out.push({ role: 'call', text: `${b.name} ${JSON.stringify(b.input)}`, turn });
                else if (b.type === 'tool_result') out.push({ role: 'result', text: resultText(b.content), isError: !!b.is_error, turn });
            }
        });
        return out;
    }

    /** Replace the history with one user message, or put it before the last `keep`
     * turns. Without kept turns it is a new conversation, so no earlier thinking
     * block is edited (the API checks that); kept turns go back as they were. */
    resetHistory(text, keep = 0) { this.messages = history.keepLastTurns(this.messages, TURNS, keep, text, userMessage); }

    /** Drop turns [from, to), `note` before the next one. @returns {number} turns dropped */
    dropTurns(from, to, note) {
        const r = history.dropTurns(this.messages, TURNS, from, to, note);
        this.messages = r.messages;
        return r.dropped;
    }

    /** Clear old tool results in place (history.clearToolResults). */
    clearToolResults(opts) { return history.clearToolResults(this.messages, TURNS, opts); }

    /** Where the history ends now, as its exported messages count (a rollback goes back to it). */
    historyMark() { return this.messages.length; }

    /** Cut the history back to a mark: what came after goes. */
    truncateHistory(mark) { this.messages = this.messages.slice(0, Math.max(0, mark)); }

    /** The history as plain JSON, for the page's log export. */
    exportHistory() { return { format: 'claude', messages: structuredClone(this.messages) }; }

    /** Put back an exported history (the page's log import). */
    importHistory(h) {
        if (h?.format !== 'claude' || !Array.isArray(h.messages)) throw new Error('that is not a Claude conversation');
        this.messages = structuredClone(h.messages);
    }

    /** The last reply's tool calls, if no results followed it (the page reloaded mid-turn). */
    pendingCalls() {
        const last = this.messages[this.messages.length - 1];
        if (last?.role !== 'assistant' || !Array.isArray(last.content)) return [];
        return last.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, input: b.input }));
    }

    /* After tool results, a message goes in the same user turn, as a text block. */
    /* Images (a model that accepts them) go before the text, as Anthropic suggests. */
    addUser(text, images = []) {
        const pics = this.images !== false ? (images || []).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })) : [];
        const last = this.messages[this.messages.length - 1];
        if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(...pics, { type: 'text', text });
        else this.messages.push({ role: 'user', content: pics.length ? [...pics, { type: 'text', text }] : text });
    }

    addToolResults(results) {
        this.messages.push({
            role: 'user',
            content: results.map((r) => ({
                type: 'tool_result',
                tool_use_id: r.id,
                content: r.content,
                is_error: r.isError,
            })),
        });
    }

    async step({ onText, onThinking, onUsage, signal }) {
        for (let jsonRetries = 0; ;) {
            // The SDK sends the params as the body, so the user's extra fields go with them.
            const stream = this.client.beta.messages.stream(withExtraBody({
                model: this.model,
                max_tokens: this.maxOutput,
                system: this.system,
                ...(this.tools.length ? { tools: this.tools } : {}),
                messages: this.messages,
                thinking: { type: 'adaptive', display: 'summarized' },
                ...(this.effort ? { output_config: { effort: this.effort } } : {}),
                cache_control: { type: 'ephemeral' },
                ...fallbackParams(this.model),
            }, this.extraBody, {
                CONTEXT_WINDOW: this.contextWindow, MAX_OUTPUT: this.maxOutput, EFFORT: this.effort, MODEL_ID: this.model,
            }), { signal });
            stream.on('text', (t) => onText(t));
            stream.on('thinking', (t) => onThinking(t));

            let message;
            try {
                message = await stream.finalMessage();
                jsonRetries = 0;
            } catch (e) {
                if (e instanceof this.Anthropic.APIUserAbortError || signal?.aborted) return { stop: 'aborted' };
                // Anything but an API error here is a tool input the SDK could not parse.
                if (e instanceof this.Anthropic.APIError || jsonRetries++ >= MAX_JSON_RETRIES) throw e;
                continue;
            }
            // Thinking is billed inside output_tokens; the API doesn't count it apart.
            const u = message.usage || {};
            onUsage?.({
                input: u.input_tokens || 0,
                cacheWrite: u.cache_creation_input_tokens || 0,
                cacheRead: u.cache_read_input_tokens || 0,
                output: u.output_tokens || 0,
                thinking: null,
                ...(this.limits.last ? { limits: this.limits.last } : {}),
            });

            // Always append the content verbatim: thinking and fallback blocks must
            // go back unchanged on the next request.
            const reason = message.stop_reason;
            if (reason === 'refusal') {
                return { stop: 'refusal', detail: message.stop_details?.explanation || 'The model declined this request.' };
            }
            const toolUses = message.content.filter((b) => b.type === 'tool_use');
            if (reason === 'max_tokens' && toolUses.length) {
                // The inputs may be cut off, and answering would run them; drop the turn.
                return { stop: 'max_tokens', detail: 'The response hit max_tokens in the middle of a tool call.' };
            }
            // No text and no calls (thinking at most): nothing to answer, and an
            // assistant turn without content is refused next time. Leave it out,
            // so the same request can be sent again.
            const said = message.content.some((b) => (b.type === 'text' && b.text.trim()) || b.type === 'tool_use');
            if (!said && reason !== 'pause_turn' && reason !== 'max_tokens') {
                return { stop: 'empty', detail: 'The model returned an empty response.' };
            }
            this.messages.push({ role: 'assistant', content: message.content });
            if (reason === 'pause_turn') continue;
            if (reason === 'max_tokens') return { stop: 'max_tokens', detail: 'The response hit max_tokens.' };
            if (!toolUses.length) return { stop: 'end' };
            return {
                stop: 'tool_use',
                toolCalls: toolUses.map((b) => ({ id: b.id, name: b.name, input: b.input })),
            };
        }
    }
}
