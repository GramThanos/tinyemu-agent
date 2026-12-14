// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * lineConsole.js — a console for bash.js, which has no terminal of its own: the
 * page's terminal sends keys here, this edits a line (a prompt with the shell's
 * directory, the cursor, history), and Enter runs it in a bash.js shell of its
 * own, the console's, streaming the output back. What it writes is for a terminal
 * emulator: lines end in CRLF, and the cursor moves with escape codes.
 *
 * Keys: Enter runs; Backspace, Delete, ←, →, Home, End, Ctrl-A, Ctrl-E edit; ↑ ↓
 * history; Ctrl-C stops the running command (or drops the line); Ctrl-U clears the
 * line; Ctrl-L clears the screen. Lines typed while a command runs wait their turn.
 */

'use strict';

const HISTORY_MAX = 200;

/**
 * @param {object} o
 * @param {(o: { command: string, cwd: string, signal: AbortSignal, onOutput: (text: string) => void }) =>
 *          Promise<{ rc: number, cwd?: string|null }>} o.run   runs a command line
 * @param {(text: string) => void} o.write   where the terminal's output goes
 * @param {string} [o.cwd]                   the directory it starts in
 * @param {string} [o.banner]                written first
 * @param {() => number} [o.cols]           the terminal's width (80 if unknown), for lines that wrap
 */
