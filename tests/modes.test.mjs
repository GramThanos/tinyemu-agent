// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Mode and to-do tests: the mode store (built-in modes, the user's, the prompt
 * from before modes), each mode's tool policy through the tools layer, and the
 * TodoWrite / TodoRead tools with a per-agent store.
 * Run: node tests/modes.test.mjs
 */

import assert from 'node:assert/strict';

import {
    BUILTIN_MODES, DEBATER_MODE, DEFAULT_MODE, isDefault, MODES_KEY, ModeStore, modePolicy, modeShape, newModeId, SUB_MODE,
} from '../js/modes.js';
import { createTools, formatTodos, TODO_READ, TODO_WRITE, todoList, ToolError, ASK_TOOL, DEBATE_TOOL, DELEGATE_TOOL } from '../js/tools.js';
import { renderPrompt, toolArgText } from '../js/Agent.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}
const memory = () => {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};
const noBridge = { exec: async () => { throw new Error('no VM here'); } };

await test('the built-in modes: build first and offered, plan without Edit, Write and debate, sub-agent and debater hidden without Delegate', () => {
    const { modes, migrated } = new ModeStore({ storage: memory() }).load();
    assert.equal(migrated, false);
    assert.deepEqual(modes.map((m) => m.id), ['build', 'plan', SUB_MODE, DEBATER_MODE]);
    assert.equal(modes[0].id, DEFAULT_MODE);
    const [build, plan, sub, debater] = modes;
    assert.ok(!build.hidden && !plan.hidden && sub.hidden && sub.sub && debater.hidden && debater.debater && !debater.sub);
    assert.equal(modePolicy(plan, 'edit'), false);
    assert.equal(modePolicy(plan, 'write'), false);
    assert.equal(modePolicy(plan, DEBATE_TOOL), false);
    assert.equal(modePolicy(build, DEBATE_TOOL), undefined);
    // Every built-in prompt tells the agent where its own scratchpad folder is.
    for (const m of modes) assert.match(m.prompt, /\{\{VAR_SCRATCHPAD_DIR\}\}/);
    assert.match(renderPrompt(build.prompt, { SCRATCHPAD_DIR: '/scratchpads/abc' }), /folder is `\/scratchpads\/abc`/);
    assert.equal(modePolicy(plan, 'bash'), undefined);
    assert.equal(modePolicy(sub, DELEGATE_TOOL), false);
    assert.equal(modePolicy(sub, ASK_TOOL), false);
    assert.equal(modePolicy(debater, DELEGATE_TOOL), false);
    assert.equal(modePolicy(debater, ASK_TOOL), false);
    assert.match(debater.prompt, /end_debate/);
    for (const m of modes) {
        assert.ok(m.builtin && isDefault(m), m.id);
        // Every built-in prompt says which model it is, and which mode.
        assert.match(m.prompt, /\{\{VAR_MODEL_NAME\}\}/);
        assert.match(m.prompt, /\{\{VAR_MODEL_ID\}\}/);
    }
    assert.match(renderPrompt(build.prompt, { MODEL_NAME: 'Claude Opus 5.5', MODEL_ID: 'claude-opus-5-5', MODE: 'Build' }), /running on Claude Opus 5\.5 \(model id claude-opus-5-5\)/);
});

await test('the edited prompt from before modes becomes the build mode\'s, once', () => {
    const storage = memory();
    const store = new ModeStore({ storage });
    const r = store.load({ systemPrompt: 'My old prompt' });
    assert.equal(r.migrated, true);
    assert.equal(r.modes[0].prompt, 'My old prompt');
    assert.equal(isDefault(r.modes[0]), false);
    store.save(r.modes);
    const again = store.load({ systemPrompt: 'My old prompt' });
    assert.equal(again.migrated, false);
    assert.equal(again.modes[0].prompt, 'My old prompt');
});

await test('the user\'s modes are kept after the built-in ones; a bad record is dropped, a missing built-in comes back', () => {
    const storage = memory();
    storage.setItem(MODES_KEY, JSON.stringify([
        { id: 'review', name: 'Review', prompt: 'Review things.', hidden: true, tools: { Bash: 'off', Write: 'maybe', TodoWrite: 'on' } },
        { id: 'plan', name: 'Planner', prompt: 'P', tools: {} },
        { id: '../evil', name: 'x', prompt: 'y' },
        null,
    ]));
    const { modes } = new ModeStore({ storage }).load();
    assert.deepEqual(modes.map((m) => m.id), ['build', 'plan', SUB_MODE, DEBATER_MODE, 'review']);
    assert.equal(modes[1].name, 'Planner');
    // Saved before the debate tool: Plan gets it off, as it ships; nothing else changes.
    assert.deepEqual(modes[1].tools, { [DEBATE_TOOL]: 'off' });
    const review = modes[4];
    assert.equal(review.builtin, false);
    assert.equal(review.sub, false);
    // Names from before snake_case come back under the new ones.
    assert.deepEqual(review.tools, { bash: 'off', todo_write: 'on' });
    assert.equal(newModeId('Review', modes), 'review-2');
    assert.equal(newModeId('  Code review! ', modes), 'code-review');
    // A user's mode can't make itself the sub-agent or the debater one.
    assert.equal(modeShape({ id: 'x', name: 'x', prompt: 'p', sub: true }).sub, false);
    assert.equal(modeShape({ id: 'x', name: 'x', prompt: 'p', debater: true }).debater, false);
    // Once saved knowing the debate tool, the user's choice for it stays: here, as in Tools.
    const known = modeShape({ id: 'plan', name: 'Plan', prompt: 'P', tools: {} });
    assert.ok(known.known.includes(DEBATE_TOOL));
    assert.deepEqual(modeShape({ ...known, tools: {} }).tools, {});
    // A user's own mode saved before it follows Tools for it.
    assert.deepEqual(modeShape({ id: 'mine', name: 'Mine', prompt: 'P', tools: {} }).tools, {});
});

