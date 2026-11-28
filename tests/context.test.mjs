// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Context engineering tests: editing each provider's history by turns (keeping,
 * dropping, clearing tool results), the Agent's strategies at its checks
 * (clearing, trimming, summarizing with kept turns, carried notes, the first
 * request), presets and saved settings, the scratchpad tool and the memory prompt.
 * Run: node tests/context.test.mjs
 */

import assert from 'node:assert/strict';

import { Agent, turnSizes } from '../js/Agent.js';
import { compactedMessage, FIRST_CLOSE, FIRST_OPEN, firstRequest } from '../js/compaction.js';
import {
    carriedNotes, CONTEXT_DEFAULTS, CONTEXT_PRESETS, contextStrategies, KEEP_RESULTS_OF, memoryPathOk, memoryPrompt,
    normalizeContext, presetOf, presetValues,
} from '../js/context.js';
import { ClaudeProvider } from '../js/providers/claude.js';
import { CLEARED_MARK } from '../js/providers/history.js';
import { OpenAICompatProvider } from '../js/providers/openai.js';
import { WebLLMProvider } from '../js/providers/webllm.js';
import { createTools, resolveToolName, SCRATCHPAD_MAX, SCRATCHPAD_TOOL, scratchpadUpdate, ToolError } from '../js/tools.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}
const big = (c, n = 3000) => c.repeat(n);
const noBridge = { exec: async () => { throw new Error('no VM here'); } };

/* Three turns in Claude's format: two tool calls in the first, one in the second. */
function claudeWithTurns() {
    const p = new ClaudeProvider({ apiKey: 'k', model: 'm', system: 'S', tools: [] });
    p.messages = [
        { role: 'user', content: 'first request' },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'x', signature: 's' }, { type: 'tool_use', id: 'a', name: 'bash', input: {} }, { type: 'tool_use', id: 'b', name: 'ask_user', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: big('A') }, { type: 'tool_result', tool_use_id: 'b', content: big('B') }] },
        { role: 'assistant', content: [{ type: 'text', text: 'done one' }] },
        { role: 'user', content: 'second' },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'c', name: 'read', input: {} }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: big('C') }, { type: 'text', text: 'sent meanwhile' }] },
        { role: 'assistant', content: [{ type: 'text', text: 'done two' }] },
        { role: 'user', content: 'third' },
        { role: 'assistant', content: [{ type: 'text', text: 'done three' }] },
    ];
    return p;
}

await test('Claude: turns start at user messages without tool results, also with a message sent meanwhile', () => {
    const p = claudeWithTurns();
    const turns = p.transcript().map((e) => e.turn);
    assert.deepEqual([...new Set(turns)], [0, 1, 2]);
    assert.equal(turnSizes(p.transcript()).length, 3);
});

await test('Claude: clearing keeps the latest results, skips excluded tools and short ones, and never twice', () => {
    const p = claudeWithTurns();
    const r = p.clearToolResults({ keep: 1, minChars: 100, exclude: new Set(['ask_user']) });
    assert.deepEqual([r.cleared, r.chars > 2500], [1, true]);
    const [a, b] = p.messages[2].content;
    assert.ok(a.content.startsWith(CLEARED_MARK) && a.content.includes('bash'));
    assert.equal(b.content, big('B'));                  // ask_user is excluded
    assert.equal(p.messages[6].content[0].content, big('C'));   // the latest one stays
    assert.equal(p.messages[1].content[0].thinking, 'x');      // replies are untouched
    assert.equal(p.clearToolResults({ keep: 1, minChars: 100, exclude: new Set(['ask_user']) }).cleared, 0);
    assert.equal(p.clearToolResults({ keep: 0, minChars: 100000 }).cleared, 0);
});

await test('Claude: dropping turns keeps calls with their results and puts the note before the next turn', () => {
    const p = claudeWithTurns();
    assert.equal(p.dropTurns(0, 2, 'NOTE'), 2);
    assert.deepEqual(p.messages[0], { role: 'user', content: 'NOTE\n\nthird' });
    assert.equal(p.messages.length, 2);
    // The last turn always stays.
    assert.equal(claudeWithTurns().dropTurns(0, 3, 'x'), 0);
});

