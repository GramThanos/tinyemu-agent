// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * ChoiceDialog.jsx — dialogs.choose(): a title, a text, and buttons that answer it
 * (Cancel and Escape answer null); dialogs.askText(): the same with a line to type in.
 */

import { useState } from 'react';
import { UI } from '../app/state.js';
import Modal from './Modal.jsx';

/* The line to type in, its name part selected (as file managers do for a rename). */
function TextAnswer({ c }) {
    const [v, setV] = useState(c.input.value);
    const focus = (el) => {
        if (!el || el.dataset.done) return;
        el.dataset.done = '1';
        el.focus();
        const dot = c.input.value.lastIndexOf('.');
        el.setSelectionRange(0, dot > 0 ? dot : c.input.value.length);
    };
    return (
        <form className="answer" onSubmit={(e) => { e.preventDefault(); c.resolve(v); }}>
            <input ref={focus} type="text" value={v} onChange={(e) => setV(e.target.value)} spellCheck={false} aria-label={c.title} />
            <div className="choices">
                <button type="submit" disabled={!v.trim()}>{c.input.okLabel}</button>
                <button type="button" onClick={() => c.resolve(null)}>Cancel</button>
            </div>
        </form>
    );
}

export default function ChoiceDialog() {
    const c = UI.choice;
    return (
        <Modal open={!!c} className="choice" onClose={() => c?.resolve(null)}>
            {c && (
                <>
                    <h3>{c.title}</h3>
                    <p>{c.text}</p>
                    {c.input && <TextAnswer key={c.title + c.input.value} c={c} />}
                    {!c.input && <div className="choices">
                        {c.options.map((o) => (
                            <button key={o.value} type="button" onClick={() => c.resolve(o.value)}>
                                {o.label}{o.hint && <small>{o.hint}</small>}
                            </button>
                        ))}
                        <button type="button" onClick={() => c.resolve(null)}>Cancel</button>
                    </div>}
                </>
            )}
        </Modal>
    );
}
