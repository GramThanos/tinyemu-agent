// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * WorkerSection.jsx — Settings → Service worker: the page's service worker
 * (src/app/worker.js, public/sw.js), what it serves, its state, starting,
 * stopping and turning it off; and the storage it serves from: how much this
 * site keeps, asking the browser to keep it, and deleting the imported machines.
 */

import { useCallback, useEffect, useState } from 'react';
import { useTopics } from '../../app/store.js';
import { formatSize, S } from '../../app/state.js';
import { persistStorage, serveMachines, setWorkerOff, stopWorker, storageFigures, workerStatus } from '../../app/worker.js';
import { removeImported } from '../../app/imported.js';
import Icon from '../Icon.jsx';

const STATES = { none: 'not running', installing: 'installing', waiting: 'waiting to take over', active: 'running' };

export default function WorkerSection() {
    useTopics('ui');
    const [st, setSt] = useState(null);
    const [store, setStore] = useState(null);
    const [busy, setBusy] = useState(null);
    const [note, setNote] = useState({ text: '', problem: false });
    const refresh = useCallback(() => {
        workerStatus().then(setSt);
        storageFigures().then(setStore);
    }, []);
    useEffect(refresh, [refresh]);
    const run = async (what, fn, done) => {
        setBusy(what);
        setNote({ text: '', problem: false });
        try { await fn(); if (done) setNote({ text: done, problem: false }); } catch (e) { setNote({ text: `${what} failed: ${e.message}`, problem: true }); }
        setBusy(null);
        refresh();
    };
    const importedBytes = S.imported.reduce((n, m) => n + (m.imported?.bytes || 0), 0);
    const rows = st ? [
        ['State', !st.supported ? 'this browser gives the page no service worker (a private window?)'
            : st.off ? 'turned off' : `${STATES[st.state] || st.state}${st.controlling ? ', serving this page' : st.state === 'active' ? ', not serving this page until it reloads' : ''}`],
        ['Serves', 'the imported machines (Settings → Machines) and the previews of HTML, Markdown and SVG files (Files panel). '
            + 'Nothing else: it caches nothing, and every other request goes to the network as it would without it'],
        ['Starts', 'when a machine is imported or a preview opened, and at each load while there are imported machines'],
    ] : [];
    if (store) {
        rows.push(['This site keeps', store.usage === null ? 'unknown'
            : `${formatSize(store.usage)}${store.quota ? ` of the ${formatSize(store.quota)} the browser allows it` : ''}`]);
        rows.push(['Imported machines', S.imported.length ? `${S.imported.length}, ${formatSize(importedBytes)}` : 'none']);
        rows.push(['Kept for good', store.persisted === null ? 'unknown' : store.persisted
            ? 'yes: the browser won\'t delete this site\'s data to make room'
            : 'no: when space runs low, the browser may delete this site\'s data (workspaces, chats, imported machines)']);
    }
    const startOrStop = st?.state === 'active'
        ? <button id="workerStop" disabled={!!busy} title="Unregister it: imported machines and previews stop working until it starts again"
            onClick={() => run('Stopping', stopWorker, 'Stopped. This page may keep using it until it reloads; it starts again when something needs it.')}>
            <Icon name="stop" size={12} />{busy === 'Stopping' ? 'Stopping…' : 'Stop'}</button>
        : <button id="workerStart" disabled={!!busy || !st?.supported || st?.off} onClick={() => run('Starting', serveMachines, 'Started.')}>
            <Icon name="boot" size={12} />{busy === 'Starting' ? 'Starting…' : 'Start'}</button>;
    const deleteAll = async () => {
        if (!confirm(`Delete every imported machine (${formatSize(importedBytes)})? Their VMs stop in every project, and their saved states are deleted. The workspaces stay.`)) return;
        await run('Deleting the imported machines', async () => { for (const m of [...S.imported]) await removeImported(m.name); }, 'Deleted the imported machines.');
    };
    return (
        <div id="setWorker" className="dlg-pane page" role="tabpanel">
            <h2>Service worker <button title="Look again" onClick={refresh}><Icon name="reload" size={12} />Refresh</button></h2>
            <p className="hint">A small script the browser runs for this site, in the background: it hands the emulator the files of
                machines you imported, and shows workspace files rendered, sandboxed, so they can&apos;t reach this page, its keys or
                other projects.</p>
            <dl className="kvs">{rows.map(([k, v]) => [<dt key={`${k}-t`}>{k}</dt>, <dd key={`${k}-d`}>{v}</dd>])}</dl>
            <div className="sysbar">
                {startOrStop}
                <button id="workerRestart" disabled={!!busy || !st?.supported || st?.off}
                    title="Stop it and start it again, as this page has it now (after an update of the site, say)"
                    onClick={() => run('Restarting', async () => { await stopWorker(); await serveMachines(); }, 'Restarted.')}>
                    <Icon name="reload" size={12} />Restart</button>
                <label title="When off, it is stopped and never started: imported machines and previews don't work">
                    <input id="workerOn" type="checkbox" checked={!!st && !st.off} disabled={!!busy || !st?.supported}
                        onChange={(e) => run(e.target.checked ? 'Turning it on' : 'Turning it off', () => setWorkerOff(!e.target.checked),
                            e.target.checked ? 'Turned on: it starts when something needs it.' : 'Turned off.')} />
                    Use the service worker</label>
            </div>
            <h2>Storage</h2>
            <div className="sysbar">
                <button id="storagePersist" disabled={!!busy || store?.persisted !== false}
                    title="Ask the browser not to delete this site's data when space runs low. It may decide by itself, or ask you"
                    onClick={() => run('Asking', async () => { if (!(await persistStorage())) throw new Error('the browser said no (it may allow it once the site is used more, or bookmarked)'); }, 'The browser will keep this site\'s data.')}>
                    <Icon name="save" size={12} />Keep this site&apos;s data</button>
                <button id="importedDeleteAll" className="danger" disabled={!!busy || !S.imported.length} onClick={deleteAll}>
                    <Icon name="trash" size={12} />Delete imported machines</button>
            </div>
            <p className="hint">Workspaces, chats and the rest are in Settings → Data.</p>
            {note.text && <p id="workerNote" className={note.problem ? 'hint bad' : 'hint'} role="status">{note.text}</p>}
        </div>
    );
}
