// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * boot.js — the page's start: the machines' list, the chats saved in this
 * browser, the one to open, the MCP servers, and what a reload cut off; then the
 * page-wide listeners and window.agentDemo, for console poking and for driving
 * the page from tests. agentDemo is in the dev server only (and in a build made
 * with VITE_AGENT_DEMO=1): it hands out the tools, the keys and the chats.
 */

'use strict';

import { Agent } from '../../js/Agent.js';
import { pickChat } from '../../js/chats.js';
import { envKey, DEFAULT_PROJECT } from '../../js/projects.js';
import { pauses } from '../../js/pause.js';
import { emit } from './store.js';
import { anyRunning, chatById, readJSON, S, seconds } from './state.js';
import { settings } from './settings.js';
import { loadDistros, loadImported } from './machines.js';
import { serveMachines, workerOff } from './worker.js';
import { importMachineFile, removeImported } from './imported.js';
import { connections, injectProvider } from './models.js';
import { mcp } from './mcpServers.js';
import { envOf, pool, projectById, projectOf, rt, skills, skillsHost } from './world.js';
import { installBuiltinSkills } from './builtinSkills.js';
import { addMessage, chatStore, dropSession, flushChats, saveChat, ses, unsaved } from './sessions.js';
import { claim, configureTabs, ownsChat, projectIdOf } from './tabs.js';
import { ensureChatShape } from './stats.js';
import { askUser, delegate, ensureAgent, offerResume, sendPrompt, setChatEnv, setChatModel, changed } from './agents.js';
import { ACTIVE_CHAT, deleteChat, newChatIn, showChat, switchChat } from './chatOps.js';
import { copyFolderIn, files, linkFolder } from './files.js';
import { layout, panelShown } from './layout.js';

/* A chat saved before projects belongs to the default one and keeps the VM it ran in. */
function chatDefaults(c) {
    if (c.kind === 'sub') return c;
    if (!S.projects.some((p) => p.id === c.project)) c.project = S.projects.some((p) => p.id === DEFAULT_PROJECT) ? DEFAULT_PROJECT : S.projects[0].id;
    if (typeof c.env !== 'string' || !/^(bashjs|vm:[\w-][\w.-]*)$/.test(c.env)) c.env = envKey(projectById(c.project).env);
    if (c.pick && (typeof c.pick.provider !== 'string' || typeof c.pick.model !== 'string')) c.pick = null;
    return c;
}

let booted = null;
export function boot() {
    booted ||= start();
    return booted;
}

async function start() {
    mcp.sync();   // connect the MCP servers that are on, in the background
    await Promise.all([loadDistros(), loadImported()]);
    // With imported machines, start their service worker now, so the first VM needn't wait.
    if (S.imported.length && !workerOff()) serveMachines().catch(() => {});
    try {
        S.chats = ((await chatStore.all()) || []).filter((c) => c && c.id && Array.isArray(c.events));
    } catch (e) {
        console.warn('chats: could not load', e);
    }
    S.chats.sort((a, b) => a.created - b.created);
    for (const c of S.chats) chatDefaults(ensureChatShape(c));
    // Every chat is a user of its environment, open or not, so deleting one knows who else uses it.
    for (const c of S.chats) if (c.kind !== 'sub') envOf(c).join(c.id);
    const wanted = readJSON(ACTIVE_CHAT);
    const open = chatById(wanted) || pickChat(S.chats.filter((c) => c.kind !== 'sub'), null);
    // Own the open chat's project, unless another tab of the page does (src/app/tabs.js).
    await claim(open ? projectIdOf(open) : S.projects[0].id);
    if (open) showChat(open);
    else await newChatIn(S.projects[0]);
    if (!S.chat) {   // the project is another tab's, and has no chat this tab knows of yet
        const any = pickChat(S.chats.filter((c) => c.kind !== 'sub'), null);
        if (any) showChat(any);
    }
    S.loaded = true;
    // The built-in skills (docx, xlsx, pptx, pdf) into the library; it refreshes the list.
    installBuiltinSkills().catch((e) => { console.warn('skills: could not install the built-in skills', e); skills.refresh().catch(() => {}); });
    if (S.providers.length === 0) {
        addMessage('note', 'Welcome. To start, set up a model: Settings → Models (bottom left). Claude, OpenAI, Gemini, OpenRouter, Mistral, Groq, '
            + 'DeepSeek, xAI and more; a server on this computer (Ollama, LM Studio, Open WebUI, llama.cpp, ...); or a model in this browser with WebGPU.');
    }
    // The open chat's VM starts now, so it is ready (or resumed) by the first message.
    if (S.chat && ownsChat(S.chat)) envOf(S.chat).warm();
    listen();
    emit('ui');
    offerResume();
}

