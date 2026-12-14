// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * attachments.js — files attached to a message (js/attachments.js says how the
 * model learns of them). Attaching saves a file at once in the chat's scratchpad
 * folder, under attachments/, and lists it above the message box (the session's
 * `attachments`); removing it there deletes the file. Sending takes the list into
 * the message (its event's `files`), so a rollback can put it back.
 */

'use strict';

import { attachmentName, ATTACHMENTS_DIR, fitSize, humanSize, IMAGE_MAX_BYTES, isImageFile, toBase64 } from '../../js/attachments.js';
import { SCRATCHPADS, SCRATCHPADS_IN, scratchpadDir } from '../../js/GuestBridge.js';
import { typeOf } from '../../js/preview.js';
import { emit } from './store.js';
import { chatById, mainChatOf } from './state.js';
import { projectOf, rt, WORKSPACE_VOLUME } from './world.js';
import { addMessage, inSession } from './sessions.js';
import { ownsChat } from './tabs.js';
import { settings } from './settings.js';

export const ATTACHMENT_MAX = 64 * 1024 * 1024;

const dirIn = (c) => `${SCRATCHPADS_IN}/${c.id}/${ATTACHMENTS_DIR}`;
const hostOf = (c) => rt(projectOf(c)).volumes;

/** The files in a chat's attachments folder: [{ name, path (as the agent sees it), size, type }]. */
export async function listAttachments(c) {
    const entries = await hostOf(c).volumeList(WORKSPACE_VOLUME, dirIn(c)).catch(() => null);
    return (entries || []).filter((e) => !e.dir).map((e) => ({
        name: e.name, path: `${scratchpadDir(c.id)}/${ATTACHMENTS_DIR}/${e.name}`, size: e.size, type: typeOf(e.name).replace(/^application\/octet-stream$/, ''),
    }));
}

/** The attachments tool's host: a sub-agent or debater lists its main chat's. */
export const attachmentsHost = {
    list: (ctx) => {
        const c = mainChatOf(chatById(ctx?.meta?.chatId));
        return c ? listAttachments(c) : [];
    },
};

/** Save files (File objects) as attachments of session `s`'s chat, for its next message. */
export async function attach(s, list) {
    const c = s.chat;
    if (!list?.length || c.kind === 'sub') return;
    if (!ownsChat(c)) {
        inSession(s, () => addMessage('problem', 'This project is open in another tab, which keeps its files: attach there, or press Use it here.'));
        return;
    }
    const host = hostOf(c);
    s.attachments ||= [];
    await host.volumeMkdir(WORKSPACE_VOLUME, dirIn(c)).catch(() => {});
    const taken = new Set((await listAttachments(c)).map((f) => f.name));
    for (const file of list) {
        if (file.size > ATTACHMENT_MAX) {
            inSession(s, () => addMessage('problem', `${file.name} is ${humanSize(file.size)}: attachments can be at most ${humanSize(ATTACHMENT_MAX)}. Put it in the workspace (Files → Upload) instead.`));
            continue;
        }
        const name = attachmentName(file.name, taken);
        taken.add(name);
        const pending = { name, size: file.size, type: file.type || typeOf(name).replace(/^application\/octet-stream$/, ''), saving: true };
        // An image shows as a thumbnail above the box, from the file itself while it is there.
        if (isImageFile(pending)) pending.url = URL.createObjectURL(file);
        s.attachments.push(pending);
        emit('composer');
        try {
            const bytes = new Uint8Array(await file.arrayBuffer());
            await host.volumePutFile(WORKSPACE_VOLUME, `${dirIn(c)}/${name}`, bytes);
            pending.saving = false;
            pending.path = `${scratchpadDir(c.id)}/${ATTACHMENTS_DIR}/${name}`;
        } catch (e) {
            s.attachments = s.attachments.filter((a) => a !== pending);
            inSession(s, () => addMessage('problem', `Could not attach ${file.name}: ${e.message}`));
        }
        emit('composer');
    }
}

/** An attachment's bytes, from its chat's folder (its `path` names the chat's), or null. */
export function attachmentBytes(c, a) {
    const own = a.path?.startsWith(`${SCRATCHPADS}/`) ? `${SCRATCHPADS_IN}${a.path.slice(SCRATCHPADS.length)}` : `${dirIn(c)}/${a.name}`;
    return hostOf(c).volumeGetFile(WORKSPACE_VOLUME, own).catch(() => null);
}

/** Take an attachment off the next message, deleting its file. */
export async function unattach(s, a) {
    s.attachments = (s.attachments || []).filter((x) => x !== a);
    if (a.url) URL.revokeObjectURL(a.url);
    emit('composer');
    if (!a.saving) await hostOf(s.chat).volumeDelete(WORKSPACE_VOLUME, `${dirIn(s.chat)}/${a.name}`).catch(() => {});
}

/** The next message's attachments, taken off the box: plain records for its event. Null while one is still saving. */
export function takeAttachments(s) {
    const list = s.attachments || [];
    if (list.some((a) => a.saving)) return null;
    s.attachments = [];
    emit('composer');
    for (const a of list) if (a.url) URL.revokeObjectURL(a.url);
    return list.map(({ name, path, size, type }) => ({ name, path, size, type }));
}

/** A chat's attachments folder copied into another chat's (a fork): its files, as they are. */
export async function copyScratchpad(from, to) {
    const host = hostOf(from);
    const copy = async (src, dst) => {
        const entries = await host.volumeList(WORKSPACE_VOLUME, src).catch(() => null);
        if (!entries) return;
        await host.volumeMkdir(WORKSPACE_VOLUME, dst).catch(() => {});
        for (const e of entries) {
            if (e.dir) await copy(`${src}/${e.name}`, `${dst}/${e.name}`);
            else {
                const bytes = await host.volumeGetFile(WORKSPACE_VOLUME, `${src}/${e.name}`).catch(() => null);
                if (bytes) await host.volumePutFile(WORKSPACE_VOLUME, `${dst}/${e.name}`, bytes).catch(() => {});
            }
        }
    };
    await copy(`${SCRATCHPADS_IN}/${from.id}`, `${SCRATCHPADS_IN}/${to.id}`);
}

/* ---- images a model sees ------------------------------------------------------- */

/* An image drawn at its fitted size and encoded: PNG keeps transparency, JPEG for a
 * photo (or a PNG too big as PNG), on white since JPEG has no alpha. */
async function encode(bitmap, w, h, type, quality = 0.9) {
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const g = canvas.getContext('2d');
    if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); }
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, w, h);
    const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type, quality })
        : await new Promise((resolve) => canvas.toBlob(resolve, type, quality));
    return new Uint8Array(await blob.arrayBuffer());
}

