// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Tests of bash.js's console line editor (js/lineConsole.js): editing, running,
 * the directory in the prompt, history, Ctrl-C, typing ahead.
 * Run: node tests/lineConsole.test.mjs
 */

import assert from 'node:assert/strict';

import { createLineConsole } from '../js/lineConsole.js';

let passed = 0;
async function test(name, fn) {
    try { await fn(); passed++; } catch (e) {
        console.error(`FAIL ${name}\n`, e);
        process.exitCode = 1;
    }
}

const plain = (s) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
const tick = () => new Promise((r) => setTimeout(r, 0));

function make(run = async ({ command, onOutput }) => { onOutput(`ran ${command}\n`); return { rc: 0 }; }) {
    let out = '';
    const ran = [];
    const c = createLineConsole({
        banner: 'hi\n',
        write: (t) => { out += t; },
        run: (o) => { ran.push(o.command); return run(o); },
    });
    return { c, ran, out: () => plain(out), take: () => { const o = plain(out); out = ''; return o; } };
}

await test('a banner, a prompt with the directory, and a command that runs', async () => {
    const t = make();
    assert.equal(t.take(), 'hi\r\nbash.js:/workspace$ ');
    t.c.input('echo hi\r');
    await tick();
    assert.deepEqual(t.ran, ['echo hi']);
    assert.equal(t.take(), 'echo hi\r\nran echo hi\r\nbash.js:/workspace$ ');
});

await test('editing: backspace, arrows, home, paste with newlines', async () => {
    const t = make();
    t.c.input('ecxo');
    t.c.input('\x1b[D\x7fh');   // ← backspace h: echo
    t.c.input('\x1b[F hi\r');         // End
    await tick();
    t.c.input('a\nb\n');
    await tick(); await tick();
    assert.deepEqual(t.ran, ['echo hi', 'a', 'b']);
});

await test('the prompt follows the shell\'s directory; history with arrows', async () => {
    const t = make(async ({ command }) => ({ rc: 0, cwd: command === 'cd /tmp' ? '/tmp' : null }));
    t.c.input('cd /tmp\r');
    await tick();
    assert.match(t.take(), /bash\.js:\/tmp\$ $/);
    assert.equal(t.c.cwd, '/tmp');
    t.c.input('\x1b[A\r');   // ↑ Enter: the last command again
    await tick();
    assert.deepEqual(t.ran, ['cd /tmp', 'cd /tmp']);
    t.c.input('\x1b[A\x1b[B');   // ↑ ↓: back to the empty line
    t.c.input('\r');
    await tick();
    assert.equal(t.ran.length, 2);   // an empty line runs nothing
});

await test('Ctrl-C stops a running command; lines typed meanwhile wait their turn', async () => {
    let release;
    const t = make(({ command, signal }) => new Promise((resolve) => {
        if (command === 'sleep') signal.addEventListener('abort', () => resolve({ rc: 130 }));
        else if (command === 'slow') release = () => resolve({ rc: 0 });
        else resolve({ rc: 0 });
    }));
    t.c.input('sleep\r');
    await tick();
    assert.ok(t.c.running);
    t.c.input('\x03');
    await tick();
    assert.ok(!t.c.running);
    assert.match(t.take(), /\^C\r\nbash\.js:\/workspace\$ $/);
    t.c.input('slow\r');
    await tick();
    t.c.input('next\r');
    assert.deepEqual(t.ran, ['sleep', 'slow']);
    release();
    await tick(); await tick();
    assert.deepEqual(t.ran, ['sleep', 'slow', 'next']);
});

await test('output without a final newline is marked; a failure is shown', async () => {
    const t = make(async ({ command, onOutput }) => {
        if (command === 'bad') throw new Error('boom');
        onOutput('no newline');
        return { rc: 0 };
    });
    t.c.input('x\r');
    await tick();
    assert.match(t.take(), /no newline%\r\n/);
    t.c.input('bad\r');
    await tick();
    assert.match(t.take(), /boom\r\n/);
});

await test('a line that wraps is redrawn from its first row', () => {
    let out = '';
    const c = createLineConsole({ write: (t) => { out += t; }, run: async () => ({ rc: 0 }), cols: () => 20 });
    // The prompt, bash.js:/workspace$ , is 20 wide: it fills a row, and the line starts on the next.
    assert.ok(out.endsWith('\r\n'));
    c.input('x'.repeat(30));
    out = '';
    c.input('\x15');   // Ctrl-U: up two rows (the line's end is on the prompt's third), clear, prompt again
    assert.ok(out.startsWith('\x1b[2A\r\x1b[J'), JSON.stringify(out));
    c.input('abc');
    out = '';
    c.input('\x1b[D\x01');   // ← and Home: columns, set with G
    assert.equal(out, '\x1b[3G\x1b[1G');
});

console.log(process.exitCode ? `some tests FAILED (${passed} passed)` : `all ${passed} tests passed`);