await test('Claude: a reset may keep the last turns as they were, the summary before them', () => {
    const p = claudeWithTurns();
    p.resetHistory('SUMMARY', 2);
    assert.deepEqual(p.messages[0], { role: 'user', content: 'SUMMARY\n\nsecond' });
    assert.equal(p.messages.length, 6);
    p.resetHistory('ONLY');
    assert.deepEqual(p.messages, [{ role: 'user', content: 'ONLY' }]);
    // A turn that starts with blocks gets a text block before them.
    const q = claudeWithTurns();
    q.messages[8] = { role: 'user', content: [{ type: 'text', text: 'third' }] };
    q.resetHistory('S', 1);
    assert.deepEqual(q.messages[0].content, [{ type: 'text', text: 'S' }, { type: 'text', text: 'third' }]);
});

await test('OpenAI-style: the system message stays, tool messages are cleared by their call\'s name', () => {
    const p = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [] });
    p.messages.push(
        { role: 'user', content: 'q1' },
        { role: 'assistant', content: null, tool_calls: [{ id: '1', function: { name: 'grep', arguments: '{}' } }, { id: '2', function: { name: 'delegate', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: '1', content: big('g') },
        { role: 'tool', tool_call_id: '2', content: big('d') },
        { role: 'assistant', content: 'a1' },
        { role: 'user', content: 'q2' },
        { role: 'assistant', content: 'a2' },
    );
    const r = p.clearToolResults({ keep: 0, minChars: 10, exclude: new Set(KEEP_RESULTS_OF) });
    assert.equal(r.cleared, 1);
    assert.ok(p.messages[3].content.includes('grep'));
    assert.equal(p.messages[4].content, big('d'));
    assert.equal(p.dropTurns(0, 1, 'N'), 1);
    assert.deepEqual(p.messages, [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'N\n\nq2' }, { role: 'assistant', content: 'a2' }]);
    p.resetHistory('S', 1);
    assert.deepEqual(p.messages[1], { role: 'user', content: 'S\n\nN\n\nq2' });
});

await test('WebLLM: each <tool_response> block is cleared on its own, named by the call in order', () => {
    const p = new WebLLMProvider({ model: 'm', system: 'SYS', tools: [] });
    p.messages.push(
        { role: 'user', content: 'q' },
        { role: 'assistant', content: '<tool_call>{"name":"bash","arguments":{}}</tool_call><tool_call>{"name":"skill","arguments":{}}</tool_call>' },
        { role: 'user', content: `<tool_response>\n${big('x')}\n</tool_response>\n<tool_response>\n${big('y')}\n</tool_response>` },
        { role: 'assistant', content: 'ok' },
    );
    const r = p.clearToolResults({ keep: 0, minChars: 10, exclude: new Set(['skill']) });
    assert.equal(r.cleared, 1);
    const c = p.messages[3].content;
    assert.ok(c.startsWith(`<tool_response>\n${CLEARED_MARK}`) && c.includes('bash output') && c.includes(big('y')));
    assert.deepEqual(p.transcript().map((e) => e.turn), [0, 0, 0, 0]);
});

/* A provider for the Agent: OpenAI-style history, scripted replies, and a summarizer fork. */
function scripted(replies, { summary = 'SUMMARY', window = 10000 } = {}) {
    const p = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [], contextWindow: window });
    p.summarized = [];
    p.step = async ({ onText, onUsage }) => {
        const r = replies.shift();
        onUsage({ input: r.usage, output: 0, cacheRead: 0, cacheWrite: 0 });
        if (r.call) {
            p.messages.push({ role: 'assistant', content: null, tool_calls: [{ id: r.call.id, function: { name: r.call.name, arguments: '{}' } }] });
            return { stop: 'tool_use', toolCalls: [{ id: r.call.id, name: r.call.name, input: {} }] };
        }
        onText(r.text);
        p.messages.push({ role: 'assistant', content: r.text });
        return { stop: 'end' };
    };
    p.fork = ({ system }) => ({
        addUser(t) { p.summarized.push({ system, text: t }); },
        async step({ onText }) { onText(summary); return { stop: 'end' }; },
    });
    return p;
}
const fakeTools = (output) => ({
    defs: [], resolve: (n) => n,
    run: async () => ({ content: output, isError: false }),
});

