// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Attachment.jsx — one attached file as a chip (src/app/attachments.js): above the
 * message box, or on a message you sent. An image shows a thumbnail, drawn from its
 * bytes as a blob: URL of its own image type (PNG, JPEG, GIF, WebP: never markup),
 * and whether the model sees it. Names are text only.
 */

import { useEffect, useState } from 'react';
import { humanSize, isImageFile } from '../../js/attachments.js';
import { attachmentBytes } from '../app/attachments.js';
import Icon from './Icon.jsx';

/* A thumbnail: the file's own URL while it is attaching, else its bytes from the chat's folder. */
function Thumb({ c, a }) {
    const [url, setUrl] = useState(a.url || null);
    useEffect(() => {
        if (a.url) { setUrl(a.url); return undefined; }
        if (a.saving) return undefined;
        let made = null;
        let gone = false;
        attachmentBytes(c, a).then((bytes) => {
            if (gone || !bytes) return;
            made = URL.createObjectURL(new Blob([bytes], { type: a.type }));
            setUrl(made);
        });
        return () => { gone = true; if (made) URL.revokeObjectURL(made); };
    }, [c, a, a.url, a.saving]);
    return url ? <img className="athumb" src={url} alt="" /> : <Icon name="attach" size={12} />;
}

/**
 * seen: true (the model sees the image), false with `why` (it gets the name only),
 * or null (not known, or not an image).
 */
export default function Attachment({ c, a, seen = null, why = '', onRemove = null }) {
    const image = isImageFile(a);
    const title = [a.path || (a.saving ? 'saving…' : a.name),
        image && seen === true ? 'The model sees this image.' : '',
        image && seen === false ? `The model gets only its name: ${why}.` : ''].filter(Boolean).join('\n');
    return (
        <span className={`attachment${image ? ' image' : ''}${a.saving ? ' saving' : ''}`} title={title}>
            {image ? <Thumb c={c} a={a} /> : <Icon name="attach" size={12} />}
            <span className="aname">{a.name}</span>
            <span className="meta">{a.saving ? 'saving…' : humanSize(a.size)}</span>
            {image && seen === true && <span className="aseen" aria-label="the model sees it">sees it</span>}
            {image && seen === false && <span className="anot" aria-label="the model gets its name only">name only</span>}
            {onRemove && (
                <button type="button" aria-label={`Remove ${a.name}`} title="Remove it (its file is deleted)" onClick={onRemove}><Icon name="close" size={12} /></button>
            )}
        </span>
    );
}
