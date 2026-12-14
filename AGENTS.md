# AGENTS.md — tinyemu-agent

Guidance for AI agents and people changing the agent. Every user-visible behaviour is
in [README.md](README.md); keep it in step with the code. **Don't commit or push
unless asked.**

GPL-3.0-or-later. It builds on git submodules under `deps/` (`git submodule update
--init`): `jsLab` (the VM runtime, GPL), `bash.js` (MIT), `TinyEMU` (the emulator and
its WebAssembly engine, MIT) and `TinyEMU-distros` (the guest images, MIT). Change
those in their own repositories, then move the submodule; never edit `deps/` here.

## What it is

A static page, a React app built with Vite: a sidebar of **projects** and their chats,
the open chat, and a panel for its environment. Each chat runs an agent loop against
the model it picked, with tools that act in its **environment**: bash.js in the page,
or a TinyEMU VM (x86 or RISC-V) in a Web Worker through `deps/jsLab/lib/vm/`. Each
project has its own workspace volume. `npm run dev` serves it, `npm run build` makes
the site in `dist/`, `npm test` runs the Node tests.

Three layers:
- `js/`: the agent, with no DOM and no React, so Node can test it;
- `src/app/`: what the page does (state and actions, no JSX);
- `src/components/`: React components that draw it.

## Map

| Piece | Owns |
|-------|------|
| `src/main.jsx`, `index.html`, `src/styles.css` | The entry: `boot()`, one `createRoot` in `StrictMode`, the one stylesheet |
| `src/app/store.js` | Topics (`emit`, `useTopics`): how state reaches React |
| `src/app/state.js` | Shared state (`S`, `UI`), storage and formatting helpers; imports no other `src/app` module |
| `src/app/sessions.js` | Each chat's session and log items, the agent hooks (`uiHooks`), recording and saving chats |
| `src/app/agents.js` | Each chat's agent, turns, queued messages, ask_user, sub-agents' and debaters' chats, to-do lists, resuming after a reload |
| `src/app/chatOps.js` | Opening, making and deleting chats; saving and deleting projects |
| `src/app/world.js` | Skills library, projects and their runtimes (`rt`), the environment pool, `chatTools`, the system prompt per chat |
| `src/app/models.js`, `modes.js`, `mcpServers.js`, `settings.js` | Providers and picks; modes; MCP servers; settings |
| `src/app/files.js`, `machines.js`, `stats.js`, `data.js`, `dialogs.js`, `layout.js`, `boot.js` | Files tab; distros and VM options; per-chat figures; Settings → Data; dialogs; layout; start and `window.agentDemo` |
| `js/Agent.js` | The provider-independent loop, the provider interface, `createDelegate`, `createSlots`, compaction, trimming, clearing tool results |
| `js/debate.js` | `createDebate`: the debate tool's agents taking turns, their messages, agreement, its saved state |
| `js/context.js` | Context engineering: its settings, presets, what a compaction carries, the memory prompt |
| `js/tools.js` | Tool definitions and `createTools`: validation, shells, page-served files, per-file order, policies, ask_user, to-dos |
| `js/environments.js` | `EnvironmentPool`, `ProjectEnvs`, `Environment` (bash.js or a VM), `createJsBridge` |
| `js/providerStore.js`, `js/providers/*.js`, `js/extraBody.js` | Providers, presets, per-model settings, `Connections`; one file per wire format; `history.js` edits any of them by turns; the user's extra request fields |
| `js/modes.js`, `js/mcp.js`, `js/skills.js`, `js/projects.js`, `js/volumes.js` | Modes; MCP client and hub; skills; project records and storage keys; `VolumeHost` |
| `js/GuestBridge.js`, `js/bashjs.js`, `js/lineConsole.js`, `js/LinkedFolders.js` | The guest channel; bash in bash.js; bash.js's console (a line editor); linked folders |
| `js/python.js`, `js/pyodideWorker.js` | Python in bash.js: the commands, the mirror of the files, Pyodide's worker |
| `js/rewind.js`, `src/app/messages.js` | A message's buttons (copy, roll back, retry, fork) and notifications |
| `js/attachments.js`, `src/app/attachments.js` | Attachments: names, the message's note, the attachments tool; saving them in the chat's scratchpad folder |
| `js/figures.js`, `js/compaction.js`, `js/chats.js`, `js/pause.js`, `js/keepAwake.js`, `js/distros.js`, `js/zip.js` | Figures; compaction helpers; chat store; the pause-aware clock; keeping the page awake; where machines come from; zips |
| `js/machineImport.js`, `src/app/imported.js`, `public/sw.js`, `src/app/worker.js` | Machines imported from a release's `.tar`: reading it into OPFS; importing and deleting (Settings → Machines); the service worker that serves them and previews, and managing it (Settings → Service worker) |
| `src/app/highlight.js`, `src/components/Code.jsx` | Syntax colours (highlight.js, loaded on first use): tokens from its HTML, drawn as React elements |
| `js/preview.js`, `src/app/preview.js`, `src/viewers/` | Sandboxed previews of workspace files: headers, paths, CSS; the documents the page builds; the viewers of PDF, Word, spreadsheets and PowerPoint that run inside a preview |
| `src/app/tabs.js` | The page in several tabs: project ownership (Web Locks), handing over, other tabs' chats |
| `skills/`, `src/app/builtinSkills.js` | The built-in skills (docx, xlsx, pptx, pdf; `_shared/` files copied into several), bundled as text and installed into the library at boot |
| `vite.config.js` | The build, the dev server (no-store; local distros from `TINYEMU_DISTROS`), the release's extra files |
| `tests/*.test.mjs` | Node tests: tools and loop, projects, providers, modes and to-dos, context engineering, MCP (against `tests/fixtures/mcpServer.mjs`) |

