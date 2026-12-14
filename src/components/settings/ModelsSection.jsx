// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * ModelsSection.jsx — Settings → Models: the providers, each with its key (or URL)
 * and the models it offers. Keys are kept in this browser and only ever go to
 * their own provider (a changed key or URL loads it afresh: connections.forget).
 */

import { useEffect, useRef, useState } from 'react';
import { addModel, applyListing, canAddModels, listModels, MODEL_LIMITS, removeModel, PROVIDER_TYPES, providerShape, takesExtraBody, typeOf, modelTakesImages } from '../../../js/providerStore.js';
import { EXTRA_BODY_VARS, parseExtraBody } from '../../../js/extraBody.js';
import { hasWebGPU } from '../../../js/providers/webllm.js';
import { S, short } from '../../app/state.js';
import { connections, localBaseURL, saveProviders, setModelSettings, setProviderExtraBody } from '../../app/models.js';
import Icon from '../Icon.jsx';

const listing = new Map();   // provider id -> AbortController of its listing

function save() {
    if (!saveProviders()) alert('This browser has no storage for the providers, so they last until the page reloads.');
}

/* What a reply may take when nothing is set, per wire format (js/providers). */
const DEFAULT_OUTPUT = { claude: '64000', webllm: '2048', openai: 'server default' };

/* Extra request fields as the user edits them: pretty JSON, or empty. */
const extraText = (v) => (v ? JSON.stringify(v, null, 2) : '');
const EXTRA_EXAMPLE = '{ "params": { "num_ctx": "{{VAR_CONTEXT_WINDOW}}" } }';
const EXTRA_HINT = `${Object.keys(EXTRA_BODY_VARS).map((k) => `{{VAR_${k}}}`).join(', ')} are filled in; a field whose variable isn't set isn't sent.`;
const EXTRA_TITLE = Object.entries(EXTRA_BODY_VARS).map(([k, v]) => `{{VAR_${k}}}: ${v}`).join('\n');
const extraError = (text) => { try { parseExtraBody(text); return ''; } catch (e) { return e.message; } };

/* One model's own settings, over what its provider listed: shown under its row. */
function ModelSettings({ p, m, kind, onClose }) {
    const own = p.modelSettings?.[m.id] || {};
    const [v, setV] = useState({ label: own.label ?? '', contextWindow: own.contextWindow ?? '', maxOutput: own.maxOutput ?? '',
        temperature: own.temperature ?? '', images: own.images === true ? 'on' : own.images === false ? 'off' : '', extraBody: extraText(own.extraBody) });
    // What the listing says about images, for the "as listed" choice.
    const listed = modelTakesImages({ ...p, modelSettings: {} }, m.id);
    const known = kind === 'claude' || typeof m.vision === 'boolean';
    const [note, setNote] = useState('');
    const extraBad = kind === 'webllm' ? '' : extraError(v.extraBody);
    const bad = Object.entries(MODEL_LIMITS).filter(([k, [min, max]]) => {
        if (v[k] === '' || v[k] === null) return false;
        const n = Number(v[k]);
        return !Number.isFinite(n) || n < min || n > max;
    }).map(([k]) => k);
    const field = (k, label, props, hint) => (
        <label key={k}>
            <span>{label}</span>
            <input {...props} value={v[k]} className={bad.includes(k) ? 'bad' : undefined}
                onChange={(e) => { setV({ ...v, [k]: e.target.value }); setNote(''); }} />
            {hint && <small>{hint}</small>}
        </label>
    );
    const save = () => {
        if (bad.length || extraBad) return;
        setModelSettings(p, m.id, v);
        setNote('Saved: chats on this model use it from their next message.');
    };
    const reset = () => {
        setModelSettings(p, m.id, null);
        setV({ label: '', contextWindow: '', maxOutput: '', temperature: '', images: '', extraBody: '' });
        setNote('Back to what the provider says.');
    };
    return (
        <div className="modelset" role="group" aria-label={`Settings of ${m.id}`}>
            {field('label', 'Name', { placeholder: m.label.replace(/\s*\([^)]*\)$/, '') || m.id, maxLength: 80 })}
            {field('contextWindow', 'Context window', { type: 'number', min: 1000, step: 1000, placeholder: m.contextWindow ? String(m.contextWindow) : 'unknown' },
                kind === 'webllm' ? 'tokens; applies when the model next loads' : 'tokens; what the context meter and compaction count against')}
            {field('maxOutput', 'Max response', { type: 'number', min: 1, step: 256, placeholder: DEFAULT_OUTPUT[kind] || '' },
                'tokens a reply may take, thinking included')}
            {kind !== 'claude' && field('temperature', 'Temperature', { type: 'number', min: 0, max: 2, step: 0.1, placeholder: kind === 'webllm' ? '0.2' : 'server default' },
                '0 to 2; some reasoning models refuse it')}
            {kind !== 'webllm' && (
                <label>
                    <span>Images</span>
                    <select value={v.images} onChange={(e) => { setV({ ...v, images: e.target.value }); setNote(''); }}>
                        <option value="">{`${known ? 'As listed' : 'Default'}: ${listed ? 'takes images' : 'text only'}`}</option>
                        <option value="on">Takes images</option>
                        <option value="off">Text only</option>
                    </select>
                    <small>whether images you attach are sent to it to see (Settings → Agent has the options)</small>
                </label>
            )}
            {kind !== 'webllm' && (
                <label className="wide">
                    <span>Extra request fields</span>
                    <textarea rows={3} spellCheck={false} value={v.extraBody} className={extraBad ? 'bad' : undefined} title={EXTRA_TITLE}
                        placeholder={p.extraBody ? `over the provider's ${JSON.stringify(p.extraBody)}` : EXTRA_EXAMPLE}
                        onChange={(e) => { setV({ ...v, extraBody: e.target.value }); setNote(''); }} />
                    <small>a JSON object added to each request, merged over the provider's own; {EXTRA_HINT}</small>
                </label>
            )}
            <div className="row">
                <button type="button" disabled={bad.length > 0 || !!extraBad} onClick={save}>Save</button>
                <button type="button" disabled={!p.modelSettings?.[m.id]} onClick={reset} title="Forget this model's own settings">Reset</button>
                <button type="button" className="ghost" onClick={onClose}>Close</button>
                <span className="pnote">{bad.length ? `Out of range: ${bad.join(', ')}` : extraBad ? `Extra request fields: ${extraBad}` : note}</span>
            </div>
        </div>
    );
}

