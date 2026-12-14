// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * attachments.js — files you attach to a message. The page saves each in the
 * chat's scratchpad folder, under attachments/, before the message goes; the
 * message tells the model their names and where they are, and the attachments
 * tool lists them with their full paths (its own chat's, or for a sub-agent its
 * main chat's). The files are the agent's to read with its other tools and skills.
 *
 * The note in a message names the folder, not the chat's id, so a forked chat
 * (which gets a copy of the folder) still reads right.
 */

'use strict';

/* Attachments live in the chat's scratchpad folder, under this folder. */
export const ATTACHMENTS_DIR = 'attachments';

/**
 * What a message with attachments tells the model after its text: names and sizes,
 * and where they are. `shown`: the names of images sent with the message to see.
 */
export function attachmentsNote(files, shown = null) {
    if (!files?.length) return '';
    const list = files.map((f) => `- ${f.name} (${humanSize(f.size)}${f.type ? `, ${f.type}` : ''})${shown?.has(f.name) ? ': the image is in this message' : ''}`).join('\n');
    return `\n\n[Attached ${files.length === 1 ? 'file' : `${files.length} files`}, saved in the ${ATTACHMENTS_DIR}/ folder of your scratchpad folder `
        + `(the attachments tool lists them with their full paths):\n${list}]`;
}

export function humanSize(n) {
    if (!Number.isFinite(n)) return '?';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`;
    return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * A safe file name for an attachment, not among `taken` (a Set): no folders, no
 * control characters, at most 120 characters; "name (2).ext" when taken.
 */
export function attachmentName(name, taken = new Set()) {
    let base = String(name || 'file').split(/[\\/]/).pop().replace(/[\x00-\x1f\x7f]/g, '').replace(/^\.+/, '').trim() || 'file';
    if (base.length > 120) {
        const ext = /\.[^.]{1,10}$/.exec(base)?.[0] || '';
        base = base.slice(0, 120 - ext.length) + ext;
    }
    if (!taken.has(base)) return base;
    const m = /^(.*?)(\.[^.]{1,10})?$/.exec(base);
    for (let n = 2; ; n++) {
        const next = `${m[1]} (${n})${m[2] || ''}`;
        if (!taken.has(next)) return next;
    }
}

export const ATTACHMENTS_TOOL = 'attachments';

export const ATTACHMENTS_DEF = {
    name: ATTACHMENTS_TOOL,
    description: 'The files the user attached to messages in this chat: their names, full paths, sizes and types. Read them with your other tools (a PDF, Word, Excel or PowerPoint file with its skill, if one is on). Attachments are kept in your scratchpad folder, so they go with the chat; copy one to /workspace to keep it.',
    input_schema: { type: 'object', properties: {}, required: [] },
};

/** What the tool answers, from [{ name, path, size, type? }]. */
export function formatAttachments(list) {
    if (!list?.length) return 'No files are attached to this chat.';
    return `Files attached to this chat (${list.length}):\n${list.map((f) => `- ${f.path} (${humanSize(f.size)}${f.type ? `, ${f.type}` : ''})`).join('\n')}`;
}

/* ---- images a model sees ------------------------------------------------------- */

/* The image types every API that takes images accepts. */
export const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/* The most an image may be, as bytes before base64 (Claude takes 5 MB of base64). */
export const IMAGE_MAX_BYTES = 3.75 * 1024 * 1024;

/** Whether an attachment is an image a model could see. */
export const isImageFile = (f) => IMAGE_TYPES.has(String(f?.type || '').toLowerCase());

/** The size to draw an image at so its longer side is at most `max` (never larger than it is). */
export function fitSize(w, h, max) {
    const k = Math.min(1, max / Math.max(w, h, 1));
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)), scaled: k < 1 };
}

/** Bytes as base64. */
export function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}