The engine (`x86emu-wasm.{js,wasm}`) isn't in `deps/` or the site: it loads from
TinyEMU's Pages, the guests from TinyEMU-distros' Pages. The engine has both machines
(PC and RISC-V); kernel arguments (`vmOptions`) are per arch.

## How a tool call travels

1. The provider's `step()` returns tool calls. `Agent` resolves each name, runs them
   all at once, each with its own AbortController, and returns one result per call,
   in order, each cut to the output cap.
2. `tools.run()` validates the input, waits for a booting VM (60 s), runs the
   handler, and **never throws**: a failure is `{ content, isError: true }`.
3. read, edit and write under `/workspace` or `/agent/skills` (no `..`) are served
   by the page from the volume store, without the VM.
4. Other handlers build a shell script and call `bridge.exec()`, which writes
   `/req/<id>/{inputs, script, cwd, go}` into the `agent` volume and polls for `rc`.
   The page's clock enforces timeouts by writing `kill`.
5. In the guest, `agentd` starts the job: it sources the shell's `env`, runs the
   script in a new session (`setsid`), sourced so `exit` and `cd` work, and writes
   `out`, `cwd.after`, `env.after` and, last, `rc`.

## Rules that keep it working

### The guest channel
- **Never send data over the console.** Its input FIFO is 1 KB and drops overflow;
  it carries only `BOOTSTRAP`.
- **Mount 9p with `msize=32768`.** TinyEMU's virtqueues have 16 descriptors and no
  indirect ones; the default msize hangs the mount.
- **`rc` is written last**, by rename: its existence means the job finished. Read
  `rc` before the final `out`.
- **A long output stays in the guest:** the page re-reads `out` whole to stream it,
  so it stops streaming past `STREAM_MAX`, and a bash call asks for its last
  `keepLines` lines, which the job writes to `out.tail` (with `out.lines`) before
  `rc`. jsLab's volumes have no partial reads. The test bridge doesn't cut, so
  `tools.js` cuts what a bridge returns uncut (`lastLines`).
- **Time on the page's clock, `pauses.now()`** (`js/pause.js`), never the guest's or
  `Date.now()`: a frozen tab, sleep or the debugger stops the VM too, and that time
  mustn't time a job out. `Agent._run` asks a step again once if it failed after a
  pause.
- **The guest's clock skips pauses** (`skip_pause_gap` in TinyEMU's run loop), so
  Linux doesn't report RCU stalls; the page then resets the guest's date
  (`GuestBridge.syncClock()`).
- **Keeping the page awake** (`js/keepAwake.js`) runs only during turns. The wake lock
  is asked for again on `visibilitychange`. The tone must stay above Chrome's -72 dBFS
  silence threshold, and plays on the audio clock (a hidden tab's timers are
  throttled). The in-app browser refuses wake locks: test them in Chrome.

### Tools
- **Every tool name is snake_case** (tested), and a new one must be too. A call's
  name that matches none goes through `resolveToolName`: exact, then `snakeCase`,
  then loosely (no case, `-`, `_` or spaces), so `Bash` and `TodoWrite` still run.
  The Agent resolves it before `toolStart`, so cards and stats show the real tool.
  Use the constants (`BASH_TOOL`, `DELEGATE_TOOL`, ...), never a literal.
- **Saved names may be the old ones** (`Bash`, `TodoWrite`): settings, modes and a
  chat's figures are carried over through `resolveToolName` when loaded; anything
  else that compares a saved call's name (a card, a resumed turn) resolves it first.
  Provider histories keep them as they were: they are sent back verbatim.
- **One cap for every result** (`Agent._runCall`): the `toolOutputMax` setting, and
  never more than a quarter of the window. Don't add per-tool caps.
- **A stopped call answers at once**, even if the tool ignores the signal; for bash
  the bridge also kills the job.
- **Per-file ordering:** read, edit and write of one path run in order (`inOrder`),
  so an edit can't lose a concurrent change. bash isn't ordered.
- **Shells:** a name with a cwd and exported variables. Only a real change updates
  either, so a parallel call that didn't move can't undo one that did. A bash call
  that moves its shell says so in its result (`movedNote`): models otherwise lose
  track of the directory. The test bridge mirrors the guest's job script; keep the
  two in step.
- **Page-served files** only for paths the guest really has on that volume: `..`
  always goes to the guest, and a VM whose `/proc/mounts` lacks a 9p mount gets none.
- **bash in bash.js:** it has no per-call cwd, so `run()` `cd`s first. Each `exec()`
  gets the call's signal: without one a pure-CPU loop runs on microtasks, frozen
  until `maxLoopIterations` (a million since bash.js 1.1.0, ~15 s); with one, its
  loops yield to the event loop every 1024 iterations, so a stop or timeout ends it.
  `run()` still answers at once when cut off (a utility already running, such as a
  long `sort`, finishes first). Calls in one session run one
  at a time, which is what lets a session's file callbacks attribute writes to its
  current call (`written`); keep the callbacks per session.
- **bash.js's console is its own shell** (`__console`, `Environment._makeConsole`): the page's
  terminal sends keys to `js/lineConsole.js`, which edits the line and runs it there, so
  it never moves a chat's shell. Its output is CRLF for xterm.js (`convertEol` is off for
  the VM). A command has no timeout; Ctrl-C and a fresh boot stop it.