function ProviderCard({ p, focus }) {
    const [editing, setEditing] = useState(null);   // the model whose settings are open
    const t = typeOf(p);
    const [filter, setFilter] = useState('');
    const [status, setStatus] = useState(null);   // the listing's state, else the count
    const [busy, setBusy] = useState(false);
    const [newId, setNewId] = useState('');   // a model id to add, one the listing lacks
    const [extra, setExtra] = useState(() => extraText(p.extraBody));   // the request fields as typed
    const [extraNote, setExtraNote] = useState('');
    const saveExtra = () => {
        if (extra.trim() === extraText(p.extraBody)) { setExtraNote(''); return; }
        try {
            if (!setProviderExtraBody(p, extra)) alert('This browser has no storage for the providers, so they last until the page reloads.');
            setExtra(extraText(p.extraBody));
            setExtraNote('Saved: chats on its models send them from their next message.');
        } catch (e) { setExtraNote(`Not saved: ${e.message}.`); }
    };
    const first = useRef(null);
    useEffect(() => { if (focus) first.current?.focus(); }, [focus]);
    const remove = () => {
        if (!confirm(`Remove ${p.label}${p.apiKey ? ' and its API key' : ''} from this browser? Chats using its models need another model.`)) return;
        S.providers = S.providers.filter((x) => x !== p);
        connections.forget(p.id);
        save();
    };
    const list = async () => {
        if (t.kind === 'webllm') return;
        listing.get(p.id)?.abort();
        const ctl = new AbortController();
        listing.set(p.id, ctl);
        setBusy(true);
        setStatus('listing models…');
        try {
            let claudeBaseURL;
            try { claudeBaseURL = localBaseURL(); } catch { /* none */ }
            const listed = await listModels(p, { signal: ctl.signal, claudeBaseURL });
            if (ctl.signal.aborted) return;
            applyListing(p, listed);
            setStatus(listed.length ? `${p.enabled.length} of ${p.models.length} offered: tick the ones chats should offer` : 'no chat models listed');
            connections.forget(p.id);
            save();
        } catch (e) {
            if (ctl.signal.aborted) return;
            // fetch() reports an unreachable server and a CORS refusal the same way.
            const hint = !(e instanceof TypeError) || !t.custom ? ''
                : t.cors ? ` Check that it runs and allows this page (${location.origin}): ${t.cors}.`
                    : ' Check that the server runs and allows requests from this page (CORS).';
            setStatus(`Could not list the models: ${e.message}.${hint}`);
        } finally {
            if (listing.get(p.id) === ctl) listing.delete(p.id);
            setBusy(false);
        }
    };
    const add = () => {
        const id = newId.trim();
        const why = addModel(p, id);
        if (why) { setStatus(`Could not add it: ${why}.`); return; }
        setStatus(`${id} added and offered`);
        setNewId('');
        save();
    };
    const q = filter.trim().toLowerCase();
    const shown = p.models.filter((m) => !q || `${m.id} ${m.label}`.toLowerCase().includes(q));
    const field = (label, input) => [<span key={`${label}-l`} className="pnote">{label}</span>, <span key={`${label}-i`} style={{ display: 'contents' }}>{input}</span>];
    return (
        <div className="provider">
            <div className="phead">
                <b>{p.label}</b><span className="pnote">{t.label}</span>
                <button type="button" className="danger" onClick={remove}><Icon name="trash" size={12} />Remove</button>
            </div>
            <div className="pfields">
                {field('Name', <input ref={first} defaultValue={p.label}
                    onBlur={(e) => { p.label = e.target.value.trim() || t.label; save(); }} />)}
                {t.custom && field('API URL', <input type="url" placeholder={t.defaultURL || 'http://localhost:8080/v1'} defaultValue={p.baseURL || ''}
                    onBlur={(e) => { p.baseURL = e.target.value.trim(); connections.forget(p.id); save(); }} />)}
                {/* A key belongs to this provider only; a change loads it afresh. */}
                {(t.key || t.custom) && field(t.custom ? 'API key (if any)' : 'API key', <input type="password" autoComplete="off"
                    placeholder="kept in this browser" defaultValue={p.apiKey || ''}
                    onBlur={(e) => { const v = e.target.value.trim(); if (v !== (p.apiKey || '')) { p.apiKey = v; connections.forget(p.id); save(); } }} />)}
                {takesExtraBody(p) && field('Extra request fields', <textarea rows={extra.includes('\n') ? 4 : 1} spellCheck={false} value={extra}
                    className={extraNote.startsWith('Not') ? 'bad' : undefined} title={EXTRA_TITLE} aria-describedby={`extra-${p.id}`}
                    placeholder={`optional, such as ${EXTRA_EXAMPLE}`}
                    onChange={(e) => { setExtra(e.target.value); setExtraNote(''); }} onBlur={saveExtra} />)}
            </div>
            {takesExtraBody(p) && <p className="pnote" id={`extra-${p.id}`}>{extraNote
                || `Extra request fields: a JSON object added to each request to this provider; a model's settings button can add its own. ${EXTRA_HINT}`}</p>}
            <div className="row">
                <button type="button" disabled={busy} onMouseDown={(e) => e.currentTarget.focus()} onClick={list}>{t.kind === 'webllm' ? 'Models' : 'List models'}</button>
                <span className="pnote">{status || (p.models.length ? `${p.enabled.length} of ${p.models.length} offered` : 'press List models, or add one by its id')}</span>
                {p.models.length >= 12 && <input placeholder="filter" size={14} value={filter} onChange={(e) => setFilter(e.target.value)} />}
            </div>
            {canAddModels(p) && (
                <form className="row" onSubmit={(e) => { e.preventDefault(); add(); }}>
                    <input placeholder="a model id the list doesn't have" aria-label={`Model id to add to ${p.label}`} size={30}
                        spellCheck={false} autoComplete="off" value={newId} onChange={(e) => setNewId(e.target.value)} />
                    <button type="submit" disabled={!newId.trim()}><Icon name="add" size={12} />Add model</button>
                </form>
            )}
            {p.models.length > 0 && (
                <div className="models">
                    {shown.map((m) => {
                        const own = p.modelSettings?.[m.id];
                        const ctx = own?.contextWindow ?? m.contextWindow;
                        return [
                            <div key={m.id} className="mrow">
                                <label>
                                    <input type="checkbox" checked={p.enabled.includes(m.id)} onChange={(e) => {
                                        p.enabled = p.enabled.filter((x) => x !== m.id);
                                        if (e.target.checked) p.enabled.push(m.id);
                                        setStatus(null);
                                        save();
                                    }} />
                                    {own?.label || m.label}{' '}
                                    <small>{[own?.label || m.label !== m.id ? m.id : '', ctx ? `${short(ctx)} context` : '',
                                        own?.maxOutput ? `${short(own.maxOutput)} out` : '', Number.isFinite(own?.temperature) ? `temp ${own.temperature}` : '',
                                        modelTakesImages(p, m.id) ? 'images' : '',
                                        own ? 'your settings' : '', m.added ? 'added by you' : ''].filter(Boolean).join(' · ')}</small>
                                </label>
                                <button type="button" className={`mset${own ? ' on' : ''}`} aria-expanded={editing === m.id}
                                    title={`This model's own settings: name, context window, response size${t.kind !== 'claude' ? ', temperature' : ''}${t.kind !== 'webllm' ? ', images' : ''}`}
                                    aria-label={`Settings of ${m.id}`} onClick={() => setEditing(editing === m.id ? null : m.id)}><Icon name="settings" size={12} /></button>
                                {m.added && <button type="button" className="mset" title="Remove this model you added" aria-label={`Remove ${m.id}`}
                                    onClick={() => { removeModel(p, m.id); if (editing === m.id) setEditing(null); setStatus(null); save(); }}><Icon name="close" size={12} /></button>}
                            </div>,
                            editing === m.id && <ModelSettings key={`${m.id}-set`} p={p} m={m} kind={t.kind} onClose={() => setEditing(null)} />,
                        ];
                    })}
                </div>
            )}
        </div>
    );
}

