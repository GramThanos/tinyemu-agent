// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * ContextEngineeringSection.jsx — Settings → Context Engineering: how the agent
 * manages what is in the model's context, by the four usual groups of strategies
 * (write, select, compress, isolate; js/context.js), with ready-made presets.
 */

import { useEffect, useState } from 'react';
import { COMPACT_PROMPT } from '../../../js/compaction.js';
import {
    CONTEXT_LEVELS, CONTEXT_PRESETS, KEEP_RESULTS_OF, MEMORY_PATH, memoryPathOk, presetOf, presetValues,
} from '../../../js/context.js';
import { DELEGATE_TOOL, SCRATCHPAD_TOOL } from '../../../js/tools.js';
import { fmt, S } from '../../app/state.js';
import { setSettings, settings } from '../../app/settings.js';
import { openSettings } from '../../app/dialogs.js';
import { editContextNow } from '../../app/agents.js';
import { ses } from '../../app/sessions.js';
import { memoryOf, projectOf, refreshMemory } from '../../app/world.js';
import { Check, NumberSetting } from './controls.jsx';

const Level = ({ k }) => (
    <select value={settings[k]} onChange={(e) => setSettings({ [k]: Number(e.target.value) })}>
        {CONTEXT_LEVELS.map((n) => <option key={n} value={n}>{`${n}%`}</option>)}
    </select>
);