- **Python in bash.js is Pyodide on a mirror** (`js/python.js`): Python's files are
  synchronous and the volumes aren't, so the files are copied in before a run (only
  those whose signature, `size:mtime:ino:gen`, moved) and what Python changed is
  copied back after it. The worker keeps the volume's mtime on what it was given,
  which is how it tells Python's writes. Runs are one at a time per bash.js.
  bash.js's commands are global: a python command finds its session by `stat` of
  `SESSION_PATH`, which the session's callbacks answer, so keep that in `tracked`.
  A cut-off run ends the worker (`signal` per call) unless it hasn't started Python
  (`cancel`); a new worker starts with an empty mirror (`reset`).
- **Python's worker starts from a `data:` URL** (its source imported `?raw`), so its
  origin is opaque and the model's Python can't open this site's IndexedDB: keep it
  that way, and keep `pyodideWorker.js` free of imports but Pyodide's own (pinned,
  `PYODIDE_VERSION`; PyPI wheels pinned in `PYPI_PACKAGES`, installed `deps=False`).
  The CSP allows `data:` workers for it. Chrome before 150 (or with the change off
  by policy) gives a `data:` worker the page's origin, so the worker runs nothing
  unless `self.origin` is `'null'`: keep that check.
- **Escaping:** paths go into scripts through `shQuote`; large or binary input goes
  in as a file. Never interpolate model input unquoted.
- **The tool list is dynamic:** `tools.defs` is read at each send (skills, MCP
  servers, settings, modes change it), and `Agent.send` hands a changed list to the
  provider through `setTools`.