/* ---- the page in several tabs (src/app/tabs.js) ------------------------------ */

const chatsOf = (pid) => S.chats.filter((c) => projectIdOf(c) === pid);

/* Put a chat record read from the store in place of this tab's copy (or add it). */
function replaceChat(rec) {
    if (!rec?.id || !Array.isArray(rec.events)) return;
    const old = chatById(rec.id);
    if (old && S.sessions.get(old.id)?.running) return;   // never under a turn running here
    const fresh = chatDefaults(ensureChatShape(rec));
    if (old) S.chats[S.chats.indexOf(old)] = fresh;
    else { S.chats.push(fresh); S.chats.sort((a, b) => a.created - b.created); }
    if (old) dropSession(old);
    if (fresh.kind !== 'sub') envOf(fresh).join(fresh.id);
    if (S.chat?.id === fresh.id) showChat(fresh);
    emit('ui');
}

function forgetChat(id) {
    const c = chatById(id);
    if (!c || S.sessions.get(id)?.running) return;
    S.chats = S.chats.filter((x) => x !== c);
    if (S.chat === c) {
        const next = pickChat(S.chats.filter((x) => x.kind !== 'sub' && x.project === c.project), null)
            || pickChat(S.chats.filter((x) => x.kind !== 'sub'), null);
        S.chat = null;
        if (next) showChat(next);
    }
    dropSession(c);
    emit('ui');
}

/* Every chat of a project as the store has it now. */
async function reloadChats(pid) {
    const all = ((await chatStore.all().catch(() => null)) || []).filter((c) => c && c.id && Array.isArray(c.events));
    const byId = new Map(all.map((c) => [c.id, c]));
    const projectOfRec = (c) => { for (let x = c, n = 0; x && n < 50; x = byId.get(x.parent), n++) if (x.kind !== 'sub') return x.project; return null; };
    const theirs = all.filter((c) => projectOfRec(c) === pid);
    for (const c of chatsOf(pid)) if (!byId.has(c.id)) forgetChat(c.id);
    // Parents before their sub-agents' chats, so each finds its parent.
    for (const c of theirs.sort((a, b) => (a.kind === 'sub') - (b.kind === 'sub'))) replaceChat(c);
}

/* A project another tab owns: its files changed there; read them again, at most every few seconds. */
const lastReload = new Map();
function reloadFiles(pid) {
    const p = projectById(pid);
    if (!p || Date.now() - (lastReload.get(pid) || 0) < 3000) return;
    lastReload.set(pid, Date.now());
    rt(p).volumes.reload().then(() => { if (projectOf(S.chat)?.id === pid) files.refresh(); }).catch(() => {});
}