function Presets() {
    const current = presetOf(settings);
    return (
        <div className="toggles">
            <label>Preset <select value={current?.id ?? 'custom'} onChange={(e) => {
                const v = presetValues(e.target.value);
                if (v) setSettings(v);
            }}>
                {CONTEXT_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                <option value="custom" disabled>Custom</option>
            </select>
            <span className="hint">{current ? current.description : 'Your own combination of the settings below.'}</span></label>
        </div>
    );
}

/* The summarizer's prompt: the built-in one until edited. */
function SummaryPrompt() {
    const [text, setText] = useState(settings.compactPrompt ?? COMPACT_PROMPT);
    useEffect(() => setText(settings.compactPrompt ?? COMPACT_PROMPT), [settings.compactPrompt]);
    const save = (t) => setSettings({ compactPrompt: !t.trim() || t.trim() === COMPACT_PROMPT.trim() ? null : t });
    return (
        <details id="summaryPrompt">
            <summary>The summarizer&apos;s instructions{settings.compactPrompt ? ' (edited)' : ''}</summary>
            <p className="hint">The system prompt of the request that writes a summary. It gets the conversation as a transcript.</p>
            <textarea id="optSummaryPrompt" value={text} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={() => save(text)} />
            <div className="sysbar">
                <button type="button" disabled={!settings.compactPrompt} onClick={() => { setSettings({ compactPrompt: null }); setText(COMPACT_PROMPT); }}>Reset to the built-in prompt</button>
            </div>
        </details>
    );
}

/* Where the memory file is, and what was last read of it. */
function MemoryFile() {
    const [path, setPath] = useState(settings.memoryPath);
    const [, redraw] = useState(0);
    const p = projectOf(S.chat);
    const m = memoryOf(p);
    useEffect(() => {
        if (settings.memory) refreshMemory(p).then(() => redraw((n) => n + 1));
    }, [settings.memory, settings.memoryPath, p?.id]);
    const state = !settings.memory ? ''
        : !m || m.path !== settings.memoryPath ? 'not read yet'
            : m.text === null ? `no such file in ${p.name} yet: the agent ${settings.memoryWrite ? 'will make it when it has something to keep' : 'is told so'}`
                : `${fmt(m.text.length)} characters in ${p.name}, read at each message`;
    return (
        <>
            <label><Check k="memory" /> A project memory file, put in the system prompt of every chat in the project
                <input type="text" size={28} value={path} spellCheck={false} onChange={(e) => setPath(e.target.value)}
                    onBlur={() => {
                        const v = path.trim();
                        if (memoryPathOk(v)) setSettings({ memoryPath: v });
                        else setPath(settings.memoryPath);
                    }} />
                <span className="hint">(under /workspace; default {MEMORY_PATH}, the name other agents read too){state ? `. Now: ${state}.` : ''}</span></label>
            <div className="topts">
                <label><Check k="memoryWrite" /> the agent keeps it up to date with what it learns
                    <span className="hint">(off: it only reads it, as your instructions)</span></label>
            </div>
        </>
    );
}

function NowButtons() {
    const s = ses();
    const can = !!s?.agent && !s.running && s.chat.kind !== 'sub';
    return (
        <div className="sysbar">
            <button type="button" disabled={!can} title="In the open chat" onClick={() => editContextNow('clear')}>Clear old tool results now</button>
            <button type="button" disabled={!can} title="In the open chat" onClick={() => editContextNow('trim')}>Drop old exchanges now</button>
            <span className="hint">{can ? 'In the open chat, with the numbers above.' : 'Open a chat with a model, and wait for it to be idle.'}</span>
        </div>
    );
}

export default function ContextEngineeringSection() {
    const delegateOn = !settings.disabledTools.includes(DELEGATE_TOOL);
    return (
        <div id="setContextEng" className="dlg-pane page" role="tabpanel">
            <h2>Context Engineering</h2>
            <p className="hint">What the model sees is all it knows, and a long task fills its context window with old tool output,
                which costs tokens and distracts it. These strategies decide what goes into the context, what stays and what goes.
                They apply from the next check (before a message and between steps), in running turns too. The size of the window and
                how full it is are under <button type="button" className="linkbtn" onClick={() => openSettings('context')}>Context</button>.</p>
            <Presets />

            <h2>Compress: keep only what is needed</h2>
            <div className="toggles">
                <label><Check k="clearResults" /> Clear old tool results when the context reaches <Level k="clearAt" /> of the window
                    <span className="hint">(observation masking: the output of an old call is replaced by a short note, and the call itself
                    stays, so the model knows what it did and can run it again. No extra request)</span></label>
                <div className="topts">
                    <label>keep the latest <NumberSetting k="clearKeep" size={4} /> results</label>
                    <label>clear only results of at least <NumberSetting k="clearMinChars" size={7} step={100} /> characters</label>
                    <span className="hint">{`Never cleared: ${KEEP_RESULTS_OF.join(', ')}.`}</span>
                </div>
                <label><Check k="compactAuto" /> When the context reaches <Level k="compactAt" /> of the window, less room for a reply,
                    <select value={settings.compactMethod} onChange={(e) => setSettings({ compactMethod: e.target.value })}>
                        <option value="summarize">summarize the conversation</option>
                        <option value="trim">drop the oldest exchanges</option>
                    </select></label>
                <div className="topts">
                    {settings.compactMethod === 'summarize'
                        ? <label>keep the last <NumberSetting k="compactKeepTurns" size={3} /> exchanges as they were
                            <span className="hint">(0: summarize everything. An exchange is one of your messages and all the agent did for it;
                            fewer are kept when they would take more than half of the room)</span></label>
                        : <label>keep the last <NumberSetting k="trimKeepTurns" size={3} /> exchanges
                            <span className="hint">(a sliding window: no extra request, but what is dropped is gone. A summary at the start
                            stays; when nothing can be dropped, it summarizes instead)</span></label>}
                </div>
                <span className="hint">Summarizing (compaction) asks the same model, without tools, to write a summary that takes the
                    conversation&apos;s place. Files are not affected.</span>
                <SummaryPrompt />
                <NowButtons />
            </div>

            <h2>Write: keep things outside the window</h2>
            <div className="toggles">
                <label><Check k="scratchpad" /> Give the agent a scratchpad
                    <span className="hint">(the <code>{SCRATCHPAD_TOOL}</code> tool: notes per chat, outside the conversation, for the plan,
                    decisions and findings. Each sub-agent has its own. Its to-do list works the same way)</span></label>
                <MemoryFile />
            </div>

            <h2>Select: bring back what matters</h2>
            <div className="toggles">
                <label><Check k="carryNotes" /> Show the agent its scratchpad and its to-do list again after a summary or a trim</label>
                <label><Check k="keepFirst" /> Keep your first message word for word through summaries and trims
                    <span className="hint">(a summary may blur exactly what was asked; up to 8,000 characters of it. A sub-agent always
                    keeps its task)</span></label>
                <span className="hint">Skills are loaded only when the agent asks for one, and a mode offers only the tools it needs
                    (<button type="button" className="linkbtn" onClick={() => openSettings('modes')}>Modes</button>): fewer tool
                    definitions take less room and confuse the model less.</span>
            </div>

            <h2>Isolate: split the work</h2>
            <div className="toggles">
                <span className="hint">{`A sub-agent (the ${DELEGATE_TOOL} tool, ${delegateOn ? 'on' : 'off'} in `}
                    <button type="button" className="linkbtn" onClick={() => openSettings('tools')}>Tools</button>
                    ) works in a context of its own and gives back only its report, so a broad search or a side task doesn&apos;t fill
                    the main conversation. Long command output stays in the VM: the model gets its last lines.</span>
                <label>At most <NumberSetting k="subMaxConcurrent" size={3} /> sub-agents at once, <NumberSetting k="subMaxSteps" size={5} /> steps
                    each; keep the last <NumberSetting k="bashKeepLines" size={7} /> lines of a command&apos;s output</label>
            </div>

            <details>
                <summary>Further reading</summary>
                <ul>
                    <li><a href="https://www.langchain.com/blog/context-engineering-for-agents" target="_blank" rel="noopener noreferrer">LangChain: Context engineering for agents</a> (write, select, compress, isolate)</li>
                    <li><a href="https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents" target="_blank" rel="noopener noreferrer">Anthropic: Effective context engineering for AI agents</a> (compaction, note-taking, sub-agents)</li>
                    <li><a href="https://www.dbreunig.com/2025/06/26/how-to-fix-your-context.html" target="_blank" rel="noopener noreferrer">Drew Breunig: How to fix your context</a> (poisoning, distraction, confusion, clash)</li>
                </ul>
            </details>
        </div>
    );
}