await test('the agent clears old tool results at their threshold, before it would compact', async () => {
    const p = scripted([
        { call: { id: '1', name: 'bash' }, usage: 1000 },
        { call: { id: '2', name: 'bash' }, usage: 6500 },
        { text: 'done', usage: 7000 },
    ]);
    const edits = [];
    const agent = new Agent({
        provider: p, tools: fakeTools(big('o', 8000)),
        on: { contextEdited: (c) => edits.push(c) },
        context: { threshold: () => 0.9, clearing: () => ({ threshold: 0.6, keep: 1, minChars: 100, exclude: [] }) },
    });
    const r = await agent.send('go');
    assert.equal(r.stop, 'end');
    assert.equal(edits.length, 1);
    assert.equal(edits[0].cleared, 1);
    assert.ok(p.messages.find((m) => m.tool_call_id === '1').content.startsWith(CLEARED_MARK));
    assert.equal(p.messages.find((m) => m.tool_call_id === '2').content.length, 8000);
    assert.equal(agent.contextInfo().clears, 1);
    assert.equal(p.summarized.length, 0);   // no compaction: the clearing made room
});

await test('the agent trims instead of summarizing when the method says so, carrying the first request and the notes', async () => {
    const p = scripted([
        { text: 'a1', usage: 3000 }, { text: 'a2', usage: 6000 }, { text: 'a3', usage: 9000 }, { text: 'a4', usage: 1000 },
    ]);
    const compactions = [];
    const agent = new Agent({
        provider: p, tools: fakeTools(''), meta: { chatId: 'c' },
        on: { compacted: (c) => compactions.push(c) },
        context: {
            threshold: () => 0.8, method: () => 'trim', trimKeep: () => 1, keepFirst: () => true,
            carry: (meta) => (meta?.chatId === 'c' ? '[NOTES]' : null),
        },
    });
    for (const t of ['the first request', 'm2', 'm3']) await agent.send(t);
    await agent.send('m4');
    assert.equal(compactions.length, 1);
    assert.equal(compactions[0].method, 'trim');
    assert.equal(compactions[0].dropped, 2);
    const first = p.messages[1].content;
    assert.ok(first.startsWith('[Context trimmed: 2 earlier exchanges'));
    assert.ok(first.includes(`${FIRST_OPEN}\nthe first request\n${FIRST_CLOSE}`) && first.includes('[NOTES]'));
    assert.ok(first.endsWith('m3'));
    assert.equal(p.summarized.length, 0);
});

await test('a summary may keep the latest turns verbatim, and uses the prompt from the settings', async () => {
    const p = scripted([
        { text: 'a1', usage: 2000 }, { text: 'a2', usage: 4000 }, { text: 'a3', usage: 8500 }, { text: 'a4', usage: 500 },
    ]);
    const agent = new Agent({
        provider: p, tools: fakeTools(''),
        context: { threshold: () => 0.8, keepTurns: () => 1, prompt: () => 'MY PROMPT' },
    });
    for (const t of ['m1', 'm2', 'm3', 'm4']) await agent.send(t);
    assert.equal(p.summarized.length, 1);
    assert.equal(p.summarized[0].system, 'MY PROMPT');
    // The kept turn isn't in what the summarizer saw.
    assert.ok(p.summarized[0].text.includes('m2') && !p.summarized[0].text.includes('m3'));
    assert.ok(p.messages[1].content.includes('SUMMARY') && p.messages[1].content.includes('[The latest exchange follows as it was.]'));
    assert.ok(p.messages[1].content.endsWith('m3'));
    assert.equal(agent.lastCompaction.kept, 1);
});

await test('a trim that can drop nothing falls back to a summary', async () => {
    const p = scripted([{ text: 'a1', usage: 9000 }, { text: 'a2', usage: 100 }]);
    const agent = new Agent({ provider: p, tools: fakeTools(''), context: { threshold: () => 0.8, method: () => 'trim', trimKeep: () => 4 } });
    await agent.send('one');
    await agent.send('two');
    assert.equal(p.summarized.length, 1);
    assert.equal(agent.lastCompaction.method, 'summarize');
});

await test('the first request survives one compaction after another', () => {
    const msg = compactedMessage('S1', false, null, { first: 'build me a game' });
    assert.equal(firstRequest([{ role: 'user', text: msg }]), 'build me a game');
    assert.equal(firstRequest([{ role: 'user', text: compactedMessage('S1', false) }]), null);
    assert.equal(firstRequest([{ role: 'assistant', text: 'x' }, { role: 'user', text: ' hi ' }]), 'hi');
    // A sub-agent's task takes its place.
    assert.ok(!compactedMessage('S', false, 'the task', { first: 'x' }).includes(FIRST_OPEN));
});

