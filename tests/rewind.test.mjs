// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Tests of going back in a chat (js/rewind.js, Agent.rewind, the providers'
 * historyMark and truncateHistory), of attachments' names and notes
 * (js/attachments.js), and of images sent to models that take them.
 * Run: node tests/rewind.test.mjs
 */

import assert from 'node:assert/strict';

import { Agent } from '../js/Agent.js';
import { attachmentName, attachmentsNote, fitSize, formatAttachments, humanSize, isImageFile, toBase64 } from '../js/attachments.js';
import { modelSettingsShape, modelTakesImages, modelTuning } from '../js/providerStore.js';
import { ClaudeProvider } from '../js/providers/claude.js';
import { OpenAICompatProvider, visionOf } from '../js/providers/openai.js';
import { WebLLMProvider } from '../js/providers/webllm.js';
import { eventsTranscript, lastTurnStart, markBefore, nextTurnStart, startsTurn } from '../js/rewind.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}

const EVENTS = [
    { k: 'note', text: 'Connected.' },
    { k: 'user', text: 'one', hist: { mark: 0, epoch: 0 } },
    { k: 'assistant', text: 'R1' },
    { k: 'tool', call: { id: 'c1', name: 'bash', input: { command: 'ls' } }, output: 'a\nb', done: true },
    { k: 'user', text: 'meanwhile', took: 5 },
    { k: 'user', text: 'yes', answer: true },
    { k: 'assistant', text: 'R2' },
    { k: 'user', text: 'two', hist: { mark: 6, epoch: 0 } },
    { k: 'assistant', text: 'R3' },
];

await test('only a message that started a turn is a place to go back to', () => {
    assert.deepEqual(EVENTS.map((e, i) => (startsTurn(e) ? i : null)).filter((x) => x !== null), [1, 7]);
    assert.equal(nextTurnStart(EVENTS, 2), 7);
    assert.equal(nextTurnStart(EVENTS, 7), EVENTS.length);
    assert.equal(lastTurnStart(EVENTS), 7);
    assert.equal(lastTurnStart([{ k: 'note', text: 'x' }]), -1);
});

await test('a mark is used only in its own epoch; before the first turn it is 0, at the end the history\'s own', () => {
    assert.equal(markBefore(EVENTS, 7, 0), 6);
    assert.equal(markBefore(EVENTS, 7, 1), null);        // a compaction since: told again
    assert.equal(markBefore(EVENTS, 1, 3), 0);           // nothing before the first message
    assert.equal(markBefore(EVENTS, EVENTS.length, 0, 8), 8);
    assert.equal(markBefore([{ k: 'user', text: 'a' }, { k: 'user', text: 'b' }], 1, 0), null);   // no mark recorded
});

await test('the conversation told again: messages, replies, calls and results, without notes', () => {
    const t = eventsTranscript(EVENTS.slice(0, 7));
    assert.ok(t.startsWith('[The conversation so far'));
    assert.ok(t.includes('USER:\none') && t.includes('ASSISTANT:\nR1') && t.includes('TOOL CALL bash {"command":"ls"}'));
    assert.ok(t.includes('RESULT:\na\nb') && t.includes('USER (answering your question):\nyes'));
    assert.ok(!t.includes('Connected.'));
    assert.equal(eventsTranscript([{ k: 'note', text: 'x' }]), '');
    const long = eventsTranscript([{ k: 'user', text: 'x'.repeat(10000) }]);
    assert.ok(long.includes('characters cut') && long.length < 6000);
});