/**
 * The images among a message's attachments, ready for a model that takes them:
 * [{ name, mediaType, data (base64) }], each shrunk to Settings' longest side and
 * under the APIs' size limit, at most Settings' count. One that can't be read or
 * made small enough is left out (the message still names it).
 */
export async function imagesFor(c, files) {
    const out = [];
    for (const f of (files || []).filter(isImageFile)) {
        if (out.length >= settings.imageMaxCount) break;
        try {
            const bytes = await hostOf(c).volumeGetFile(WORKSPACE_VOLUME, `${dirIn(c)}/${f.name}`);
            if (!bytes) continue;
            const type = f.type.toLowerCase();
            const bitmap = await createImageBitmap(new Blob([bytes], { type }));
            const size = fitSize(bitmap.width, bitmap.height, settings.imageMaxSide);
            let data = bytes;
            let mediaType = type;
            // A GIF goes as a PNG of its first frame: some APIs refuse animated ones.
            if (size.scaled || bytes.length > IMAGE_MAX_BYTES || type === 'image/gif') {
                mediaType = type === 'image/jpeg' ? 'image/jpeg' : type === 'image/webp' ? 'image/webp' : 'image/png';
                data = await encode(bitmap, size.w, size.h, mediaType);
                if (data.length > IMAGE_MAX_BYTES) { mediaType = 'image/jpeg'; data = await encode(bitmap, size.w, size.h, mediaType, 0.8); }
            }
            bitmap.close?.();
            if (data.length > IMAGE_MAX_BYTES) continue;
            out.push({ name: f.name, mediaType, data: toBase64(data) });
        } catch (e) {
            console.warn(`attachments: could not prepare ${f.name} for the model`, e);
        }
    }
    return out;
}
