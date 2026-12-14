// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Code.jsx — text drawn with syntax colours (src/app/highlight.js): plain at
 * first, coloured once the highlighter has loaded, and plain for good when the
 * language is unknown or the text too long. Tokens are drawn as text and spans
 * with highlight.js's classes, never as HTML.
 */

import { memo, useEffect, useState } from 'react';
import { highlightTokens } from '../app/highlight.js';

function draw(tokens) {
    return tokens.map((t, i) => (typeof t === 'string' ? t : <span key={i} className={t.cls || undefined}>{draw(t.kids)}</span>));
}

/** `text` coloured as `lang` (a highlight.js name or alias), inside a `Tag` (code by default). */
export const Code = memo(function Code({ text, lang, as: Tag = 'code', ...rest }) {
    const [shown, setShown] = useState(null);   // { text, lang, tokens }
    useEffect(() => {
        let live = true;
        if (!lang) return undefined;
        highlightTokens(text, lang).then((tokens) => { if (live) setShown(tokens ? { text, lang, tokens } : null); }, () => {});
        return () => { live = false; };
    }, [text, lang]);
    const ok = shown && shown.text === text && shown.lang === lang;
    return <Tag {...rest} className={[rest.className, ok && 'hljs'].filter(Boolean).join(' ') || undefined}>{ok ? draw(shown.tokens) : text}</Tag>;
});