await test('a built-in prompt saved unedited follows the release; an edited one stays', () => {
    // The last release's prompts: before the scratchpad folder.
    const before = (p) => p.replace('folder, which every agent of the project shares. ', 'folder. ')
        .replace(/Your own scratchpad folder is .*?alone\. /, '');
    const storage = memory();
    storage.setItem(MODES_KEY, JSON.stringify(BUILTIN_MODES.map((m, i) => ({ ...m, prompt: i === 1 ? 'My plan prompt' : before(m.prompt) }))));
    const store = new ModeStore({ storage });
    const { modes } = store.load();
    assert.equal(modes[0].prompt, BUILTIN_MODES[0].prompt);
    assert.equal(modes[1].prompt, 'My plan prompt');
    assert.equal(modes[2].prompt, BUILTIN_MODES[2].prompt);
    assert.equal(modes[3].prompt, BUILTIN_MODES[3].prompt);
    assert.ok(isDefault(modes[0]) && !isDefault(modes[1]));
    // Saved again: the unedited prompts aren't, the edited one is, and both load back.
    store.save(modes);
    const saved = JSON.parse(storage.getItem(MODES_KEY));
    assert.ok(!('prompt' in saved[0]) && saved[1].prompt === 'My plan prompt');
    assert.deepEqual(store.load().modes.map((m) => m.prompt), modes.map((m) => m.prompt));
    // A user's mode keeps its prompt, even one that is a built-in's.
    assert.equal(modeShape({ id: 'mine', name: 'Mine', prompt: before(BUILTIN_MODES[0].prompt) }).prompt, before(BUILTIN_MODES[0].prompt));
});

await test('a view\'s policy turns tools on or off over the defaults; excluded tools stay out', async () => {
    const disabled = new Set(['grep']);
    const tools = createTools(noBridge, { isEnabled: (n) => !disabled.has(n), delegate: async () => 'r', ask: async () => ({}) });
    const names = (v) => v.defs.map((d) => d.name);
    assert.ok(!names(tools).includes('grep'));
    const plan = BUILTIN_MODES.find((m) => m.id === 'plan');
    const planView = tools.withPolicy((n) => modePolicy(plan, n));
    assert.ok(!names(planView).includes('edit') && !names(planView).includes('write') && names(planView).includes('read'));
    assert.match((await planView.run('write', { path: '/workspace/a', content: 'x' })).content, /turned off/);
    // A mode can turn on what the defaults turn off.
    const on = tools.withPolicy((n) => (n === 'grep' ? true : undefined));
    assert.ok(names(on).includes('grep'));
    // The policy carries into another shell; without() still wins over it.
    const sub = on.forShell('s1').without(DELEGATE_TOOL, ASK_TOOL).withPolicy((n) => (n === DELEGATE_TOOL ? true : undefined));
    assert.ok(!names(sub).includes(DELEGATE_TOOL) && !names(sub).includes(ASK_TOOL));
    assert.match((await sub.run(DELEGATE_TOOL, { description: 'd', prompt: 'p' })).content, /not available here/);
});

await test('TodoWrite keeps the list per agent, TodoRead reads it back; bad lists are refused', async () => {
    const lists = new Map();
    const todos = { get: (ctx) => lists.get(ctx.meta.chatId) || [], set: (ctx, list) => { lists.set(ctx.meta.chatId, list); } };
    const tools = createTools(noBridge, { todos });
    assert.ok(tools.defs.some((d) => d.name === TODO_WRITE) && tools.defs.some((d) => d.name === TODO_READ));
    const out = {};
    const a = { meta: { chatId: 'a' }, out };
    const r = await tools.run(TODO_WRITE, { todos: [{ content: '  Run   the tests ', status: 'in_progress' }, { content: 'Fix', status: 'pending' }] }, a);
    assert.equal(r.isError, false);
    assert.equal(out.via, 'page');
    assert.equal(r.content, 'To-do list (0 of 2 done):\n1. [~] Run the tests\n2. [ ] Fix');
    assert.deepEqual(lists.get('a'), [{ content: 'Run the tests', status: 'in_progress' }, { content: 'Fix', status: 'pending' }]);
    // Another agent has its own.
    assert.equal((await tools.run(TODO_READ, {}, { meta: { chatId: 'b' } })).content, 'The to-do list is empty.');
    assert.match((await tools.run('todo_read', {}, a)).content, /0 of 2 done/);
    assert.equal((await tools.run(TODO_WRITE, { todos: [{ content: 'x', status: 'done' }] }, a)).isError, true);
    assert.throws(() => todoList({ todos: 'x' }), ToolError);
    assert.throws(() => todoList({ todos: [{ content: '', status: 'pending' }] }), /no "content"/);
    assert.equal(formatTodos([{ content: 'a', status: 'completed' }]), 'To-do list (1 of 1 done):\n1. [x] a');
    // Without a store there are no to-do tools.
    assert.ok(!createTools(noBridge).defs.some((d) => d.name === TODO_WRITE));
    assert.equal(toolArgText({ name: TODO_WRITE, input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } }), '1 of 2 done · now: b');
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