export default function ModelsSection() {
    const [type, setType] = useState(PROVIDER_TYPES[0].type);
    const [webgpu, setWebgpu] = useState(true);
    const [focus, setFocus] = useState(null);
    useEffect(() => { hasWebGPU().then(setWebgpu); }, []);
    const add = () => {
        const t = PROVIDER_TYPES.find((x) => x.type === type);
        if (!t) return;
        let id = t.type;
        for (let n = 2; S.providers.some((p) => p.id === id); n++) id = `${t.type}-${n}`;
        const p = providerShape({ id, type: t.type, label: t.label });
        // WebLLM's models are known without asking: offer them all.
        if (t.kind === 'webllm') p.enabled = p.models.map((m) => m.id);
        S.providers.push(p);
        setFocus(p.id);
        save();
    };
    return (
        <div className="dlg-pane page" role="tabpanel">
            <h2>Providers</h2>
            <p className="hint">Set up the providers you use, then tick the models each one should offer. Every chat picks one
                of them in its message box. Keys are kept in this browser and only ever go to their own provider.</p>
            <div id="providerList">
                {!S.providers.length && <p className="hint">No providers yet. Pick one below and press Add provider: Claude, OpenAI, Gemini, OpenRouter, Mistral,
                    Groq, DeepSeek, xAI, Moonshot, Together, Fireworks, Cerebras, DeepInfra, Hugging Face, Ollama or LM Studio on
                    this computer, any other OpenAI-compatible server (llama.cpp, vLLM), or a model run in this browser with WebGPU.</p>}
                {S.providers.map((p) => <ProviderCard key={p.id} p={p} focus={focus === p.id} />)}
            </div>
            <div className="row">
                <select id="providerType" aria-label="Kind of provider" value={type} onChange={(e) => setType(e.target.value)}>
                    {[['Cloud APIs', (t) => !t.custom && t.kind !== 'webllm'], ['On this computer', (t) => t.local],
                        ['Other', (t) => (t.custom && !t.local) || t.kind === 'webllm']].map(([group, has]) => (
                        <optgroup key={group} label={group}>
                            {PROVIDER_TYPES.filter(has).map((t) => (
                                <option key={t.type} value={t.type} disabled={t.type === 'webllm' && !webgpu}>
                                    {t.label}{t.type === 'webllm' && !webgpu ? ' — no WebGPU here' : ''}</option>
                            ))}
                        </optgroup>
                    ))}
                </select>
                <button id="providerAdd" onClick={add}><Icon name="add" size={12} />Add provider</button>
            </div>
        </div>
    );
}
