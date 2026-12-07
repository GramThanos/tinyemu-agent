// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * sheet.js — the spreadsheet viewer (xlsx, xlsm, xls, ods), in its sandboxed
 * page: SheetJS (global XLSX, loaded before this script) reads the workbook;
 * each sheet is a table of its cells' formatted values, built as text (never
 * as HTML), with column letters and row numbers. A tab per sheet. Large sheets
 * show their first MAX_ROWS rows and MAX_COLS columns.
 */

'use strict';

(() => {
    const { viewer: v, XLSX } = window;
    const MAX_ROWS = 5000;
    const MAX_COLS = 200;
    try {
        // sheetStubs keeps cells with no value, such as a formula never calculated.
        const wb = XLSX.read(v.bytes(), { type: 'array', cellDates: true, dense: true, sheetStubs: true });
        const style = document.createElement('style');
        style.textContent = `
 #doc { overflow: auto; }
 table { border-collapse: collapse; font: 13px/1.35 system-ui, sans-serif; }
 th, td { border: 1px solid #8884; padding: 2px 6px; white-space: pre; max-width: 40em; overflow: hidden; text-overflow: ellipsis; }
 th { background: #8882; font-weight: 500; color: GrayText; position: sticky; }
 thead th { top: 0; z-index: 1; } tbody th { left: 0; text-align: right; }
 thead th:first-child { left: 0; z-index: 2; }
 td.num { text-align: right; } td.formula { color: GrayText; font-style: italic; }
 .note { padding: .5rem .8rem; color: GrayText; }
`;
        document.head.append(style);
        const tabs = [];
        const show = (i) => {
            tabs.forEach((b, j) => b.setAttribute('aria-pressed', String(i === j)));
            v.doc.replaceChildren(...sheet(wb.Sheets[wb.SheetNames[i]]));
        };
        wb.SheetNames.forEach((name, i) => {
            const hidden = wb.Workbook?.Sheets?.[i]?.Hidden;
            tabs.push(v.button(hidden ? `${name} (hidden)` : name, () => show(i), `Show the sheet ${name}`));
        });
        v.status('');
        if (wb.SheetNames.length) show(0); else v.status('This workbook has no sheets.');
    } catch (e) { v.fail(e); }

    function sheet(ws) {
        if (!ws || !ws['!ref']) return [note('This sheet is empty.')];
        const range = XLSX.utils.decode_range(ws['!ref']);
        const rows = Math.min(range.e.r - range.s.r + 1, MAX_ROWS);
        const cols = Math.min(range.e.c - range.s.c + 1, MAX_COLS);
        const table = document.createElement('table');
        const head = table.createTHead().insertRow();
        head.append(document.createElement('th'));
        for (let c = 0; c < cols; c++) {
            const th = document.createElement('th');
            th.textContent = XLSX.utils.encode_col(range.s.c + c);
            head.append(th);
        }
        const body = table.createTBody();
        for (let r = 0; r < rows; r++) {
            const tr = body.insertRow();
            const th = document.createElement('th');
            th.textContent = String(range.s.r + r + 1);
            tr.append(th);
            const row = ws['!data']?.[range.s.r + r];
            for (let c = 0; c < cols; c++) {
                const cell = row ? row[range.s.c + c] : ws[XLSX.utils.encode_cell({ r: range.s.r + r, c: range.s.c + c })];
                const td = tr.insertCell();
                if (!cell) continue;
                if (cell.f && (cell.t === 'z' || cell.v == null)) {   // a stub: no cached value (a real 0 is 'n')
                    // A formula never calculated (files written by scripts often are): show it.
                    td.textContent = `=${cell.f}`;
                    td.className = 'formula';
                    continue;
                }
                td.textContent = cell.w ?? (cell.v instanceof Date ? cell.v.toLocaleString() : String(cell.v ?? ''));
                if (cell.t === 'n') td.className = 'num';
                if (cell.f) td.title = `=${cell.f}`;
            }
        }
        const out = [table];
        if (rows < range.e.r - range.s.r + 1 || cols < range.e.c - range.s.c + 1) {
            out.unshift(note(`Showing the first ${rows} rows and ${cols} columns of ${XLSX.utils.encode_range(range)}.`));
        }
        return out;
    }

    function note(text) {
        const p = document.createElement('p');
        p.className = 'note';
        p.textContent = text;
        return p;
    }
})();
