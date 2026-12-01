// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * extraBody.js — the user's own fields added to every request a provider sends
 * (Settings → Models): a JSON object per provider, and one per model over it, such
 * as Open WebUI's or Ollama's `{ "params": { "num_ctx": "{{VAR_CONTEXT_WINDOW}}" } }`.
 *
 * A string may hold {{VAR_NAME}} placeholders, filled at each request from the
 * model's settings (EXTRA_BODY_VARS). A string that is one placeholder alone takes
 * the value as it is (a number stays a number); a placeholder with no value drops
 * its field, so nothing that isn't set is sent. The fields that carry the
 * conversation itself can't be replaced (PROTECTED).
 */

'use strict';

export const EXTRA_BODY_MAX = 4000;   // characters of JSON per object

/* Fields the page owns: replacing them would break the conversation or the stream. */
const PROTECTED = new Set(['model', 'messages', 'system', 'tools', 'stream', 'stream_options']);

/* The variables a template may use, for the help text. */
export const EXTRA_BODY_VARS = {
    CONTEXT_WINDOW: 'the context window, in tokens',
    MAX_OUTPUT: 'the max response, in tokens',
    TEMPERATURE: 'the temperature',
    EFFORT: 'the thinking level',
    MODEL_ID: "the model's id",
};

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * An object as kept: a JSON object (from text or as is) of at most EXTRA_BODY_MAX
 * characters, without the page's own fields. Throws with the reason when it isn't
 * one; empty is null.
 */
export function parseExtraBody(value) {
    if (value == null || (typeof value === 'string' && !value.trim())) return null;
    let v = value;
    if (typeof v === 'string') {
        try { v = JSON.parse(v); } catch (e) { throw new Error(`not JSON: ${e.message}`); }
    }
    if (!isObject(v)) throw new Error('it must be a JSON object, like { "params": { … } }');
    const own = Object.keys(v).filter((k) => PROTECTED.has(k));
    if (own.length) throw new Error(`the page sets ${own.join(', ')} itself`);
    if (JSON.stringify(v).length > EXTRA_BODY_MAX) throw new Error(`at most ${EXTRA_BODY_MAX} characters`);
    return Object.keys(v).length ? v : null;
}

/** Like parseExtraBody, but null for anything that isn't one (loading saved records). */
export function extraBodyShape(value) {
    try { return parseExtraBody(value); } catch { return null; }
}

/** A model's object over its provider's: objects merge, anything else replaces. */
export function mergeExtraBody(base, over) {
    if (!isObject(base)) return isObject(over) ? over : null;
    if (!isObject(over)) return base;
    const out = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = isObject(v) && isObject(out[k]) ? mergeExtraBody(out[k], v) : v;
    return out;
}

const DROP = Symbol('drop');
const ONE = /^\{\{VAR_([A-Z0-9_]+)\}\}$/;
const ANY = /\{\{VAR_([A-Z0-9_]+)\}\}/g;
const has = (vars, name) => vars[name] !== null && vars[name] !== undefined && vars[name] !== '';

function fill(v, vars) {
    if (typeof v === 'string') {
        const one = ONE.exec(v);
        if (one) return has(vars, one[1]) ? vars[one[1]] : DROP;
        let missing = false;
        const s = v.replace(ANY, (all, name) => (has(vars, name) ? String(vars[name]) : (missing = true, all)));
        return missing ? DROP : s;
    }
    if (Array.isArray(v)) return v.map((x) => fill(x, vars)).filter((x) => x !== DROP);
    if (isObject(v)) {
        const out = {};
        for (const [k, x] of Object.entries(v)) {
            const f = fill(x, vars);
            if (f !== DROP) out[k] = f;
        }
        return out;
    }
    return v;
}

/**
 * The fields to add to one request: the template with its placeholders filled.
 * @param {object|null} template
 * @param {Object<string,*>} vars  { CONTEXT_WINDOW: 32768, ... }; null/'' is unset
 * @returns {object}
 */
export function renderExtraBody(template, vars = {}) {
    if (!isObject(template)) return {};
    const out = fill(template, vars);
    for (const k of PROTECTED) delete out[k];
    return out;
}

/** A request's body with the extra fields over it: objects merge, so `params` can add to one the page sends. */
export function withExtraBody(body, template, vars) {
    return mergeExtraBody(body, renderExtraBody(template, vars));
}
