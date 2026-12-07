// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * imported.js — importing a machine from a file (TinyEMU-distros' <name>.tar,
 * from its releases) and deleting one: js/machineImport.js keeps the files,
 * public/sw.js serves them, machines.js lists them.
 *
 * A machine's files change under any VM of it, so importing over one or
 * deleting it first discards that machine's VMs in every project, and its saved
 * states go too (a saved state resumes only on the disk it was saved with; the
 * fingerprint would refuse it anyway, this frees the space).
 */

'use strict';

import { SnapshotStore } from '../../deps/jsLab/lib/vm/index.js';
import { deleteMachine, importMachine, nameOfFile } from '../../js/machineImport.js';
import { snapshotDistro } from '../../js/projects.js';
import { emit } from './store.js';
import { S } from './state.js';
import { loadImported, machinesRoot } from './machines.js';
import { serveMachines } from './worker.js';
import { chatTools, pool } from './world.js';

/* The releases a machine's file comes from. */
export const RELEASES_URL = 'https://github.com/GramThanos/TinyEMU-distros/releases/latest';

/* The VMs of a machine, in every project. */
export const vmsOf = (name) => pool.all().filter((e) => e.kind === 'vm' && e.spec.distro === name);

async function forget(name) {
    const busy = vmsOf(name).filter((e) => e.busy);
    if (busy.length) throw new Error(`a chat is working in ${busy[0].label} of ${busy[0].project.name}: stop it first`);
    for (const e of vmsOf(name)) {
        if (!e.vm && !e.saved && e.status === 'off') continue;
        await e.discard();
        // Its chats get the new shells, as after a fresh boot.
        for (const id of e.users) { const s = S.sessions.get(id); if (s?.agent && !s.running) s.agent.tools = chatTools(s.chat); }
    }
    for (const s of await SnapshotStore.list().catch(() => [])) if (snapshotDistro(s.key) === name) await SnapshotStore.delete(s.key);
}

/**
 * Import a machine from a .tar file. Its VMs (if it was imported before) are
 * discarded first. Progress is S.importing.
 * @param {File} file
 */
export async function importMachineFile(file) {
    if (S.importing) throw new Error('another machine is being imported');
    const name = nameOfFile(file?.name);
    if (!name) throw new Error('the file should be a TinyEMU-distros image named <machine>.tar');
    S.importing = { name, done: 0, total: file.size };
    emit('ui');
    let last = 0;
    try {
        const root = await machinesRoot();
        // Start the service worker now: the machine is usable once imported.
        serveMachines().catch(() => {});
        await forget(name);
        const rec = await importMachine(file, root, {
            name,
            onProgress: (done, total) => {
                S.importing = { name, done, total };
                if (done - last > 4 << 20 || done === total) { last = done; emit('ui'); }
            },
        });
        await loadImported();
        return rec;
    } finally {
        S.importing = null;
        emit('ui');
    }
}

/** Delete an imported machine: its VMs, its saved states and its files. Chats
 * that used it keep the name, and boot it from the Pages if they have it. */
export async function removeImported(name) {
    await forget(name);
    await deleteMachine(await machinesRoot(), name);
    await loadImported();
    emit('ui');
}
