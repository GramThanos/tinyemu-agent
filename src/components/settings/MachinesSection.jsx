// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * MachinesSection.jsx — Settings → Machines: machines imported from a file
 * (src/app/imported.js), for images too big for TinyEMU-distros' Pages, such as
 * the agentic ones. Import a <name>.tar from its releases, or delete one.
 */

import { useRef, useState } from 'react';
import { useTopics } from '../../app/store.js';
import { formatSize, S } from '../../app/state.js';
import { importMachineFile, removeImported, RELEASES_URL, vmsOf } from '../../app/imported.js';
import Icon from '../Icon.jsx';

export default function MachinesSection() {
    useTopics('ui');
    const input = useRef(null);
    const [note, setNote] = useState({ text: '', problem: false });
    const [busy, setBusy] = useState(false);
    const pick = async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        const again = S.imported.find((m) => file.name.startsWith(m.name));
        if (again && !confirm(`Replace ${again.label}? Its VMs stop, in every project, and their saved states are deleted. The workspaces stay.`)) return;
        setBusy(true);
        setNote({ text: '', problem: false });
        try {
            const m = await importMachineFile(file);
            setNote({ text: `Imported ${m.name} (${formatSize(m.bytes)}). Pick it for a chat in the message box's machine menu, or for a project in its settings.`, problem: false });
        } catch (err) {
            setNote({ text: `Could not import ${file.name}: ${err.message}`, problem: true });
        } finally {
            setBusy(false);
        }
    };
    const remove = async (m) => {
        const n = vmsOf(m.name).length;
        if (!confirm(`Delete ${m.label}? Its files are deleted from this browser${n ? ', its VMs stop and their saved states are deleted' : ''}. `
            + 'The workspaces stay; chats that used it need another machine.')) return;
        setBusy(true);
        try {
            await removeImported(m.name);
            setNote({ text: `Deleted ${m.name}.`, problem: false });
        } catch (err) {
            setNote({ text: `Could not delete ${m.name}: ${err.message}`, problem: true });
        } finally {
            setBusy(false);
        }
    };
    const im = S.importing;
    return (
        <div id="setMachines" className="dlg-pane page" role="tabpanel">
            <h2>Machines</h2>
            <p className="hint">Most machines stream from TinyEMU-distros&apos; site. Bigger ones, such as the <b>agentic</b> images
                (Python and Node with libraries for spreadsheets, documents, slides and PDFs, pandoc, ImageMagick), are only on
                its <a href={RELEASES_URL} target="_blank" rel="noreferrer">releases</a>: download the machine&apos;s
                {' '}<code>&lt;name&gt;.tar</code> (not the <code>-rootfs.img.gz</code>) and import it here. It is kept in this
                browser and boots like the others, its disk read as the VM needs it. You can delete the file you downloaded
                afterwards.</p>
            <div className="sysbar">
                <button id="importMachine" disabled={busy || !!im} onClick={() => input.current?.click()}>
                    <Icon name="upload" size={12} />{im ? `Importing ${im.name}… ${im.total ? Math.floor((im.done / im.total) * 100) : 0}%` : 'Import a machine…'}
                </button>
                <input ref={input} type="file" accept=".tar,application/x-tar" hidden onChange={pick} />
            </div>
            {note.text && <p id="machinesNote" className={note.problem ? 'hint bad' : 'hint'} role="status">{note.text}</p>}
            <h2>Imported</h2>
            {!S.imported.length && <p className="hint">None yet.</p>}
            <div className="envlist">
                {S.imported.map((m) => (
                    <div key={m.name} className="envcard">
                        <span className="en">{m.label}</span>
                        <span className="es">{[m.name, formatSize(m.imported.bytes), `imported ${new Date(m.imported.importedAt).toLocaleString()}`,
                            m.imported.memoryMB ? `made for ${m.imported.memoryMB} MB of memory` : ''].filter(Boolean).join(' · ')}</span>
                        <div className="eb">
                            <button className="danger" disabled={busy || !!im} onClick={() => remove(m)}><Icon name="trash" size={12} />Delete</button>
                        </div>
                    </div>
                ))}
            </div>
        </div>
    );
}
