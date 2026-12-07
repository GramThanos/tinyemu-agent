// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * builtinSkills.js — the skills that ship with the page (skills/ in the source: docx,
 * xlsx, pptx, pdf), bundled as text and written into the skills library at boot
 * (SkillLibrary.installBuiltins). What the user did to them is kept in the settings
 * (`builtinSkills`): the ones they deleted, which stay deleted until restored, and the
 * hash of the copy last written, so a release replaces only copies nobody edited.
 */

'use strict';

import { bundleBuiltins } from '../../js/skills.js';
import { emit } from './store.js';
import { setSettings, settings } from './settings.js';
import { skills } from './world.js';

/* A file of skills/_shared goes into these skills' scripts/ folders. */
const SHARED = { 'ooxml.py': ['docx', 'xlsx', 'pptx'] };

const SOURCES = import.meta.glob('/skills/**/*', { query: '?raw', import: 'default' });

let bundled = null;
/** The built-in skills, loaded once. */
export function builtinSkills() {
    bundled ||= Promise.all(Object.entries(SOURCES).map(async ([path, load]) => [path, await load()]))
        .then((entries) => bundleBuiltins(Object.fromEntries(entries), SHARED));
    return bundled;
}

const state = () => ({
    removed: [...settings.builtinSkills.removed],
    installed: { ...settings.builtinSkills.installed },
});

/** Bring the library's built-in skills up to this release (boot). */
export async function installBuiltinSkills() {
    const s = state();
    const r = await skills.installBuiltins(await builtinSkills(), s);
    setSettings({ builtinSkills: s });
    emit('skills');
    return r;
}

/** Deleting a built-in skill: remember it, so the next load doesn't bring it back. */
export function forgetBuiltin(id) {
    if (!skills.isBuiltin(id)) return;
    const s = state();
    if (!s.removed.includes(id)) s.removed.push(id);
    delete s.installed[id];
    setSettings({ builtinSkills: s });
}

/** This release's copy of a built-in skill, over the library's (edited or deleted). */
export async function resetBuiltin(id) {
    const s = state();
    await skills.resetBuiltin(id, s);
    setSettings({ builtinSkills: s });
    emit('skills');
}

/** The built-in skills the user deleted. */
export const removedBuiltins = () => settings.builtinSkills.removed.filter((id) => skills.isBuiltin(id));

/** Bring back every deleted built-in skill. */
export async function restoreBuiltins() {
    for (const id of removedBuiltins()) await resetBuiltin(id);
}