configureTabs({
    busy: (pid) => chatsOf(pid).some((c) => S.sessions.get(c.id)?.running)
        || pool.all().some((e) => e.project.id === pid && (e.busy || e.status === 'starting')),
    async letGo(pid) {
        await flushChats();
        // Each VM of the project saves its state and stops; the page then holds the volumes, and saves them.
        for (const e of pool.all()) {
            if (e.project.id === pid && e.kind === 'vm' && e.vm) await e.pause().catch(() => e._stop().catch(() => {}));
        }
        const p = projectById(pid);
        if (p) await rt(p).volumes.flushPage().catch(() => {});
    },
    async gained(pid) {
        const p = projectById(pid);
        if (!p) return;
        S.resumeFor ||= new Set();
        S.resumeFor.add(pid);
        await rt(p).volumes.reload();
        await reloadChats(pid);
        if (projectOf(S.chat)?.id === pid) { files.refresh(); envOf(S.chat).warm(); }
        await offerResume({ only: pid });
        S.resumeFor.delete(pid);
    },
    async lost(pid) {
        // Taken by force: what ran here stops, saving nothing over what the other tab now writes.
        for (const c of chatsOf(pid)) { S.sessions.get(c.id)?.running?.abort(); unsaved.delete(c); }
        for (const e of pool.all()) if (e.project.id === pid && e.vm) await e._stop({ failed: true }).catch(() => {});
        addMessage('note', 'Another tab of this page took this project over: what was running here stopped.');
    },
    async chatSaved(id, pid) {
        const rec = await chatStore.get(id).catch(() => null);
        if (rec) replaceChat(rec);
        reloadFiles(pid);
    },
    chatGone: (id) => forgetChat(id),
});

function listen() {
    // Try to keep the last few seconds of every chat, and the page's volumes, when the page goes.
    addEventListener('pagehide', () => {
        for (const c of S.chats) if (S.sessions.get(c.id)?.agent) unsaved.add(c);
        if (unsaved.size) flushChats();
        pool.flushAll();
        skillsHost.flush()?.catch?.(() => {});
        for (const e of pool.all()) e.vm?.flush?.();
    });
    // A pause long enough to notice, while something runs.
    pauses.on((ms, why) => {
        for (const [, x] of S.sessions) {
            if (!x.running) continue;
            x.chat.figs.breaks.pauses++;
            x.chat.figs.breaks.pauseMs += Math.round(ms);
        }
        if (!anyRunning()) return;
        addMessage('note', `⏸ The browser paused this page for ${seconds(Math.round(ms))}${why === 'frozen' ? ' (it froze the tab)' : ''}; `
            + 'tool timeouts leave that time out.');
    });
    // Coming back to the page, perhaps from editing a linked file elsewhere.
    addEventListener('focus', () => {
        if (!S.chat) return;
        if (layout.tab === 'files' && panelShown()) files.refresh();
        else rt(projectOf(S.chat)).links.sync().catch(() => {});
    });
    // A starting VM's clock, for the badge.
    setInterval(() => {
        let starting = false;
        for (const e of pool.all()) {
            if (e.status === 'starting') { e._startedAt ||= Date.now(); starting = true; } else e._startedAt = 0;
        }
        if (starting) emit('ui');
    }, 1000);
}

if (import.meta.env.DEV || import.meta.env.VITE_AGENT_DEMO === '1') {
    window.agentDemo = {
        get vm() { return envOf(S.chat).vm; },
        get bridge() { return envOf(S.chat).bridge; },
        get tools() { return envOf(S.chat).toolsFor(S.chat.id); },
        env: () => envOf(S.chat), pool, projects: () => S.projects, providers: () => S.providers, connections,
        skills, links: () => rt(projectOf(S.chat)).links, volumes: () => rt(projectOf(S.chat)).volumes, skillsHost,
        linkFolder, copyFolderIn, files, settings,
        chats: () => S.chats, openChat: () => S.chat, switchChat, newChatIn, deleteChat, saveChat, setChatEnv, setChatModel, Agent,
        /* A scripted provider (the provider interface) for the open chat, as if it were a model picked. */
        async useProvider(provider, label = 'scripted') {
            const pick = injectProvider(provider, label);
            S.chat.pick = pick;
            const s = ses();
            s.pick = null;
            await ensureAgent(s);
            changed();
            return s.agent;
        },
        /* Send a message in the open chat, as the message box does. */
        send(text) { ses().draft = text; return sendPrompt(); },
        usage: () => S.chat.usage, exchanges: () => S.chat.exchanges, toolStats: () => S.chat.toolStats,
        mcp, mcpServers: () => S.mcpServers,
        sessions: S.sessions, session: () => ses(), delegate, askUser, pauses, offerResume,
        /* Machines imported from a file: importMachine(file or Blob with a name), removeImported(name). */
        importMachine: importMachineFile, removeImported, imported: () => S.imported,
    };
}