- **A view's policy chooses tools** (`withPolicy(fn)`: true, false, or undefined for
  the `isEnabled` default), and `run` refuses what the view doesn't offer.
  `without()` always wins: sub-agents never get ask_user. delegate is the
  sub-agent mode's choice (off as it ships). `withOwn([{ def, run }])` adds tools of
  one view only, which no policy turns off (a debater's end_debate); they aren't in
  `ALL_TOOL_NAMES`, so Settings has no toggle for them.
- **ask_user, the to-do tools and the scratchpad are the page's.** ask_user never reaches a
  sub-agent and doesn't wait for the VM; `validateInput` checks top-level types only,
  `askQuestions` the items. To-do lists are per agent, on its chat record
  (`ctx.meta.chatId`), and never touch the guest. The scratchpad's notes are the file
  `SCRATCHPAD.md` in the chat's scratchpad folder, read and written through the
  project's volume host (not the guest); `c.scratchpad` is a copy, refreshed at each
  call and send, because a compaction's `carry` can't wait for a read.
- Grow `tests/tools.test.mjs` with every tool change.

### Projects and environments
- **A volume has one writer: the page or one VM.** `VolumeHost` hands the workspace
  to a VM (`handTo`: flush and close first) and takes it back after the VM flushed and
  stopped. Everything that touches a project's files goes through its host
  (`rt(p).volumes`); never open a workspace's IndexedDB store elsewhere.
- **So a project runs one VM at a time.** `ProjectEnvs.slot` serializes starts,
  pauses and discards; starting another machine waits for the running one's chats to
  be idle and pauses it. Different projects' VMs run side by side.
- **Environments are shared, shells aren't.** One `Environment` per (project, key);
  each chat gets its own shell. `users` is every chat assigned to it (for "no other
  chat uses it"), `working` the chats with a turn running.
- **A VM starts on demand:** its bridge awaits `env.ready()` (start or resume), so
  sending never waits for the VM. A VM that failed after it started still holds its id
  and the volumes: `_start` stops it first (not waiting long for its flush). Idle VMs are paused by `pool.sweep()`; bash.js never
  is. Fresh boot (`discard()`) makes new tools, which the page hands to the chats.
- **The default project keeps the storage keys from before projects**, so old
  workspaces, chats and saved states still load.
- **Scratchpad folders are a folder of the workspace volume**, `/.scratchpads/<chat
  id>`, seen at `/scratchpads/<chat id>`: no 9p slot is left for a volume. A mount
  may name a folder of its volume (`MOUNTS`' third field, `onMount`), which bash.js
  and page-served files use; the guest bind-mounts it in `PREPARE`, not
  `BOOTSTRAP`, so a VM resumed from an older saved state gets it too. A chat's
  folder is made by `ensureScratchpad` (a new chat, every send, a sub-agent's or
  debater's chat) and deleted by `removeScratchpad` wherever a chat record goes; a
  new way of deleting chats must call it. The Files tab hides `.scratchpads` in the
  workspace, and Settings → Data's Empty workspace keeps it.
- **A sub-agent's or debater's prompt is made after its view** (`system(ctx,
  meta)`), so `SCRATCHPAD_DIR` is its own chat's folder, not the delegating chat's.

### Skills
- **Three JS volumes of at most four** (`agent`, `workspace`, `skills`): the engine
  has 4 9p slots, one left for the distro's config.
- **The library is the page's**, never handed to a VM: each VM mounts a copy, rewritten
  when it starts and when `skillsHost.version` moved. Never write the library's
  IndexedDB directly. The copy deletes before it writes, so parallel calls share the
  one in flight for that VM (`_syncSkills`).
- **Use `skills.enabled()` for anything the model sees** (the tool, `@id` expansion,
  the `@` list); `list()` is for Settings.
- **List skills in the tool's description:** the APIs reject extra top-level fields on
  a tool definition, and the tool must not exist while no skill is on (an empty `enum`
  is invalid).
- **Settings is a modal dialog:** report imports there (`skillsNote`), never in the
  chat behind it.
- **Built-in skills are `skills/<id>/`,** bundled with `import.meta.glob` (`?raw`), and
  written into the library at boot like imported ones (`installBuiltins`). A file of
  `skills/_shared/` goes into the skills `SHARED` names. A release replaces only a copy
  whose hash is the one the page last wrote (`settings.builtinSkills.installed`): an
  edited copy, or a user's skill with that id, stays. A deleted one stays deleted
  (`removed`): a new way of deleting skills must call `forgetBuiltin`.
- **Their Python is Pyodide's, in bash.js:** only the packages `js/python.js` installs,
  or Pyodide's own (loaded when the *main* script imports them; a helper module's imports
  aren't seen, so the skill tells the model to import such a package itself). Python
  stays loaded between commands, so a library that picks a backend at import keeps its
  first choice: pypdf's AES (`pdf_aes.enable_aes`). There is no LibreOffice, pandoc or
  poppler, and the model can't see images its tools make (only those you attach, and
  only on some models): a skill checks its output with scripts that print text. Every script gets the SPDX header, and `tests/tools.test.mjs` checks each
  skill's frontmatter and the scripts its `SKILL.md` names.
- **Test a skill's Python in the browser:** a bash.js chat and `agentDemo.tools.run(
  'bash', …)`. Node has no Pyodide. Editing a file under `skills/` reloads the dev page,
  and the reload installs the new copy (an unedited one).

### MCP servers
- **Streamable HTTP only.** Keep `Accept` with both types, `MCP-Protocol-Version` after
  initialize, `Mcp-Session-Id` once given; a 404 with a session means it expired:
  initialize again and retry once. Server requests are answered (ping) or refused.
- **Their tools join as `extraTools`**, checked by `checkMcpInput` (not
  `validateInput`, which assumes flat schemas). Names are `mcp__<server>__<tool>`, at
  most 64 characters (hashed when longer), made unique across servers (`_2`, ...) in
  `McpHub.tools()`.
- **One connection attempt at a time:** a call to a server that is connecting waits for
  that attempt (or Stop); only a failed one is replaced. An attempt that was replaced
  closes its own session. Connecting has a timeout (`CONNECT_MS`).
- **Headers are secrets,** kept like provider keys and sent only to their server.

### Linked folders
- **They are copies, synced:** the File System Access API is async and 9p is served
  synchronously, so a picked folder can't back a volume.
- **Firefox and Safari can't link:** there the button copies a folder in once; don't
  call that a link.
- **The root's inode is the link.** A missing root, or one with a new inode, unlinks
  without touching the disk; otherwise a recreated empty folder would read as "every
  file deleted" and empty the user's folder.
- **Unlink before removing,** on the sync chain, and re-check the root's inode before
  every deletion on disk (`stillLinked()`): a delete racing a sync once deleted the
  files on disk. Keep both.
- **A deletion on disk is never recursive,** and a file goes only if its signature is
  still the scan's (`_deleteDisk`): the user may save into the folder while a pass
  runs. What was spared keeps its baseline, so the next pass copies it in.
- **Renaming or moving keeps links whole:** the Files tab refuses a link's root, or a
  folder with one inside (`_whyNotMove`), and syncs after moving.
- **Read-only links never write to the disk;** their baseline is saved even when
  nothing was copied, so a later disk change still conflicts.
- **Sync at actions, not on a timer** (tool calls, sending, refresh, window focus);
  `sync()` coalesces a burst into one running and one queued pass.
- **Change detection:** disk `size:lastModified`, workspace `size:mtime:gen` (`gen`
  catches a same-second edit); a changed signature is confirmed by hashing.
- **Testing:** an OPFS handle (`navigator.storage.getDirectory()`) with
  `agentDemo.linkFolder(handle, dir)` exercises the same code; Reconnect can't be
  tested that way.

### Going back in a chat (roll back, retry, fork)
- **A message that starts a turn records where the history stood** (`ev.hist = { mark,
  epoch }`, the provider's `historyMark()`, which counts `exportHistory()`'s
  messages). Rolling back cuts there (`Agent.rewind` → `truncateHistory`). A new
  provider must offer both, or every rollback tells the conversation again.
- **A compaction or trim moves the chat's `histEpoch` on** (`uiHooks.compacted`), and so
  does a model that couldn't import the history: marks of an older epoch are never
  used. Then the history is started again from the chat's events (`eventsTranscript`,
  `resetHistory`), and the epoch moves on again. Clearing tool results keeps indices,
  so it doesn't. A new way of rewriting the history must move the epoch.
- **Only turn starts are places to go back to** (`startsTurn`): a message sent during a
  turn (`took`) or an ask_user answer went in among tool results, and cutting there
  would part a call from its result (Claude rejects that).
- **Never while a turn runs** (`canRewind`): the history is complete only between turns.
- **What goes:** events after the cut, the history after the mark, and the chats of
  sub-agents and debaters whose calls were in the part that goes (`dropSubChats`, which
  calls `removeScratchpad`). Files aren't rolled back.
- **A fork copies** events, the cut history (or `c.restoreText`, told once by
  `buildAgent`), to-dos and the scratchpad folder; attachment paths in its events are
  rewritten to its own folder. The note a message carries names `attachments/` in "your
  scratchpad folder", never a chat id, so a fork's history reads right.
- **Log items carry their event** (`it.ev`, set by `startTurn`, `deliver`, the `text`
  hook and `drawChatEvent`): the buttons find the event by identity. A new way of
  adding a user or assistant message must set it.

### Attachments
- **Saved when attached,** into `/.scratchpads/<chat>/attachments/` through the
  project's volume host, and listed on the session (`s.attachments`) until sent; a
  message's event keeps them (`files`), so a rollback or Stop puts them back. Writing
  needs `ownsChat`.
- **The attachments tool is the page's** (`createTools({ attachments })`), like the
  scratchpad: no VM, and a sub-agent lists its main chat's.

### Context and compaction
- **Client-side, one way for every provider:** `compact()` has a tool-less `fork()`
  summarize `provider.transcript()`, then `resetHistory()`. The history is replaced
  only once a summary exists, and a failed automatic compaction doesn't stop the turn.
- **The context size is the last response's** input + cache + output, so it lags one
  request; after a compaction it is an estimate until the next response.
- **When:** before a message and between steps, at `threshold × (window −
  min(maxOutput, window/2))`, and once per turn on an overflow error. Never during a
  step.
- **`resetHistory` starts a new conversation**, so no thinking block is edited (Claude
  checks).
- **A request with no tools omits `tools`:** some servers reject `[]`.
- **Context engineering edits the history only by whole turns or tool results**
  (`js/providers/history.js`, through each provider's adapter): a turn starts at a
  user message that isn't tool results (in Claude's, a message sent meanwhile rides
  inside the tool results and starts nothing), so dropping turns never parts a call
  from its result and never edits a reply (Claude's thinking). A summary or note goes
  before the next turn's text, not as a message of its own. A new provider needs
  `transcript()` entries with `turn`, `resetHistory(text, keep)`, `dropTurns` and
  `clearToolResults`; without `dropTurns` the Agent only summarizes everything.
- **Clearing and trimming change the history in place:** the next request misses the
  prompt cache once, which is why both run at a threshold, not at every step. The
  context size after them is an estimate until the next response.
- **The memory file is read before a user message** (`refreshMemory`), never
  mid-turn, so the system prompt (and its cache) stays steady during a turn.
- **A preset sets every context setting but the user's own text** (`compactPrompt`,
  `memoryPath`). A new context setting goes in `CONTEXT_DEFAULTS` and
  `normalizeContext`, and in each preset that should change it.
- **The Context panel measures only the total**; its parts are estimates from text
  (`js/figures.js`, tested) and always add up to the window.

### The loop
- **An empty reply is `stop: 'empty'`** and stays out of the history (Claude rejects
  an empty assistant turn); `retry()` re-sends the same request, so it is only offered
  when the history ends with a user message or tool results.
- **Network failures wait** (5, 5, 10, 10, then 20 s, woken by `online`) up to
  `networkRetries` times in a row (15; 0: no limit). An error with an HTTP status is
  never retried that way, so a provider's HTTP errors must carry `status`
  (`apiError` in openai.js). A provider must leave a failed request out of its
  history.
- **Messages sent during a turn** are added after the step's tool results, never
  mid-step: a provider needs all of a step's results together. On Stop they go back
  in the box.
- **Settings that are functions are read when used,** so a change applies to a
  running turn.
- **Log entries are plain JSON** (`{ agent, type, ... }`); a failing log callback
  never stops the agent.

### Delegate
- **Sub-agents get the caller's tools less ask_user and debate, in their own shell,** then the
  sub-agent mode's policy (`toolsFor`), which turns delegate off unless the user turns
  it on. Only the final message goes back; a turn without one is asked for a report
  (`WRAP_UP_TRIES`).
- **Sub-agents that delegate:** each level is one deeper (`ctx.delegation`), refused
  past `SUBAGENT_MAX_DEPTH`. One waiting for its own sub-agents lends them its place
  among `maxConcurrent` and takes it back after: keeping it would deadlock. A
  sub-agent's chat may have a sub-agent's chat as its parent: use `mainChatOf(c)`
  (`descendsFrom`) for "the chat the user started", never `chatById(c.parent)`.
- **A sub-agent's chat may be gone** once it finished (`subAutoDelete`,
  `removeFinishedSub`, after the view's `done`): look it up (`subChatOf`) and cope
  with null. Only a `'done'` one goes, and never while a chat of its own sub-agents
  stays, so no sub-agent's chat loses its parent that way.
- **`fork()` shares the client or engine, not the history.** WebLLM forks share one
  engine, so generations queue on it (`_exclusive`).
- **`maxConcurrent` caps sub-agents at once;** the rest queue, and Stop can leave the
  queue. The page's delegate and debate share one `createSlots` (`running`): a debate
  holds one place, and lends it while a debater waits for its own sub-agents.

### Debate
- **The main agent's only.** Sub-agents' tools are `without(ASK_TOOL, DEBATE_TOOL)`,
  and so are debaters'; a call with `ctx.delegation` is refused. Debaters work in the
  built-in debater mode (`debater: true`, hidden), then get end_debate through
  `withOwn`, so the mode can't take it away.
- **Each debater sees only the others' statements,** the files they changed, a
  count of their bash calls, and their votes: never their calls. Its own provider
  fork keeps its whole conversation across turns.
- **Agreement:** end_debate in a turn is a vote; a turn without one withdraws it, and
  a turn that changed a file withdraws everyone else's. It ends when every vote is
  in, or at `max_rounds` (capped by Settings). A change is edit or write, or a bash
  call whose toolEnd `written` lists paths: bash.js reports them (its session's file
  callbacks note what each call changed outside /tmp; bash.js's own `wrote` flag goes
  to `ctx.out.wrote`). The VM can't tell (`written` null), so its bash calls never
  count: counting every command would never let a reviewer that runs the tests
  agree. The prompts tell debaters to change files with edit and write. A path under
  `/scratchpads` is never a change: a debater's folder is its own.
- **Its state is plain JSON** (`save(state, ctx)`, before and after every turn, null
  at the end), kept on the chat that started it (`c.debates[callId]`). A resume
  rebuilds each debater from its chat's history, and one with none starts again from
  the topic (`spoken` false). A new field the loop depends on goes in that state.
- **Debaters' chats share the debate call's `callId`;** they are told apart by
  `c.debate.index`. `subChatOf` skips them; use `debatersOf`.

### Providers
- **Implement the interface** at the top of `Agent.js`: `step()` returns `{ stop,
  toolCalls?, detail? }`; `fork`, `setTools`, `setSystem`, `setEffort`, `setTuning`,
  `transcript`, `resetHistory`, `exportHistory`/`importHistory`, `pendingCalls`.
- **Images:** `addUser(text, images)` takes `[{ mediaType, data }]` (base64), sent only
  when `provider.images` is true (`setTuning`'s `images`, from `modelTakesImages`: the
  model's ⚙ setting, else its listing's `vision`, else yes for Claude, OpenAI and
  Gemini (`IMAGES_BY_DEFAULT`, by provider type in the store), no for the rest). A
  provider that can't send them ignores them; `transcript()` marks each as `[an image]`
  (compaction text only). The page decides what goes (`imagesOf` in agents.js: Settings
  → Agent → Images, `imagesFor` shrinking and re-encoding in the page; it marks the
  event's files `seen` and says in a note why images weren't sent); a listing
  that says what a model takes sets `vision` (`visionOf`), never a branch on the preset.
- **Report usage once per response, after the text,** in the page's shape (`input`
  uncached, `output` with thinking). The page times speed from the first token.
- **Send history back verbatim,** under the names it came in: Claude's thinking and
  fallback blocks, `reasoning_content` / `reasoning` / `reasoning_details`, and
  `extra_content` (Gemini's thought signatures, which Gemini 3 requires back).
- **One OpenAI-style client for every preset:** handle a quirk in it for all, never
  with a branch on the preset. A tool-call delta without `index` starts a call only if
  it names a function or brings a new id (`callIndex`).
- **A reply cut off inside a tool call is dropped,** not run.
- **Send nothing that isn't set** (response size, temperature): servers differ in what
  they accept (`max_completion_tokens` for OpenAI; Claude refuses `temperature` with
  thinking). A model's own settings come through `setTuning` and win over Settings →
  Context's window.
- **Extra request fields go in last** (`withExtraBody`), filled from the provider's
  current settings at each request, so a retune applies. A placeholder with no value
  drops its field (send nothing that isn't set). They never replace `PROTECTED` fields;
  a new field the page must own goes there. A new variable goes in `EXTRA_BODY_VARS`
  and in each provider's call, and README.
- **A preset must allow the page (CORS):** check its preflight and that its error
  answers carry `Access-Control-Allow-Origin`.
- **API keys go only to their provider,** in a header, never a URL. `?baseURL=` is
  loopback-only.
- **One loaded provider per (provider, model);** every chat gets a `fork()`, so no two
  share a history. Don't hard-code model ids: lists come from the APIs.

### Prompts and modes
- **A chat's prompt is its mode's template** rendered by `renderPrompt()` with
  `promptVars(c)` (`MODE`, `ARCH`, `OS_NAME`, `MODEL_NAME`, `MODEL_ID`), read at every
  send. Sub-agents get the sub-agent mode's template with the delegating chat's
  variables. A new variable goes in `promptVars()`, `PROMPT_VAR_HELP` and README.
  Debaters get the debater mode's template, then `debaterPrompt` adds who they are.
- **Modes choose tools through a policy, never by rebuilding tools** (`chatTools(c)`
  reads the chat's mode at each use). Built-in modes can be reset, not deleted; only
  the built-in sub-agent mode is `sub`, only the built-in debater mode `debater`.
- **A new tool a built-in mode should turn off** goes in that mode's `tools`; a mode
  saved before the tool existed lacks it in `known`, and `modeShape` adds the
  built-in choice. A record with no `known` counts as knowing every tool but debate.
- **A built-in prompt is saved only if edited** (`ModeStore.save`), so an unedited
  one takes a release's new prompt. Earlier releases saved them all: `PAST_PROMPTS`
  holds those prompts' hashes, and a saved one loads as today's. Don't add to it;
  changing a built-in prompt needs nothing more.

### The page
- **State lives in `src/app` as plain objects changed in place; React subscribes to
  topics** (`emit(topic)` after a mutation). Chat records and sessions are saved and
  changed by `js/`, so never copy them into React state.
- **No React Compiler:** it memoizes on object identity, and these objects change in
  place. Memoize by hand where a stream redraws too much (`ChatLog` draws only a
  window of the last items, more as the reader scrolls up; its items redraw by
  their `v`).
- **`StrictMode` runs effects twice in development:** every effect cleans up, and
  `boot()` runs once.
- **Syntax colours** (`src/app/highlight.js`): highlight.js's HTML is parsed in an inert
  document and drawn by `Code.jsx` as spans with `hljs-` classes only, never inserted as
  HTML on the page; only a Markdown preview (sandboxed) takes it as HTML. Its colours are
  in `styles.css` and, for previews, `CODE_COLOURS` in `js/preview.js`.
- **Guest, model and file-name text go in as text only:** never
  `dangerouslySetInnerHTML` or `innerHTML`. That keeps keys out of the guest's reach.
  The model's replies are Markdown (`Markdown.jsx`): showdown's HTML is parsed in an
  inert document and rebuilt as React elements from an allowlist (no images, no
  attributes but checked http(s)/mailto hrefs and a code block's `language-` class);
  anything else shows as its source text. showdown has open advisories (ReDoS in
  links; XSS through `metadata` and table header ids): keep those options off, its
  HTML out of the DOM, and long replies (`MAX_MARKDOWN`) as plain text.
- **Wrap every `localStorage` access in try/catch;** the page must work without
  storage. Reading `globalThis.localStorage` itself throws when storage is blocked,
  so the stores' defaults go through `pageStorage()`.
- **Chats are events:** `uiHooks` records what it adds (`recordChat`), and a saved
  chat is drawn back from its events. A new kind of entry needs both, or it vanishes
  on reload.
- **Every hook, and every line after an `await` that adds to a chat, runs inside
  `inSession(s, …)`,** or it lands in whatever chat is open. Several turns run at
  once.
- **A turn records itself** (`c.turn`) so a reload can offer to resume it. Calls that
  were running come back "interrupted" (they may have half-run), except delegate,
  whose sub-agent resumes from its chat. Declining closes the open calls, since
  Claude rejects a `tool_use` without its result.
- **Figures live on the chat record** and stay plain JSON and bounded; a new figure
  usually means a new field on a log entry.
- **Batch console writes on a timer,** never `requestAnimationFrame` (it never fires
  in a hidden tab); per-chunk writes froze the page during boot.
- **The guest's tty size is set with `stty` through the bridge:** TinyEMU sends a
  size only at boot. Fix live resizing in TinyEMU/jsLab, not here.
- **Dialogs and menus are the page's own** (`Modal` over `<dialog>`, `openMenu`,
  `choose`); no library.
- **Icons go through `Icon.jsx`** (`<Icon name size label />`): pixelarticons' free
  set, each imported by its own file (`pixelarticons/react/X.js`, never the index,
  which pulls in all of them). Add a name to `ICONS` for a new one. An icon-only
  button keeps its `aria-label`; an icon beside text is aria-hidden. Its button gets
  `inline-flex` from a zero-specificity rule, so a rule that sets `display` wins.

### Saved state (snapshots)
- **A snapshot is the WASM memory plus TinyEMU's file-buffer table;** machine state
  kept elsewhere in JS isn't saved (jsLab's `docs/runtime.md`).
- **Restore only into the same wasm, config and disks:** `snapshotFingerprint` hashes
  them and the VM options. Anything new a resumed VM depends on goes into it, and
  changing `agentConfig` intentionally invalidates saved states.
- **Don't snapshot with I/O in flight:** a pending download never completes in the
  restored instance.
- **After a resume, `agentd` is still running:** use `GuestBridge.attach()`, not
  `start()`. Both set the guest's date.
- **Volumes aren't in the snapshot;** they persist on their own, and 9p has no client
  cache.
- **Settings → Data never deletes an IndexedDB database:** a worker holds them open
  and would write them back. It uses the volume hosts' operations and unlinks first.
- **Deleting a project is the one exception:** its VMs are discarded (the workers
  gone), its links unlinked, its host closed for good (`VolumeHost.close()`), and only
  then `deleteVolumeDatabases(projectStorageKeys(id))`. Its saved states go by key
  (`isProjectSnapshot`), machines this page never started included.

### Machines, the engine and the site
- **The distro list is TinyEMU-distros' `manifest.json`,** read at each load; without
  it only `DEFAULT_DISTRO` is offered. The `-lite` and `-agentic` images
  (`init=/bin/sh`) are what the agent expects.
- **Imported machines** (`js/machineImport.js`, `src/app/imported.js`): a release's
  `<name>.tar`, too big for the Pages (the agentic images), kept in OPFS
  (`tinyemu-machines/<name>/`, `machine.json` written last) and served by the page's
  service worker (`public/sw.js`) under `machines/<name>/`, so the engine boots, streams
  and fingerprints it as one on the Pages. The worker is plain JS in `public/` (a
  service worker controls only its own folder and below, and the bundle's files are in
  `assets/`), so it imports nothing: its constants are checked against the module's by
  the tests. It answers only its paths and lets everything else through, caching
  nothing. A VM of an imported machine starts only once the worker controls the page
  (`host.prepare`, `serveMachines` in `src/app/worker.js`; a hard reload asks it to
  `claim`). Importing over a machine or deleting it discards its VMs in every project
  and its saved states (`snapshotDistro`). Settings → Service worker can turn it off
  (`workerOff()`): everything that starts it goes through `serveMachines`, which refuses
  then.
- **Previews of workspace files** (`js/preview.js`, `src/app/preview.js`): served under
  `preview/<token>/<path>`; the worker asks the page (a MessageChannel per request, every
  tab at once; only the one that made the token answers), since the workspace is the
  page's. **Every preview response carries a CSP `sandbox` without `allow-same-origin`**
  (`previewHeaders`), and the worker refuses an answer that doesn't: an opaque origin is
  what keeps a previewed page's scripts out of the site's storage and keys. Keep both
  checks. An opaque document isn't controlled by the worker, so its subresources can't be
  served: the page inlines them as `data:` URLs (`inlineHtml`), and rewrites links to
  previews (navigations are served). Markdown gets no script at all (its CSP). The
  preview iframe has no `sandbox` attribute (some embedded browsers refuse such frames;
  the header does the job). showdown's HTML goes only into that sandboxed document,
  never the page's DOM.
- **Document previews** (PDF, Word, spreadsheets, PowerPoint) run their viewer *inside*
  the sandbox: `documentPage` carries the file as base64 and the viewer
  (`src/viewers/<kind>.js`, after `common.js`) and its libraries as `data:` URLs,
  under a CSP that allows only `data:`/`blob:` (no network, no inline script, no eval).
  Never parse a document or run a viewer library on the page itself, and keep anything
  from the file or a library out of the viewer page's HTML (base64 or `data:` only).
  The viewers and libraries are imported `?raw` and lazily (`VIEWERS` in
  `src/app/preview.js`), so they cost nothing until a document is opened; docx-preview's
  file isn't in its `exports`, so it is imported by its path in `node_modules`. SheetJS
  comes from its own CDN's tarball (the npm registry's `xlsx` is old and has advisories).
  The PowerPoint renderer is ours (`src/viewers/pptx.js`): the npm ones are jQuery-era or
  not open source.

### Several tabs
- **One tab owns a project** (`src/app/tabs.js`, a Web Lock per project): only it runs
  the project's turns and VMs and writes its volumes, chats and linked folders. A project's
  volumes and chats are loaded whole and saved whole per tab, so a second writer would
  undo the first's work, and a second tab's `offerResume`/`closeCut` would close a turn
  still running in the first. So: `saveChat` saves only owned chats; `VolumeHost`'s
  `readOnly` refuses writes and skips its timed saves; `links.sync` does nothing; the
  pool's `prepare` refuses a VM; `sendPrompt`, `newChatIn` and `deleteChat` refuse;
  `offerResume` and `closeCut` look only at owned chats. A new way of writing a project's
  data must check `owns(pid)` too.
- **Handing over:** the owner saves its chats, pauses its VMs and saves its volumes
  (`letGo`) before releasing the lock; the new owner reloads volumes and chats
  (`gained`, `VolumeHost.reload`) and offers to resume. A tab that doesn't own a project
  it shows queues for its lock, so it takes over when the owner closes. Owners announce
  saved and deleted chats over a BroadcastChannel; other tabs replace their copy
  (`replaceChat`), never one with a turn running.
- **Every boot goes through `agentConfig`:** no network, the JS volumes in the next
  free `fsN`, `${ASSET_BASE}` resolved. It boots a `data:` config, which needs engine
  v2026-11-23 or later.
- **The engine is pinned (`ENGINE`):** a saved state resumes only on its own wasm.
  `?engine=` takes a release name or a folder on the page's own origin, never another
  host.
- **Everything the page loads must be reachable from its imports,** as Vite bundles
  them. jsLab's VM worker is found next to its module, which a bundle breaks, so
  `world.js` imports it with `?worker&url`. CDN imports that stay (Anthropic SDK,
  WebLLM) carry `/* @vite-ignore */`.
- **No absolute paths for the page's own files** (`base: './'`): Pages serves it under
  `/tinyemu-agent/`.
- **A new bundled dependency needs its licence** in `LICENSES/` (`vite.config.js`).
- **Pages caches for 10 minutes:** right after a release, old and new files can mix;
  a hard reload fixes it. Test releases with `npm run preview` too.

## Verifying a change

1. **Unit tests:** `npm test`. On Windows they use Git Bash's `sh`.
2. **In a browser:** `npm run dev` (`.claude/launch.json` has it as `agent`, the built
   site as `dist`), and keep the page visible: hidden tabs are throttled.
3. **Without a model key:** `window.agentDemo`, in the dev server only (a build has it
   with `VITE_AGENT_DEMO=1 npm run build`): (`useProvider(scripted, label)`,
   `send(text)`, `tools.run('bash', …)`, `setChatEnv`, `pool`, `pauses._add(ms)`, …).
   Use it rather than importing `/src/app/…` from the console, which loads a second
   copy of the modules. Each chat gets a `fork()` of a scripted provider, so its first
   fork answers as the main agent and later ones as sub-agents. For MCP, run
   `tests/fixtures/mcpServer.mjs`.
4. **Saved state:** `?nosnapshot=1` cold-boots; Save state, reload and check, to test
   a resume.
5. **Clean up** the files, projects, chats, providers and modes you made.
6. **Say what wasn't tested:** real API keys and real drag and drop have only been
   exercised with fakes.

**A change to the engine** (TinyEMU's C sources or `wasm/lib.js`) is made in TinyEMU:
move `deps/TinyEMU`, build the wasm, and open the page with
`?engine=deps/TinyEMU/dist/wasm/`:

```bash
docker run --rm -v "$PWD/deps/TinyEMU":/src -w /src emscripten/emsdk:3.1.74 make -f Makefile.js
```

On Windows Git Bash, add `MSYS_NO_PATHCONV=1` and use `"$(pwd -W)"`. Once TinyEMU
publishes the release, move `ENGINE` in `js/distros.js` to it.

## Conventions

- **LF line endings** (`.gitattributes`); check with `tr -cd '\r' < f | wc -c`.
- **Few dependencies, pinned exactly,** GPL-3.0-compatible, with `package-lock.json`
  committed. Provider SDKs load from a pinned CDN URL only when chosen; anything
  loaded only sometimes goes through `import()`.
- **Every source file** starts with `SPDX-License-Identifier: GPL-3.0-or-later` and a
  header comment on its job (a skill's `SKILL.md` excepted: it starts with its
  frontmatter).
- **Match the surrounding code:** ES modules, `'use strict'` (not in `.jsx`), function
  components and hooks, four-space indents, comments that say why, not what.
- **Update README.md** for any change a user would notice, and this file for any new
  rule or trap.
