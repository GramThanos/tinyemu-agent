// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * SettingsDialog.jsx — Settings, a modal dialog with sections: Models (the
 * providers), Modes (system prompts and their tools), Tools (the defaults), Skills
 * (the library), Integrations (MCP servers), Agent (features, limits, keeping the
 * page running), Context (the window, how full it is), Context Engineering (how the
 * agent manages its context), Machines (imported from a file), Service worker
 * (what serves those and previews, and the storage), and Data.
 */

import { useTopics } from '../../app/store.js';
import { UI } from '../../app/state.js';
import { closeSettings, openSettings } from '../../app/dialogs.js';
import Modal from '../Modal.jsx';
import ModelsSection from './ModelsSection.jsx';
import ModesSection from './ModesSection.jsx';
import ToolsSection from './ToolsSection.jsx';
import SkillsSection from './SkillsSection.jsx';
import IntegrationsSection from './IntegrationsSection.jsx';
import AgentSection from './AgentSection.jsx';
import ContextSection from './ContextSection.jsx';
import ContextEngineeringSection from './ContextEngineeringSection.jsx';
import DataSection from './DataSection.jsx';
import MachinesSection from './MachinesSection.jsx';
import WorkerSection from './WorkerSection.jsx';
import Icon from '../Icon.jsx';

const SECTIONS = [
    ['models', 'Models', ModelsSection, 'model'], ['modes', 'Modes', ModesSection, 'mode'], ['tools', 'Tools', ToolsSection, 'tools'],
    ['skills', 'Skills', SkillsSection, 'skills'], ['integrations', 'Integrations', IntegrationsSection, 'integrations'],
    ['agent', 'Agent', AgentSection, 'agent'], ['context', 'Context', ContextSection, 'context'],
    ['contextEng', 'Context Engineering', ContextEngineeringSection, 'contextEng'], ['machines', 'Machines', MachinesSection, 'boot'],
    ['worker', 'Service worker', WorkerSection, 'reload'],
    ['data', 'Data', DataSection, 'save'],
];
const carriesFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');

export default function SettingsDialog() {
    useTopics('settings');
    // A section that went away (the old "prompt") opens Modes.
    const tab = UI.settings === 'prompt' ? 'modes' : UI.settings;
    const Section = SECTIONS.find(([k]) => k === tab)?.[2];
    return (
        <Modal open={!!tab} className="big" aria-label="Settings" id="settingsDlg" onClose={closeSettings}>
            <div className="dlg-head"><h2>Settings</h2><button className="ghost" aria-label="Close" onClick={closeSettings}><Icon name="close" /></button></div>
            <div className="dlg-body">
                <div className="dlg-nav" role="tablist" aria-label="Settings sections">
                    {SECTIONS.map(([k, label, , icon]) => (
                        <button key={k} role="tab" aria-selected={k === tab} onClick={() => openSettings(k)}
                            // Dragging skill folders over Skills opens it, so they can be dropped there.
                            onDragEnter={k === 'skills' ? (e) => { if (carriesFiles(e)) openSettings('skills'); } : undefined}><Icon name={icon} />{label}</button>
                    ))}
                </div>
                {Section && <Section />}
            </div>
        </Modal>
    );
}