await test('presets: the defaults are Balanced, each preset is recognized, and they leave the user\'s prompt and path', () => {
    assert.equal(presetOf(CONTEXT_DEFAULTS).id, 'balanced');
    for (const p of CONTEXT_PRESETS) {
        const v = presetValues(p.id);
        assert.equal(presetOf({ ...CONTEXT_DEFAULTS, ...v }).id, p.id, p.id);
        assert.ok(!('compactPrompt' in v) && !('memoryPath' in v));
    }
    assert.equal(presetOf({ ...CONTEXT_DEFAULTS, clearKeep: 7 }), null);
    assert.equal(presetOf({ ...CONTEXT_DEFAULTS, compactPrompt: 'mine' }).id, 'balanced');
    assert.equal(presetValues('nope'), null);
});

await test('saved context settings are checked: bad values take their defaults', () => {
    const n = normalizeContext({ compactAt: 33, compactMethod: 'magic', clearKeep: -1, scratchpad: 'yes', memoryPath: '/etc/passwd', compactPrompt: '  ', trimKeepTurns: 3 });
    assert.deepEqual([n.compactAt, n.compactMethod, n.clearKeep, n.scratchpad, n.memoryPath, n.compactPrompt, n.trimKeepTurns],
        [80, 'summarize', 3, false, '/workspace/AGENTS.md', null, 3]);
    assert.ok(memoryPathOk('/workspace/notes/MEMORY.md'));
    assert.ok(!memoryPathOk('/workspace/../etc/x') && !memoryPathOk('/workspace/') && !memoryPathOk('relative.md'));
    const st = contextStrategies(() => ({ ...CONTEXT_DEFAULTS, clearResults: true, clearAt: 50 }), () => ({ scratchpad: 'n', todos: [] }));
    assert.deepEqual(st.clearing(), { threshold: 0.5, keep: 3, minChars: 1000, exclude: KEEP_RESULTS_OF });
    assert.ok(st.carry({}).includes('n'));
    assert.equal(contextStrategies(() => CONTEXT_DEFAULTS).clearing(), null);
});

await test('the scratchpad tool reads, writes and appends through the page\'s store, and only when given one', async () => {
    const kept = new Map();
    const notes = { get: (ctx) => kept.get(ctx.meta.chatId) || '', set: (ctx, t) => kept.set(ctx.meta.chatId, t) };
    const tools = createTools(noBridge, { notes });
    assert.ok(tools.defs.some((d) => d.name === SCRATCHPAD_TOOL));
    assert.ok(!createTools(noBridge).defs.some((d) => d.name === SCRATCHPAD_TOOL));
    const ctx = { meta: { chatId: 'a' }, out: {} };
    assert.equal((await tools.run('scratchpad', { action: 'read' }, ctx)).content, 'The scratchpad is empty.');
    await tools.run('scratchpad', { action: 'write', text: 'plan' }, ctx);
    await tools.run('Scratchpad', { action: 'append', text: 'step 2' }, ctx);
    assert.equal(kept.get('a'), 'plan\nstep 2');
    assert.equal(ctx.out.via, 'page');
    const bad = await tools.run('scratchpad', { action: 'erase' }, ctx);
    assert.ok(bad.isError);
    assert.throws(() => scratchpadUpdate({ action: 'write', text: 'x'.repeat(SCRATCHPAD_MAX + 1) }), ToolError);
    assert.equal(resolveToolName('ScratchPad'), SCRATCHPAD_TOOL);
});

await test('carried notes and the memory prompt', () => {
    assert.equal(carriedNotes(null), null);
    assert.equal(carriedNotes({ scratchpad: '  ', todos: [] }), null);
    const t = carriedNotes({ scratchpad: 'keep this', todos: [{ content: 'step', status: 'pending' }] });
    assert.ok(t.includes('keep this') && t.includes('1. [ ] step'));
    assert.ok(memoryPrompt('facts', '/workspace/AGENTS.md', true).includes('<project-memory path="/workspace/AGENTS.md">\nfacts\n'));
    assert.ok(memoryPrompt(null, '/workspace/AGENTS.md', true).includes('doesn\'t exist yet'));
    assert.ok(memoryPrompt(undefined, '/workspace/AGENTS.md', false).includes('Read it'));
    assert.ok(memoryPrompt('x'.repeat(30000), '/p', true).includes('[… cut'));
});

console.log(process.exitCode ? 'some tests FAILED' : `all ${passed} tests passed`);