await test('each provider marks and cuts its history as exported', () => {
    const o = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [] });
    o.addUser('a');
    o.messages.push({ role: 'assistant', content: 'A' });
    assert.equal(o.historyMark(), o.exportHistory().messages.length);
    const m = o.historyMark();
    o.addUser('b');
    o.truncateHistory(m);
    assert.equal(o.messages[0].role, 'system');
    assert.deepEqual(o.exportHistory().messages.map((x) => x.content), ['a', 'A']);
    const c = new ClaudeProvider({ apiKey: 'k', model: 'm', system: 'S', tools: [] });
    c.addUser('a');
    assert.equal(c.historyMark(), c.exportHistory().messages.length);
    c.truncateHistory(0);
    assert.equal(c.messages.length, 0);
    const w = new WebLLMProvider({ model: 'm', system: 'S', tools: [] });
    w.addUser('a');
    assert.equal(w.historyMark(), w.exportHistory().messages.length);
    w.truncateHistory(0);
    assert.equal(w.messages.length, 1);
});

await test('Agent.rewind cuts at a mark still there, else tells the conversation again', () => {
    const p = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [] });
    const a = new Agent({ provider: p, tools: { defs: [], resolve: (n) => n, run: async () => ({ content: '' }) } });
    p.addUser('one');
    p.messages.push({ role: 'assistant', content: 'R1' });
    const mark = p.historyMark();
    p.addUser('two');
    p.messages.push({ role: 'assistant', content: 'R2' });
    a.queue('pending');
    assert.equal(a.rewind(mark), 'cut');
    assert.deepEqual(p.exportHistory().messages.map((x) => x.content), ['one', 'R1']);
    assert.equal(a.pending.length, 0);
    assert.ok(a.estimated && a.used > 0);
    assert.equal(a.rewind(99, 'TOLD AGAIN'), 'rebuilt');   // past the end: not where it was
    assert.deepEqual(p.exportHistory().messages.map((x) => x.content), ['TOLD AGAIN']);
    assert.equal(a.rewind(null, ''), 'rebuilt');
    assert.equal(p.exportHistory().messages.length, 0);
});

await test('attachments: safe unique names, the note a message carries, the tool\'s list', () => {
    const taken = new Set(['a.pdf', 'a (2).pdf']);
    assert.equal(attachmentName('dir/sub\\a.pdf', taken), 'a (3).pdf');
    assert.equal(attachmentName('..', new Set()), 'file');
    assert.equal(attachmentName('x\u0001y.txt'), 'xy.txt');
    assert.equal(attachmentName(`${'n'.repeat(200)}.csv`).length, 120);
    assert.ok(attachmentName(`${'n'.repeat(200)}.csv`).endsWith('.csv'));
    assert.equal(attachmentsNote([]), '');
    const note = attachmentsNote([{ name: 'r.pdf', size: 2048, type: 'application/pdf' }]);
    assert.ok(note.includes('attachments/ folder of your scratchpad folder') && note.includes('r.pdf (2.0 KB, application/pdf)'));
    assert.ok(!note.includes('/scratchpads/'));   // no chat id: a fork's copy reads the same
    assert.equal(formatAttachments([]), 'No files are attached to this chat.');
    assert.ok(formatAttachments([{ path: '/scratchpads/c/attachments/r.pdf', size: 5 }]).includes('- /scratchpads/c/attachments/r.pdf (5 B)'));
    assert.equal(humanSize(3 * 1024 * 1024), '3.0 MB');
});