export function createLineConsole({ run, write, cwd = '/workspace', banner = '', cols = () => 80 }) {
    let line = '';
    let pos = 0;               // the cursor, in line
    let cur = 0;               // where the terminal's cursor is, in line
    const history = [];
    let at = 0;                // history position: history.length is the line being typed
    let draft = '';            // the line being typed, while browsing history
    let running = null;        // the running command's AbortController
    const queued = [];         // lines typed meanwhile
    let pending = '';          // an escape sequence split across inputs

    const crlf = (s) => s.replace(/\r?\n/g, '\r\n');
    const promptText = () => `\x1b[32mbash.js\x1b[0m:\x1b[34m${cwd}\x1b[0m$ `;
    const promptLen = () => `bash.js:${cwd}$ `.length;
    const width = () => Math.max(10, cols() | 0 || 80);
    // Row and column of line[i] on screen, from the prompt's first row.
    const place = (i) => { const n = promptLen() + i, w = width(); return [Math.floor(n / w), n % w]; };
    // At the right edge a terminal waits to wrap; a newline puts the cursor where place() says.
    const settle = () => { if (place(cur)[1] === 0) write('\r\n'); };
    const moveTo = (i) => {
        const [r0] = place(cur);
        const [r1, c1] = place(i);
        write(`${r1 < r0 ? `\x1b[${r0 - r1}A` : r1 > r0 ? `\x1b[${r1 - r0}B` : ''}\x1b[${c1 + 1}G`);
        cur = i;
    };
    const prompt = () => { write(promptText()); cur = 0; settle(); };
    // Redraw the prompt and line, from the prompt's first row, with the cursor at pos.
    const redraw = (prefix = null) => {
        const up = place(cur)[0];
        write(prefix ?? `${up ? `\x1b[${up}A` : ''}\r\x1b[J`);
        write(promptText() + line);
        cur = line.length;
        settle();
        moveTo(pos);
    };
    const setLine = (s) => { line = s; pos = s.length; redraw(); };

    async function execute(command) {
        if (command.trim()) {
            if (history.at(-1) !== command) history.push(command);
            if (history.length > HISTORY_MAX) history.shift();
        }
        at = history.length;
        draft = '';
        if (!command.trim()) { prompt(); return; }
        running = new AbortController();
        let atLineStart = true;
        try {
            const r = await run({
                command, cwd, signal: running.signal,
                onOutput: (t) => { if (t) { write(crlf(t)); atLineStart = /\n$/.test(t); } },
            });
            if (r?.cwd) cwd = r.cwd;
            if (running.signal.aborted) write(`${atLineStart ? '' : '\r\n'}^C\r\n`);
            else if (!atLineStart) write('\x1b[7m%\x1b[0m\r\n');   // output without a final newline, as zsh marks it
        } catch (e) {
            write(`${atLineStart ? '' : '\r\n'}\x1b[31m${crlf(String(e?.message || e))}\x1b[0m\r\n`);
        } finally {
            running = null;
        }
        if (queued.length) {
            const next = queued.shift();
            prompt();
            write(`${next}\r\n`);
            return execute(next);
        }
        prompt();
        if (line) redraw();
    }

    function enter() {
        const command = line;
        if (!running) moveTo(line.length);
        line = '';
        pos = 0;
        if (running) { queued.push(command); return; }
        write('\r\n');
        execute(command);
    }

    function key(k) {
        switch (k) {
            case '\r': case '\n': enter(); return;
            case '\x03':   // Ctrl-C
                if (running) { running.abort(); queued.length = 0; line = ''; pos = 0; return; }
                moveTo(line.length); write('^C\r\n'); line = ''; pos = 0; at = history.length; prompt(); return;
            case '\x7f': case '\b':
                if (running) { line = line.slice(0, -1); pos = line.length; return; }
                if (pos > 0) { line = line.slice(0, pos - 1) + line.slice(pos); pos--; redraw(); }
                return;
            case '\x1b[3~':   // Delete
                if (!running && pos < line.length) { line = line.slice(0, pos) + line.slice(pos + 1); redraw(); }
                return;
            case '\x15': if (!running) setLine(''); else { line = ''; pos = 0; } return;   // Ctrl-U
            case '\x0c': if (!running) redraw('\x1b[H\x1b[2J'); else write('\x1b[H\x1b[2J'); return;   // Ctrl-L
            case '\x1b[D': case '\x02': if (!running && pos > 0) moveTo(--pos); return;
            case '\x1b[C': case '\x06': if (!running && pos < line.length) moveTo(++pos); return;
            case '\x1b[H': case '\x1bOH': case '\x01': if (!running) moveTo(pos = 0); return;
            case '\x1b[F': case '\x1bOF': case '\x05': if (!running) moveTo(pos = line.length); return;
            case '\x1b[A': case '\x1bOA':   // ↑
                if (running || at === 0) return;
                if (at === history.length) draft = line;
                setLine(history[--at]);
                return;
            case '\x1b[B': case '\x1bOB':   // ↓
                if (running || at >= history.length) return;
                at++;
                setLine(at === history.length ? draft : history[at]);
                return;
            default:
                if (k.startsWith('\x1b') || k < ' ') return;   // other keys: ignored
                line = line.slice(0, pos) + k + line.slice(pos);
                pos += k.length;
                if (running) return;   // typed ahead: shown when it runs
                if (pos === line.length) { write(k); cur = pos; settle(); } else redraw();
        }
    }

    if (banner) write(crlf(banner));
    prompt();

    return {
        /** Keys, or pasted text, from the terminal. */
        input(data) {
            let s = pending + String(data);
            pending = '';
            while (s) {
                let k;
                if (s[0] === '\x1b') {
                    const m = /^\x1b(\[[0-9;]*[~A-Za-z]|O[A-Za-z])/.exec(s);
                    if (!m) {
                        if (s.length < 6 && /^\x1b(\[[0-9;]*|O)?$/.test(s)) { pending = s; return; }   // the rest comes next
                        k = '\x1b';
                    } else k = m[0];
                } else if (s.startsWith('\r\n')) k = '\r';
                else {
                    // Printable text runs together; a control character is a key of its own.
                    k = /^[^\x00-\x1f\x7f]+/.exec(s)?.[0] || s[0];
                }
                s = s.slice(k === '\r' && s.startsWith('\r\n') ? 2 : k.length);
                key(k);
            }
        },
        /** Stop the running command. */
        stop() { running?.abort(); },
        get running() { return !!running; },
        get cwd() { return cwd; },
    };
}
