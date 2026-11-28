// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * ContextSection.jsx — Settings → Context: the model's context window, how full
 * it is, and what was done to it. How it is managed is Context Engineering's.
 */

import { useState } from 'react';
import { fmt, S } from '../../app/state.js';
import { setSettings, settings, windowOf } from '../../app/settings.js';
import { ses } from '../../app/sessions.js';
import { openSettings } from '../../app/dialogs.js';

function ContextStats() {
    const a = ses().agent;
    const info = a?.contextInfo();
    if (!info) return <dl id="contextStats" className="kvs"><dt>Conversation</dt><dd>none yet: connect a model</dd></dl>;
    const c = S.chat.compactions;
    const pct = info.limit ? Math.min(100, Math.round((info.used / info.limit) * 100)) : 0;
    const w = windowOf(a.provider);
    const last = info.last;
    const why = (r) => ({ auto: 'automatic', overflow: 'the model reported the context was full', manual: 'by hand' }[r] || r);
    const how = last && `${last.method === 'trim' ? `trimmed (${last.dropped} exchanges dropped)` : 'summarized'}, ${why(last.reason)}`;
    const clear = info.lastClear;
    const rows = [
        ['Window', `${fmt(w.tokens)} tokens (${w.source})`],
        ['In use', `${info.estimated ? '~' : ''}${fmt(info.used)} tokens, ${pct}%` + (info.estimated ? ' (estimate until the next response)' : ' (at the last response)')],
        ['Compacts at', settings.compactAuto
            ? `${fmt(info.trigger)} tokens: ${settings.compactAt}% of the window${a.provider.maxOutput ? ', less room for a reply' : ''}, by ${settings.compactMethod === 'trim' ? 'dropping old exchanges' : 'summarizing'}`
            : 'never by itself (off)'],
        ['Clears results', settings.clearResults ? `from ${settings.clearAt}% of the window; ${info.clears} time${info.clears === 1 ? '' : 's'} by this agent` : 'never by itself (off)'],
        ['Compactions', `${c.main} in this conversation, ${c.sub} by sub-agents`],
        ...(last ? [['Last', `${new Date(last.at).toLocaleTimeString()}, ${how}: ${fmt(last.before)} → `
            + (last.measured === null ? `~${fmt(last.after)} (estimate)` : `${fmt(last.measured)}`) + ' tokens']] : []),
        ...(clear ? [['Last clear', `${new Date(clear.at).toLocaleTimeString()}, ${why(clear.reason)}: ${clear.cleared} results, ${fmt(clear.chars)} characters`]] : []),
    ];
    return <dl id="contextStats" className="kvs">{rows.map(([k, v]) => [<dt key={`${k}-t`}>{k}</dt>, <dd key={`${k}-d`}>{v}</dd>])}</dl>;
}

export default function ContextSection() {
    const [windowText, setWindowText] = useState(settings.contextWindow ? String(settings.contextWindow) : '');
    return (
        <div id="setContext" className="dlg-pane page" role="tabpanel">
            <h2>Context</h2>
            <p className="hint">The model&apos;s context window and how full it is. When and how the agent frees room in it
                (summaries, dropping old exchanges, clearing old tool output, a scratchpad, a memory file) is
                under <button type="button" className="linkbtn" onClick={() => openSettings('contextEng')}>Context Engineering</button>.</p>
            <div className="toggles">
                <label>Context window <input type="number" min={1000} step={1000} size={9} placeholder="the model's" value={windowText}
                    onChange={(e) => setWindowText(e.target.value)}
                    onBlur={() => {
                        const n = parseInt(windowText, 10);
                        const v = Number.isInteger(n) && n >= 1000 ? n : null;
                        setSettings({ contextWindow: v });
                        setWindowText(v ? String(v) : '');
                    }} /> tokens
                    <span className="hint">(leave empty to use what the model reports)</span></label>
            </div>
            <h2>The open chat</h2>
            <ContextStats />
        </div>
    );
}