await test('images: each provider sends them only when its model takes them; transcripts mark them', () => {
    const pic = [{ mediaType: 'image/png', data: 'AAAA' }];
    const c = new ClaudeProvider({ apiKey: 'k', model: 'm', system: 'S', tools: [] });
    c.setTuning({ images: true });
    c.addUser('look', pic);
    assert.deepEqual(c.messages[0].content, [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }, { type: 'text', text: 'look' }]);
    assert.ok(c.transcript().some((e) => e.text === '[an image]'));
    c.setTuning({ images: false });
    c.addUser('again', pic);
    assert.equal(c.messages.at(-1).content.at(-1).text, 'again');
    assert.ok(!c.messages.at(-1).content.slice(2).some((b) => b.type === 'image'));
    const o = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [] });
    o.addUser('plain', pic);
    assert.equal(o.messages.at(-1).content, 'plain');   // no tuning: text only
    o.setTuning({ images: true });
    o.addUser('look', pic);
    assert.deepEqual(o.messages.at(-1).content, [{ type: 'text', text: 'look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }]);
    assert.ok(o.transcript().some((e) => e.text === 'look\n[an image]'));
    const w = new WebLLMProvider({ model: 'm', system: 'S', tools: [] });
    w.addUser('look', pic);
    assert.equal(w.images, false);
    assert.equal(w.messages.at(-1).content, 'look');
});

await test('images: the Agent hands them to the provider, also for a message sent during a turn', async () => {
    const got = [];
    const p = new OpenAICompatProvider({ apiKey: '', baseURL: 'http://x', model: 'm', system: 'SYS', tools: [] });
    p.addUser = (text, images) => got.push({ text, images });
    p.step = async () => ({ stop: 'end' });
    const a = new Agent({ provider: p, tools: { defs: [], resolve: (n) => n, run: async () => ({ content: '' }) } });
    await a.send('hi', null, [{ mediaType: 'image/jpeg', data: 'B' }]);
    assert.equal(got[0].images[0].data, 'B');
    a.queue('more', [{ mediaType: 'image/png', data: 'C' }]);
    a._inject(false);
    assert.deepEqual(got[1], { text: 'more', images: [{ mediaType: 'image/png', data: 'C' }] });
});

await test('images: which models take them, the setting, listings, sizes', () => {
    const cl = { type: 'claude', models: [{ id: 'c' }] };
    assert.equal(modelTakesImages(cl, 'c'), true);
    assert.equal(modelTakesImages({ ...cl, modelSettings: { c: { images: false } } }, 'c'), false);
    const or = { type: 'openrouter', models: [{ id: 'v', vision: true }, { id: 't', vision: false }, { id: 'u' }] };
    assert.deepEqual(['v', 't', 'u'].map((id) => modelTakesImages(or, id)), [true, false, false]);
    assert.equal(modelTakesImages({ ...or, modelSettings: { u: { images: true } } }, 'u'), true);
    assert.equal(modelTakesImages({ type: 'webllm', models: [{ id: 'w', vision: true }] }, 'w'), false);
    // OpenAI's and Gemini's chat models take images unless listed otherwise; other servers don't say.
    assert.equal(modelTakesImages({ type: 'openai', models: [{ id: 'g' }] }, 'g'), true);
    assert.equal(modelTakesImages({ type: 'gemini', models: [{ id: 'g' }] }, 'g'), true);
    assert.equal(modelTakesImages({ type: 'groq', models: [{ id: 'g' }] }, 'g'), false);
    assert.equal(modelTakesImages({ type: 'openai', models: [{ id: 'g' }], modelSettings: { g: { images: false } } }, 'g'), false);
    assert.deepEqual(modelSettingsShape({ images: 'on' }), { images: true });
    assert.deepEqual(modelSettingsShape({ images: 'off' }), { images: false });
    assert.equal(modelSettingsShape({ images: '' }), null);
    assert.equal(modelTuning(or, 'v').images, true);
    assert.equal(visionOf({ architecture: { input_modalities: ['text', 'image'] } }), true);
    assert.equal(visionOf({ architecture: { input_modalities: ['text'] } }), false);
    assert.equal(visionOf({ capabilities: ['vision'] }), true);
    assert.equal(visionOf({ id: 'x' }), null);
    assert.deepEqual(fitSize(3000, 1500, 1500), { w: 1500, h: 750, scaled: true });
    assert.deepEqual(fitSize(800, 600, 1568), { w: 800, h: 600, scaled: false });
    assert.equal(toBase64(new Uint8Array([104, 105])), 'aGk=');
    assert.ok(isImageFile({ type: 'image/PNG' }) && !isImageFile({ type: 'image/bmp' }) && !isImageFile({ type: '' }));
    const note = attachmentsNote([{ name: 'a.png', size: 1, type: 'image/png' }, { name: 'b.pdf', size: 1 }], new Set(['a.png']));
    assert.ok(note.includes('a.png (1 B, image/png): the image is in this message') && !note.includes('b.pdf (1 B): the image'));
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
