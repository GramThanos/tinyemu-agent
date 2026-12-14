// SPDX-License-Identifier: GPL-3.0-or-later
/*
 * Icon.jsx — the page's icons: pixelarticons' free set (MIT, by Gerrit Halfmann).
 * Each is imported by its own file, so only these reach the bundle. They draw in
 * currentColor on a 24 px grid: 16 px by default, or `size` 12, 24 or 48.
 *
 * An icon beside text is decoration (aria-hidden); a button that is only an icon
 * carries its own aria-label, so `label` is rarely needed here.
 */

import { ArrowBarLeft } from 'pixelarticons/react/ArrowBarLeft.js';
import { ArrowLeft } from 'pixelarticons/react/ArrowLeft.js';
import { ArrowUp } from 'pixelarticons/react/ArrowUp.js';
import { BookOpen } from 'pixelarticons/react/BookOpen.js';
import { Check } from 'pixelarticons/react/Check.js';
import { CheckboxOn } from 'pixelarticons/react/CheckboxOn.js';
import { Checkbox } from 'pixelarticons/react/Checkbox.js';
import { ChevronDown } from 'pixelarticons/react/ChevronDown.js';
import { ChevronRight } from 'pixelarticons/react/ChevronRight.js';
import { ChevronUp } from 'pixelarticons/react/ChevronUp.js';
import { CircleInfo } from 'pixelarticons/react/CircleInfo.js';
import { Close } from 'pixelarticons/react/Close.js';
import { Collapse } from 'pixelarticons/react/Collapse.js';
import { Comment } from 'pixelarticons/react/Comment.js';
import { CornerDownRight } from 'pixelarticons/react/CornerDownRight.js';
import { Database } from 'pixelarticons/react/Database.js';
import { Download } from 'pixelarticons/react/Download.js';
import { Pencil } from 'pixelarticons/react/Pencil.js';
import { File } from 'pixelarticons/react/File.js';
import { FileText } from 'pixelarticons/react/FileText.js';
import { Folder } from 'pixelarticons/react/Folder.js';
import { FolderPlus } from 'pixelarticons/react/FolderPlus.js';
import { Gear } from 'pixelarticons/react/Gear.js';
import { Layout } from 'pixelarticons/react/Layout.js';
import { Lightbulb } from 'pixelarticons/react/Lightbulb.js';
import { Link } from 'pixelarticons/react/Link.js';
import { ListBox } from 'pixelarticons/react/ListBox.js';
import { Menu } from 'pixelarticons/react/Menu.js';
import { MessageText } from 'pixelarticons/react/MessageText.js';
import { Monitor } from 'pixelarticons/react/Monitor.js';
import { MoreHorizontal } from 'pixelarticons/react/MoreHorizontal.js';
import { Notes } from 'pixelarticons/react/Notes.js';
import { Open } from 'pixelarticons/react/Open.js';
import { PenSquare } from 'pixelarticons/react/PenSquare.js';
import { Pause } from 'pixelarticons/react/Pause.js';
import { Plug } from 'pixelarticons/react/Plug.js';
import { Plus } from 'pixelarticons/react/Plus.js';
import { Reload } from 'pixelarticons/react/Reload.js';
import { Robot } from 'pixelarticons/react/Robot.js';
import { Save } from 'pixelarticons/react/Save.js';
import { Script } from 'pixelarticons/react/Script.js';
import { Search } from 'pixelarticons/react/Search.js';
import { SlidersHorizontal } from 'pixelarticons/react/SlidersHorizontal.js';
import { Square } from 'pixelarticons/react/Square.js';
import { StopSolid } from 'pixelarticons/react/StopSolid.js';
import { Terminal } from 'pixelarticons/react/Terminal.js';
import { Tools } from 'pixelarticons/react/Tools.js';
import { Trash } from 'pixelarticons/react/Trash.js';
import { Upload } from 'pixelarticons/react/Upload.js';
import { Users } from 'pixelarticons/react/Users.js';
import { Wand } from 'pixelarticons/react/Wand.js';
import { CircleQuestion } from 'pixelarticons/react/CircleQuestion.js';
import { Power } from 'pixelarticons/react/Power.js';
import { Attachment } from 'pixelarticons/react/Attachment.js';
import { Copy } from 'pixelarticons/react/Copy.js';
import { GitBranch } from 'pixelarticons/react/GitBranch.js';
import { Undo } from 'pixelarticons/react/Undo.js';

const ICONS = {
    add: Plus, agent: SlidersHorizontal, ask: CircleQuestion, attach: Attachment, copy: Copy, fork: GitBranch, rollback: Undo, back: ArrowLeft, boot: Power, chat: MessageText,
    check: Check, close: Close, collapse: ChevronDown, compact: Collapse, console: Terminal, context: Database,
    contextEng: Wand, debate: Comment, delegate: Users, done: CheckboxOn, download: Download, edit: Pencil,
    expand: ChevronRight, external: Open, file: File, fileText: FileText, folder: Folder, folderAdd: FolderPlus,
    hideSide: ArrowBarLeft, info: CircleInfo, integrations: Plug, link: Link, log: ListBox, machine: Monitor,
    menu: Menu, mode: Script, model: Robot, more: MoreHorizontal, newChat: PenSquare, notes: Notes,
    panel: Layout, pause: Pause, pending: Square, reload: Reload, save: Save, search: Search, send: ArrowUp,
    settings: Gear, skills: BookOpen, stop: StopSolid, sub: CornerDownRight, thinking: Lightbulb, todo: Checkbox,
    tools: Tools, trash: Trash, up: ChevronUp, upload: Upload,
};

export default function Icon({ name, size, label, className }) {
    const Svg = ICONS[name];
    if (!Svg) return null;
    const cls = `icon${size ? ` i${size}` : ''}${className ? ` ${className}` : ''}`;
    return label
        ? <Svg className={cls} role="img" aria-label={label} focusable="false" />
        : <Svg className={cls} aria-hidden="true" focusable="false" />;
}
