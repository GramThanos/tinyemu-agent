# TinyEMU Agent

A chat page that turns your browser into an AI agent's computer. Each chat's tools run
in an **environment**: [bash.js](https://github.com/gramthanos/bash.js) in the page,
or a Linux VM, TinyEMU's x86 or RISC-V emulator compiled to WebAssembly. Chats are
grouped into **projects**, each with its own files. The model gets six tools (`read`,
`edit`, `write`, `glob`, `grep` and `bash`), and they all act in the chat's environment, plus a
`skill` tool for the [skills](#skills) (built-in ones for Word, Excel, PowerPoint and PDF
files, and any you import), a `delegate` tool that hands a task
to a sub-agent, a `debate` tool in which agents take turns on a topic until they
agree, `ask_user`, with which it asks you questions, and a to-do list
(`todo_write`, `todo_read`). You can turn any of
them off in [Settings](#settings).
Nothing runs on a server except a static file server. The site, built from these
sources by this repository's `deploy` workflow, is published at
<https://gramthanos.github.io/tinyemu-agent/> (see [Publishing](#publishing)).

It builds on other projects, checked out as git submodules under `deps/`:
[jsLab](https://github.com/gramthanos/jsLab) (the VM runtime: `VMManager`,
snapshots, volumes), [bash.js](https://github.com/gramthanos/bash.js),
[TinyEMU](https://github.com/gramthanos/TinyEMU) (the emulator, whose WebAssembly
engine the page runs) and [TinyEMU-distros](https://github.com/gramthanos/TinyEMU-distros)
(the guest images). Clone with `git clone --recursive`, or run
`git submodule update --init` in an existing checkout.

- [Quick start](#quick-start)
- [Using the page](#using-the-page)
- [Projects and environments](#projects-and-environments)
- [Models](#models)
- [Integrations (MCP servers)](#integrations-mcp-servers)
- [The VM](#the-vm)
- [Tools](#tools)
- [The server](#the-server)
- [Publishing](#publishing)
- [What the browser keeps](#what-the-browser-keeps)
- [Security](#security)
- [How it works](#how-it-works)
- [Tests](#tests)
- [Troubleshooting](#troubleshooting)
- [Files](#files)

## Quick start

You need:
- Node.js 20.19 or 22.12 or later, with npm;
- the submodules (`git submodule update --init`) and the build tools (`npm install`);
- a current browser: Chrome 95+, Safari 15.4+ or Firefox 131+, for WebAssembly
  exception handling;
- a connection to GitHub Pages: the page loads the emulator from
  [TinyEMU's Pages](https://gramthanos.github.io/TinyEMU/) and the systems from
  [TinyEMU-distros' Pages](https://gramthanos.github.io/TinyEMU-distros/). Nothing
  needs downloading first.

```bash
npm install
npm run dev
```

Then open <http://localhost:8000/>. (`npm run dev` is Vite's dev server: a change to
the page's code shows at once. To use a built copy instead, see
[Publishing](#publishing).)

1. Open **⚙ Settings** (bottom left) → **Models**, pick a kind of provider and press
   **Add provider**. Paste its API key (or a URL, for an OpenAI-compatible server),
   press **List models** and tick the models chats should offer. **In this browser**
   needs no key.
2. Close Settings. The open chat, in the project **My project**, picks the first model
   you ticked; the **model** chip in the message box changes it.
3. The **environment** chip beside it says where the tools run. The first project
   starts in Debian 13 RISC-V lite (`debian-13-riscv64-lite`), which boots in the
   background; pick **bash.js** to start at once, or any system TinyEMU-distros
   publishes (see [Machines](#machines)).
4. Ask for something, for example "write a C program in /workspace that prints the
   primes below 100, compile it and run it" (in a VM: bash.js has no compiler).

## Using the page

The page has three columns:
- **The sidebar**, on the left: **+ New chat**, then the **projects**, each with its
  chats, the latest first. Click a project's name to show or hide its chats; **+** on
  its row starts a chat in it, **⋯** (or double-clicking the name) opens its settings
  (see [Projects and environments](#projects-and-environments)). **+** beside
  "Projects" makes a new one. At the bottom, **⚙ Settings** and a badge saying what
  the open chat's environment is doing (a VM's boot stage and seconds, and
  "downloading" while it fetches disk blocks, then **VM ready**). **«** hides the
  sidebar, **☰** shows it again; on a narrow screen it slides in.
- **Resizing:** drag the sidebar's right edge or the panel's left edge (they light up
  under the pointer). The chat always keeps at least 360 px. With a handle focused, ←/→
  move it by 16 px (64 with Shift); double-click it, or press Home, for the default
  width. The widths are kept in this browser; on a narrow screen there are no handles.
- **The chat**, in the middle: the project and the chat's name at the top (double-click
  the name to rename it), the conversation's token use, its context meter and
  **Compact** (see [Context and compaction](#context-and-compaction)), **ⓘ** for the
  chat's figures and **▣ Panel**. At the bottom, the message box, with the chat's
  **environment** and **model** chips and its **thinking** level under it.
- **The panel**, on the right, for the open chat's project and environment (**×** or
  **▣ Panel** hides it), with four tabs:
  - **Files**: the project's `/workspace` (see [Workspace](#workspace));
  - **Console**: the VM's terminal, when the chat works in a VM: a real terminal
    ([xterm.js](https://xtermjs.org/), part of the build, loaded the first time the tab shows),
    with colours, cursor keys and full-screen programs. Click it and type: keys go
    straight to the guest's shell, also while the agent works. It fits the panel as
    you resize it, and the guest's tty gets the same size (`stty size` agrees, a
    second or two later), so `vi`, `less` and `top` lay out right. Switching chats
    shows the other VM's recent output. If xterm.js can't load, it is plain text with
    a line to type in. In bash.js the console is a shell of its own (not a chat's), in
    `/workspace` with the project's variables: type a line and Enter runs it, with ←
    → Home End to edit, ↑ ↓ for earlier lines, Ctrl-C to stop a command, Ctrl-L to
    clear. It has no timeout, and runs only what bash.js has (its utilities and
    `python`), so no full-screen programs. The Files tab refreshes after each command;
  - **Environment**: the chat's environment and the project's others (see
    [Machines](#machines) and [Saved state](#saved-state));
  - **Log**: every exchange of the chat (see [Log](#log)), and its token usage and
    tool calls.

**Replies** show as Markdown ([showdown](https://github.com/showdownjs/showdown), part of
the build): headings, lists, emphasis, code, tables, quotes and links. Links open in a
new tab, and only http(s) and mailto ones are links. Images aren't shown, and any HTML
in a reply shows as the text it is, so a reply can't run script or make the page fetch
anything. A reply over 100,000 characters shows as plain text.

**Chats** are kept in this browser, so a reload brings them back:
- **+ New chat** starts one in the open chat's project, with the project's
  environment and model (or the model the open chat uses). A chat is named after its
  first message; **×** on its row deletes it, after asking (an empty one goes at once),
  with its sub-agents' chats. If no other chat uses its VM, the page asks whether to
  delete that too (see [Projects and environments](#projects-and-environments)).
- **Several chats work at once.** Open another while the agent works: it carries on,
  and its row shows a spinner (and a **?** when it is asking you something). Each
  chat's bash commands run in a shell of its own, so one chat's `cd` doesn't move
  another's; a project's files are shared by its chats.
- **Sub-agents' chats:** each sub-agent (see [Tools](#tools), delegate) gets a chat of
  its own, **↳ its task**, under its main chat's row while that chat (or one of its
  sub-agents') is open; a sub-agent's own sub-agents show there too. It shows the
  sub-agent's conversation as it happens: the task it was given, its replies, thinking
  and tool cards. It is read-only: the message box is off, and **Stop** stops that
  sub-agent alone (the main agent is told). The delegate card's **open ↗** opens it;
  ✓ or ✗ on its row says how it ended. With **Delete a sub-agent's chat once it has
  finished its task** (Settings → Agent, off by default), a sub-agent that finished
  has its chat deleted (its report stays in the delegate card, its figures in the
  main chat; open, the chat that delegated takes its place). Chats of sub-agents that
  failed or were stopped stay, and so does the chat of one whose own sub-agents' chat
  stayed.
- **Debaters' chats:** each agent of a debate (see [Tools](#tools), debate) gets a chat
  like a sub-agent's, **↳ the debate: its name**, which shows every message its turns
  started with (the topic, then what the others said) and its own work. The debate
  card has a button per agent, in speaking order; **Stop** in any of them stops the
  whole debate.
- **ⓘ**, at the top, shows the open chat's usage, then its figures:
  - **Usage:** the tokens and requests so far (sub-agents and compaction summaries
    included), the time spent waiting on the model (API time) and working, the
    cache hit rate (cached input over all input), and the turns;
  - **Breakdown:** input, output, cache reads and writes, and thinking where the
    API counts it apart;
  - **Where the tokens went:** the main agent's, the sub-agents' and the
    compaction summaries' share, as bars;
  - a link to the Context panel;
  - folds, each kept open across refreshes once you open it:
    - **Model:** how replies ended (finished, called tools, hit the output limit,
      came back empty, refused, stopped, failed), the streaming speed in tokens/s,
      the wait for the first token (average and longest), how many requests read
      nothing from the cache, tool calls per step, and a chart of the context size
      at each request, with compactions as dashed lines;
    - **Tools:** for each tool, its calls, failures, median and slowest run time,
      average output size and how many results were cut to the output limit, plus
      calls you stopped and the bash commands run most (`cd /x && make` counts as
      make);
    - **Time:** waiting on the model, tools in the VM, tools the page served (bash.js
      included), tools on MCP servers, and waiting for your answers. Calls that ran side by side each count
      their own time;
    - **Sub-agents:** how many finished, failed, were stopped or were interrupted by a
      reload, and how often one was asked again for its report;
    - **Interruptions:** lost connections and the time spent waiting them out, the
      browser pausing the page, and resumes after a reload;
    - **Rate limits:** how much of each limit is used, as the provider last reported
      it, with what is left and when it resets on hover. A provider sends these
      only if it lets the browser read the headers; until then the fold says so;
  - **Chat:** when it started and was last active, messages and replies, tool calls
    by tool, sub-agents, compactions and log size.

  These figures are running totals kept with the chat, so they cover the whole chat
  even after the Log drops its oldest exchanges.
- **What a chat keeps:** its project, environment and model, its messages, thinking,
  tool cards and compactions as the chat showed them, the model's own conversation,
  so the model carries on where it left off, and its token use, tool-call figures and
  Log exchanges (the latest 2000).
- **Changing the model** of a chat with history gives the new model that
  conversation, if it is written by the same kind of provider (Claude, OpenAI-style,
  or in this browser): each keeps it in its own format. Otherwise the chat says so and
  the model starts without the earlier messages, though they stay on screen.
- A tool call that was running when the page closed shows as **interrupted**.
- **After a reload in the middle of a turn,** the page asks whether to carry on.
  **Resume** carries each chat on with its own model and environment, and each
  interrupted sub-agent from its saved conversation; when it reports, the main agent
  gets the report as its delegate result and goes on. A debate carries on from the
  turn it was in, each agent from its saved conversation (one whose conversation
  wasn't kept starts again from the topic). Commands that were running are
  not run again: the agent is told they were cut off. **Leave it stopped** marks them
  interrupted, and the chat waits for your next message.

In the chat:
- **Enter** sends and **Shift+Enter** starts a new line. While the agent works, the
  send button becomes **■** (Stop), as does **Escape** in the message box.
- **Messages while it works:** type while the agent is busy and the button becomes
  **Append**. The message waits at the bottom of the chat, dashed, until the agent's
  current step or tool calls finish, and then goes to the model, which is told you
  sent it while it worked. If the model had just finished, it starts another round.
  **Cancel** on a waiting message puts it back in the box; after **Stop**, waiting
  messages go back in the box too.
- Each tool call appears as a card with the tool's name and main argument (and the
  shell, for a bash call in another one). It shows a spinner and the seconds so far
  while it runs, then how long it took and the lines and size of its result. Expand
  it to see the input and output; a failed call's name turns red.
- **■ stop** on a running card stops that call alone: the agent gets "stopped by the
  user" as its result and carries on with the rest. (A bash command is killed, with
  everything it started; a sub-agent stops.) Stop under the box still stops the turn.
- **Questions from the agent** (`ask_user`) take the message box's place: each
  question with its suggested answers as buttons (several may be picked when it
  allows), and a field to type your own. **Answer** sends them, **Dismiss** tells the
  agent you'd rather not say, and Stop stops the turn. Your answer stays in the chat as
  your message.
- **An empty response** from the model is asked for again, twice by default, and
  then the chat says so with **Try again** (the same request) and **Send "continue"**.
  A turn stopped by an error or the step limit offers the same (**Keep going** after
  the step limit).
- Cards start collapsed. If you open or close one by hand, new cards start that way,
  and the page remembers your choice.
- **Long chats:** the chat follows new output while you're at its end; scroll up to
  read and it stays where you are until you scroll back down (sending a message goes
  to the end). Only the last 150 entries are drawn: scroll to the top, or press
  **Show earlier**, for 150 more.
- Thinking, from models that share it, appears as a collapsed "Thinking" block.
- **Waiting for the model:** from when a request goes out until the reply starts, a
  line with a spinner says "Waiting for <model>…" and counts the seconds. With
  thinking hidden (Settings), it says the model is thinking until text or a tool call
  comes.
- **Message stats:** under each message you send, the time you sent it. Under each
  reply of the model (or on its Thinking line, if it only thought), the time it
  finished, its output tokens and its speed in tokens per second, counted from its
  first streamed token. Hover for the details: the wait for that first token, the
  thinking tokens where the API counts them apart, and the input and cache tokens.
  A reply that was only tool calls has the same on its first card's tooltip. Dates
  are shown for messages from another day; output tokens include thinking.
- **A message's own buttons** show under it when you point at it (always, on a touch
  screen):
  - **Copy** (any message or reply): its text; a reply as the Markdown it was written in.
  - **Roll back** (a message you sent that started a turn): asks first, then deletes the
    message and everything after it, from the chat and from the model's own history,
    and puts the message (with its attachments) back in the box to change and send
    again. Sub-agents' and debaters' chats from the part that goes are deleted too.
  - **Retry** (the last reply): its turn goes, and the message that started it is sent
    again for a new reply.
  - **Fork** (a message you sent, or a reply): a new chat in the same project, named
    "… (fork)", with the conversation up to the end of that reply's turn, or up to
    just before your message, which waits in the new chat's box. It gets a copy of the
    chat's scratchpad folder (notes, attachments) and to-do list; both chats share the
    workspace.

  These go back in the conversation only: files the agent changed stay as they are.
  Messages you sent while the agent worked and answers to its questions went in
  among a turn's tool results, so they have only Copy. The model's history is cut
  where the message went in; if the conversation was compacted or trimmed since, the
  model is told the conversation up to there again instead, as one message. The
  buttons wait while the agent works.
- **Attachments:** the paperclip beside the send button (or dropping or pasting files
  on the message box) attaches files to your next message, up to 64 MB each. Each is
  saved at once in the chat's scratchpad folder, under `attachments/` (a name already
  there gets " (2)"), and listed above the box, where × removes it (and its file).
  The message tells the model the files' names, sizes and types, and the
  **attachments** tool lists them with their full paths for it (and for its
  sub-agents); it reads them with its other tools and skills (the PDF, Word, Excel and
  PowerPoint skills for those). A message with only attachments is sent as
  "(attached …)". The files go with the chat when it is deleted: the agent copies one
  to `/workspace` to keep it.
- **Images the model sees:** an attached image (PNG, JPEG, GIF or WebP) also goes to
  the model as an image, when its model takes images (Settings → Models, the model's
  ⚙) and Settings → Agent → Images allows it. It is shrunk to 1568 pixels on its
  longer side by default (and under the APIs' 5 MB), a GIF as a PNG of its first
  frame, at most 8 per message; the message tells the model which images it has.
  Other models get the names and paths only, as for other files. An attached image
  shows as a thumbnail, marked **sees it** when the model gets it, or **name only**
  (hover for why: the model set as text only, or sending turned off); a note in the
  chat says so too when an image isn't sent. Images are kept in
  the model's conversation, so the chat's saved history grows by each one.
- **Notifications** (Settings → Agent, off by default): when a chat finishes a turn or
  asks you something while the page isn't in view, the browser shows a notification;
  clicking it opens that chat. Turning it on asks the browser for permission.
- **`@` picks a skill:** typing `@` at the start of a word lists the skills that are on,
  narrowed as you type (by id first, then by name). **↑**/**↓** choose, **Enter** or
  **Tab** writes `@id`, **Escape** closes the list; a click works too. `@id` includes the
  skill's instructions in the message (see [Skills](#skills)). An `@` inside a word, as
  in an email address, opens nothing.

You can send a message before a chat's VM has finished booting: its first tool call
waits for it (and shows "[starting …]" in its card).

## Projects and environments

A **project** is a workspace, the files of its chats, and what its new chats start
with. **⋯** on a project's row (or **+** beside "Projects", for a new one) opens its
settings:
- **Name.**
- **New chats start with** an **environment** (bash.js, or a system, with its memory
  and, for x86, the JIT) and a **model** ("the last one picked" uses the open chat's).
  A chat changes either for itself with the chips in its message box.
- **Files and folders:** the project's linked folders, and buttons to link a folder,
  upload files, or open the Files panel on its workspace. The workspace is the
  project's own: each project has its own `/workspace`, in every environment its
  chats use.
- **Environment variables**, set in every shell of the project's chats (see
  [Environment variables](#environment-variables)).
- **Delete project** asks first, listing what goes: its chats, its workspace (how
  many files, how much), its machines' saved states and running VMs. Then it deletes
  all of it from this browser, the databases its volumes were kept in included.
  Linked folders are only unlinked. Download any files you want to keep first. The
  last project can't be deleted.

The first project, **My project**, is what the page had before projects: its
workspace, linked folders, chats, saved VM states and environment variables carry on
in it.

**Environments.** A chat's tools run in one of its project's environments:
- **bash.js**, in the page: bash and its own utilities (cat, ls, grep, rg, find, sed,
  awk, sort, diff, patch and a few more) on `/workspace`, `/scratchpads`, `/agent/skills` and an
  in-memory `/tmp`, and **Python** (below); nothing else, so no make, pip or compiler. It starts at once,
  works while a VM is busy, and costs nothing idle. Files are treated as UTF-8 text,
  and `run_in_background` isn't offered. The bash tool's description says all this,
  so the model knows. Stop and the timeout answer at once, and the command ends at
  its next command or loop iteration (a utility already running, such as a long
  `sort`, finishes first).

  **Python in bash.js:** `python`, `python3` and `python3.N` (any N, all the same
  Python) run CPython 3.14 compiled to WebAssembly ([Pyodide](https://pyodide.org)
  314.0.8), with its standard library (`shutil`, `zipfile`, `tarfile` with xz, ...)
  and pandas, numpy, openpyxl, python-docx, python-pptx, pypdf, pyyaml and pillow.
  A script, `-c`, `-m` or code on stdin (`python3 - <<'EOF'`) works, in pipelines too;
  there is no interactive mode, subprocess or pip. An import of another of
  [Pyodide's packages](https://pyodide.org/en/stable/usage/packages-in-pyodide.html)
  in the script loads it. The first `python` command after the page loads starts
  Python in a worker of its own and loads the packages (about 25 MB from jsDelivr
  and PyPI the first time, then from the browser's cache: a few seconds).
  Python sees the same files as bash.js and reads and writes them byte for byte:
  Pyodide's files are a copy in memory, brought up to date before each command
  and copied back after it, so only what changed travels. A stop or a timeout while
  Python runs ends its worker, and what that command changed isn't kept. Python can
  reach the network (`pyodide.http`), but not the page: its worker has no origin of
  its own, so it can't open this site's storage.
- **A TinyEMU machine** (see [Machines](#machines)): a real Linux, root, with its own
  programs.

Chats of a project that pick the same environment **share** it, each in its own
shell: a first chat on bash.js, a second one joins it; the second switches to a RISC-V
machine, which starts; a third picks the same machine and shares that VM; switching it
back to bash.js joins the project's bash.js again. Switching starts the new
environment at once, in the background, and the chat says so; its shells start again
in `/workspace`.

**One VM per project at a time.** A project's VMs all work on its workspace, which
only one of them can hold. So starting another machine in the project first pauses
the one running, once no chat is working in it (its chats wait until then), and a
chat that uses the paused one later gets it back the same way, resumed in seconds.
VMs of different projects run side by side; each takes its memory (128 to 512 MB).

**Pausing.** A paused VM's state is saved and the VM stops, freeing its memory; the
next tool call that needs it resumes it. A VM nobody works in, none of whose chats is
open, is paused by itself after 10 minutes (Settings → Agent; 0 turns it off). The
**Environment** tab's **Pause** does it at once.

**Several tabs.** The page can be open in several tabs, and each project is worked on
by one of them at a time: the first tab to open it **owns** it, runs its agents and
machines, and writes its files and chats. Another tab that opens the project shows a
bar above the message box, and its chats read-only, updated each time the owning tab
saves them; it can't send, start the project's machines, change its files or chats,
or sync its linked folders. (A project's workspace and chats are kept whole in each
tab and saved back whole, so two tabs writing them would undo each other's work;
and a tab that opened during another's turn would take that turn for one a reload
cut off.)
- **Use it here** asks the owning tab for the project. It lets go once nothing works
  in it there: its chats are saved, its VMs paused (their state saved), its files
  saved, and this tab reads them all again and carries on, resuming the VM where the
  other one paused. While the other tab works, the bar says so, and the project moves
  over when its turn ends.
- **Take it now** (only while the other tab works) takes it at once, after asking:
  that tab's turn is cut off and its VM stops without saving.
- **Closing the owning tab** (or a crash) hands the project to a tab that has it
  open, which offers to resume a turn that tab was running.

Each tab owns the projects it opened first; different projects work in different
tabs side by side. Browsers without Web Locks (all current ones have them) work as
before, every tab on everything. The skills library and the settings are shared by
every tab, with the last one written winning.

**Deleting a chat** whose VM no other chat of the project uses asks whether to delete
the VM too: **Delete the environment** stops it and deletes its saved state (the next
chat that picks that machine boots it afresh); **Keep it** leaves it, to be paused
when idle. The workspace stays either way. The **Environment** tab lists the project's
environments, who uses each, and **Pause** and **Delete** buttons.

## Models

Models come from **providers** you set up in **Settings → Models**:

| Provider | Needs | How it is called |
|----------|-------|------------------|
| Claude (Anthropic) | An Anthropic API key | Anthropic SDK, native tool use, streamed |
| OpenAI | An OpenAI API key | OpenAI-compatible API (`api.openai.com/v1`) |
| Gemini (Google AI Studio) | A key from [Google AI Studio](https://aistudio.google.com/apikey); there's a free tier | Gemini's OpenAI-compatible endpoint (`generativelanguage.googleapis.com/v1beta/openai`) |
| OpenRouter | An OpenRouter key | OpenAI-compatible API; the page names itself to it (`X-Title`, `HTTP-Referer`) |
| Mistral, Groq, DeepSeek, xAI (Grok), Moonshot (Kimi), Together AI, Fireworks, Cerebras, DeepInfra, Hugging Face (Inference Providers) | That provider's API key | Each one's OpenAI-compatible API |
| On this computer: Ollama, LM Studio, Open WebUI, llama.cpp server, vLLM, LocalAI, Jan, KoboldCpp, text-generation-webui, GPT4All | The server running, and allowing this page (see below); a key only if it asks for one (Open WebUI does) | Its OpenAI-compatible API, at its usual address, which you can change |
| OpenAI-compatible API | Its base URL (such as `http://localhost:8080/v1`), and a key if it needs one | OpenAI-compatible API |
| In this browser (WebLLM) | WebGPU, and 2-5 GB of VRAM depending on the model | Runs on your GPU; tools are described in the prompt and calls parsed from the text |

- **Add provider** adds one of a kind; you can add several of a kind (two
  OpenAI-compatible servers, say) and name each.
- **List models** lists the models its key can use, from the provider's own API.
  Models that can't chat, such as embedding, speech and image models, are left out.
  Tick the ones the chats should offer; a long list has a filter. In-browser models
  are all offered when you add that provider.
- **Add model** takes a model id the list doesn't have (a new, preview or fine-tuned
  model, or a server that lists none) and offers it. Listing again keeps it, marked
  *added by you*, until the provider lists it itself; its **✕** removes it. It isn't
  offered for in-browser models, which need a build of their own.
- **A model's own settings:** the **⚙** after a model opens its settings, over what the
  provider says. Each one empty leaves it to the provider:
  - **Name**, shown in the model menu and the chip;
  - **Context window**, in tokens, which the context meter and compaction count
    against (more specific than the one in Settings → Context). For an in-browser
    model it is the window the model is loaded with, so it applies when it next loads;
  - **Max response**, the tokens a reply may take, thinking included: Claude's
    `max_tokens` (64,000 when empty), OpenAI's `max_completion_tokens`, other APIs'
    `max_tokens` (nothing sent when empty: the server decides), 2048 for in-browser
    models. A smaller one leaves more of the window for the conversation;
  - **Temperature**, 0 to 2, sent only when set (not for Claude, which refuses it with
    thinking on; some reasoning models refuse it too, and the API says so);
  - **Images**: whether the model takes images, so attached ones are sent to it to
    see. Left as it is, it follows the provider's list where the list says (Claude's,
    OpenRouter's); otherwise Claude, OpenAI and Gemini models count as taking images
    and other servers' (Ollama, LM Studio, Groq, …) as text only, until you pick
    **Takes images** or **Text only**. A model that refuses images (an older or
    text-only one) answers with an error: set it to **Text only**. Not for
    in-browser models. A model that takes images shows "images" in its row;
  - **Extra request fields**, below.
- **Extra request fields:** a JSON object added to every request, for what a server
  takes beyond the usual fields. A provider has one (under its key), and a model's ⚙
  can add its own, merged over it. Strings may hold variables, filled at each request:
  `{{VAR_CONTEXT_WINDOW}}`, `{{VAR_MAX_OUTPUT}}`, `{{VAR_TEMPERATURE}}`, `{{VAR_EFFORT}}`
  and `{{VAR_MODEL_ID}}`. A string that is only a variable takes its value as it is (a
  number stays a number); a field whose variable isn't set isn't sent. For Open WebUI
  in front of Ollama, say, `{ "params": { "num_ctx": "{{VAR_CONTEXT_WINDOW}}",
  "num_predict": "{{VAR_MAX_OUTPUT}}" } }` has Ollama load the model with the window set
  here. Fields of yours win over the page's (such as `max_tokens`), except `model`,
  `messages`, `system`, `tools`, `stream` and `stream_options`, which it keeps. Not for
  in-browser models, which send no request.

  **Save** applies them from the next message of every chat on that model, and new
  chats start with them; **Reset** goes back to the provider's. The model's row lists
  what you set. They are kept with the provider, also when you list its models again.
- **The model chip** in a chat's message box lists the ticked models, by provider, and
  picks one for that chat. It is locked while the agent works. **Set up providers and
  models…** opens Settings.
- **Changing a key or URL** loads that provider afresh for the next message. Keys are
  saved with the provider in this browser until you **Remove** it, and each only ever
  goes to its own provider.
- **The connection saved before providers** (provider, URL, key and model) becomes a
  provider on the first load, with its model ticked.
- **Rate limits:** OpenAI-compatible providers answering 429 or 502-504 are retried
  four times, after the delay they ask for or a growing one. Free tiers are easy to
  hit with an agent loop.
- **A server on this computer** (or a custom one) must allow requests from this
  page's address (CORS), or its listing fails with "Failed to fetch" and a hint for
  that server:
  - Ollama: start it with `OLLAMA_ORIGINS` set to the page's address, or `*`;
  - LM Studio, Jan: turn on CORS in the local server's settings;
  - Open WebUI: set `CORS_ALLOW_ORIGIN`, and paste an API key from Settings → Account;
    its API is at `http://localhost:3000/api`;
  - vLLM: `--allowed-origins '["*"]'`, on a port other than the page's (both default to 8000);
  - LocalAI: `CORS=true`; text-generation-webui: `--api`; GPT4All: its "Enable Local
    API Server" setting; llama.cpp's server and KoboldCpp allow it by default.
- **Every cloud preset allows this page** (checked November 2026); a provider not in
  the list works as an OpenAI-compatible API if it allows browser requests.
- **How the providers differ**, which the page copes with: reasoning comes back as
  `reasoning_content` (DeepSeek, Moonshot, vLLM, llama.cpp), `reasoning` (Groq,
  OpenRouter, Together, Ollama) or as thinking parts of the reply (Mistral), and it
  goes back with the message under the same name, which Moonshot's and DeepSeek's
  thinking models need during tool calls; Gemini's thought signatures on tool calls
  go back on their call, which Gemini 3 and later require; OpenRouter's
  `reasoning_details` go back too.
- **Local models** (WebLLM) are far weaker at multi-step tool use than the API
  models, and their 8192-token context fills up quickly. Expect short tasks to work.
  The model downloads once and is then cached by the browser.

**Thinking**, in the message box, sets how much the model thinks:
- Claude: low, medium, high, xhigh or max (its `effort`), or the model's default.
  It starts at high. Not every model takes every level; the API says so if not.
- OpenAI-compatible APIs: none, minimal, low, medium, high or xhigh
  (`reasoning_effort`), or the model's default, which sends nothing, for servers
  that don't know the field. Which levels a model takes is its own (Gemini 2.5 Pro
  and later can't think "none", OpenAI's newer models refuse it, few have xhigh);
  the API says so if not.
- In-browser models have no such setting, so the menu is hidden for them.

A change applies from the next request of every chat on that kind of provider, in the
same conversation, and sub-agents started after it use it too. With Claude, changing
it mid-conversation re-reads the history once without the cache. The choice is
remembered per kind of provider in this browser.

Claude is called with adaptive thinking and with server-side refusal fallbacks for
Opus and Sonnet.

## Integrations (MCP servers)

**Settings → Integrations** adds [MCP](https://modelcontextprotocol.io/) servers, whose
tools every chat's agent then gets next to the built-in ones (sub-agents too), in any
environment. A server's tools are named `mcp__<server>__<tool>`; their cards show the
call's arguments in short. If two servers' tools would get the same name (two servers
of one name, say), the later one's gets `_2` added.

- **Add server**, then its **Name** (part of its tools' names), its **URL** (its MCP
  endpoint, often ending in `/mcp`) and any **Headers** it needs, such as
  `Authorization` with `Bearer <token>`; header values are hidden as you type them.
  **Connect** turns it on, connects and lists its tools.
- The card shows whether it is connected and how many tools it has, or why it
  failed. Untick a tool to keep it from the agent; untick the box before the name to
  turn the whole server off. **Reconnect** lists its tools again; the server's own
  instructions, if it sends any, are under the list. **Remove** deletes it from this
  browser.
- Servers that are on connect when the page loads, in the background. A change of URL
  or headers reconnects. A call to a server that dropped the connection connects
  again first; calls made while it connects wait for that one connection. A server
  that doesn't answer within 30 s of connecting counts as failed. A session the server
  forgot is set up again.
- **Stop** on a call's card stops it and tells the server (`notifications/cancelled`).
- Results: text as it is; resources as their text, or their URI; images and audio
  are described, not shown to the model.

**What works:** MCP's Streamable HTTP transport, from the browser. So:
- the server must allow this page's origin (CORS: `Access-Control-Allow-Origin`, the
  headers the page sends, and `Access-Control-Expose-Headers: Mcp-Session-Id` if it
  keeps sessions). A server that doesn't shows "isn't reachable, or doesn't allow
  this page (CORS)";
- a server that runs over stdio (most local ones) needs an HTTP bridge in front of
  it, one that also sends those headers;
- OAuth sign-in isn't done: give a token as a header instead;
- tools only: no resources, prompts, sampling or elicitation (a server asking for
  those is told they aren't supported).

## The VM

The guest is a Linux from TinyEMU-distros, 32-bit x86 or 64-bit RISC-V, with no
network device. You are root. Booting the Alpine 3.20 x86 image takes about a
minute, or 2-3 s from saved state; the RISC-V images are much quicker, about 5 s
(Alpine) and 15 s (Debian) from cold. For x86, the engine unpacks a gzip kernel
itself instead of running the kernel's decompressor on the emulated CPU, which
saves about 30 s of the boot. The RISC-V machine has no clock chip, so the page
sets the guest's date once it is up.

### Workspace

The agent works in `/workspace`, its project's own. Its tools start there, and its
instructions ask it to keep anything worth keeping there. The folder is stored in this
browser (IndexedDB), so its files survive reloads, saved states and fresh boots, and
every environment of the project sees the same files. It is saved every 3 s and when
the page closes; a save writes only the files changed since the last one. While a VM
of the project runs, the VM holds the folder and the page reads and writes it through
the VM; otherwise the page holds it itself.

### Scratchpad folders

Each chat's agent also has a folder of its own, `/scratchpads/<chat id>`, for
temporary files only it uses (drafts, logs, intermediate results). Its instructions
say where it is (`{{VAR_SCRATCHPAD_DIR}}`) and ask it to keep anything worth keeping
in `/workspace` instead and to leave other chats' folders alone; nothing enforces
that, as every chat's tools can reach every folder. Sub-agents and debaters have
folders of their own too. A chat's folder is made when the chat starts (and again
before each message, if it went), and deleted with the chat: deleting it, a finished
sub-agent's chat going (Settings → Agent), deleting every chat, or deleting the
project. The scratchpad tool (Settings → Context Engineering) keeps its notes in the
folder, as `SCRATCHPAD.md`.

The folders are kept in the project's workspace storage, as `/workspace/.scratchpads`,
which a VM mounts at `/scratchpads` too (bash.js maps it the same way); the Files
tab's workspace view hides `.scratchpads`, and **Empty workspace** leaves it.

The panel's **Files** tab shows the open chat's project's folder, so it works even
while a VM boots, or with none; its **Workspace** list switches to **Scratchpad**,
the open chat's scratchpad folder (folders can't be linked there). In it you can:
- open folders, and go back with the path at the top or the `..` row (greyed out at
  the top, `/workspace`); the `.` row lists the folder again, as the refresh button
  does;
- click a file to preview it, if it is text and under 2 MB, or an image or a document
  (PDF, Word, Excel or PowerPoint) under 48 MB, which opens rendered;
- for an HTML, Markdown or SVG file, **Rendered** shows it rendered in the panel, and
  **Open preview** (an image or a document too) in a tab of its own (see [Previews](#previews));
- download or delete the previewed file;
- **rename** a file or folder (**F2** on its row, or its menu), and **move** files and
  folders: drag rows onto a folder's row (or the `..` row), use **Move to…** in a
  row's menu, or tick rows and press **Move (n)**. Move asks for a folder, under the
  root shown or relative to the open one (`..` is the one above), and makes it if it
  isn't there. Nothing is replaced: a name already there is reported in the chat. A
  linked folder can't be renamed or moved (unlink it first);
- **right-click a row** (or the menu key, or Shift+F10) for its menu: open or preview,
  open the preview in a tab, rename, move, download, copy its path, delete (unlink, for
  a linked folder). With several rows ticked and one of them right-clicked, the menu
  moves, downloads or deletes all of them;
- download any row with its download button: a file as itself, a folder as
  `<name>.zip` with everything in it;
- tick the box at the start of rows (or the one in the bar, for everything in the
  folder), then press **Download (n)** for one .zip of them all (or the one file),
  or **Delete (n)** to delete them. A folder goes with everything in it; the page
  asks first, listing what it will delete. A linked folder is only unlinked (see
  below);
- upload with **Upload** (files) or **Upload folder** (a whole folder), or drag
  files or whole folders onto the list, into the open folder, or onto a folder's
  row, into that folder. Dragging over the Files tab opens it.

While something runs (uploading, zipping, deleting, linking, unlinking, copying a
folder in) the bar shows what, with a spinner, and the rows it affects show a
spinner too.

The list refreshes after every tool call of a chat in that project. **Refresh** picks
up changes made from the console.

#### Previews

A page, report or document the agent wrote can be seen as it renders, without letting
it near the rest of the page:
- **HTML** runs as a page of its own, scripts included. The files it uses from the
  workspace (images, stylesheets, scripts, fonts, with paths relative to it) are put
  into it; what it loads from the web loads as usual. Links to other workspace files
  open their previews. A module script's own `import`s and `fetch()` of workspace
  files don't work: the page is sealed off from the workspace except for what was put
  in it.
- **Markdown** is rendered to a page (tables, task lists, code, images from the
  workspace), with no script at all: HTML written in the file shows but can't run.
- **SVG** is shown as it is.
- **Images** (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.avif`, `.ico`, `.bmp`) are
  fitted to the view on a checkerboard, so transparency shows; click one for its actual
  size.
- **Documents** are drawn by a viewer inside the preview, which loads nothing from the
  web: a document can't call out either.
  - **PDF** (`.pdf`) with Mozilla's [PDF.js](https://mozilla.github.io/pdf.js/): pages
    drawn as they scroll into view, zoom and fit to width, and text you can select and
    find with the browser's Find. Fonts a PDF doesn't embed use the system's; JPEG 2000
    and JBIG2 images may not show.
  - **Word** (`.docx`, `.docm`) with [docx-preview](https://github.com/VolodymyrBaydalka/docxjs):
    pages with their text, tables, images, headers, footers and notes. Layout is close,
    not exact.
  - **Spreadsheets** (`.xlsx`, `.xlsm`, `.xls`, `.ods`) with [SheetJS](https://sheetjs.com/):
    a tab per sheet, each a table of its cells' formatted values (a formula shows on
    hover), up to 5000 rows and 200 columns. No charts, colours or merged cells.
  - **PowerPoint** (`.pptx`, `.pptm`) with the page's own renderer: each slide with its
    text (sizes, colours, bullets from its layout and theme), pictures, filled shapes,
    lines, groups, tables and background. Charts and SmartArt show as labelled boxes,
    and other shapes as rectangles; animations and notes aren't shown.

  The old binary formats (`.doc`, `.ppt`) aren't previewed: download them.

Every preview is served by the page's service worker
([public/sw.js](public/sw.js), see [Service worker](#service-worker)) with a
`Content-Security-Policy: sandbox`, so its origin is opaque: it can't read this site's
storage (the projects, chats and API keys), call this page, or reach another
project's files. It is built from the workspace as it is when opened (**Text** then
**Rendered** again shows changes; a document, clicking it again), and works while the tab that opened it is open.

### Linked folders

**Link folder**, in the Files tab (or in a project's settings), links a folder on your
computer into the project's workspace, in the open folder, as `<open folder>/<its name>` (with `-2` and so on if that name is taken). The
page first asks how to link it:
- **Read-only:** changes on your computer come into the workspace, and nothing is
  ever written back. The browser asks only to view the folder.
- **Read-write:** changes go both ways, as below. The browser asks to edit it.

Then you pick the folder. It shows in the list at once, with a spinner, while its
files are copied in; the list marks it `linked` or `linked read-only`.

Linking needs the File System Access API, which Chrome and Edge have. In Firefox and
Safari the button is **Copy folder in** instead: a page there can read a folder you
pick but can't write to it or see it change, so the folder is copied into the
workspace once (its files; empty folders inside it don't come along) and not kept
in sync. Download files from the Files tab to take them back.

The VM can't use the folder in place: its filesystem has to answer the guest at once,
and the browser only reads and writes your files asynchronously. So the folder is
copied into the workspace and kept in sync:
- **When:** before and after every tool call, before each message you send, on every
  Files tab refresh, upload and delete, and when the page regains focus. Nothing runs
  on a timer, so an edit typed in the VM console reaches your computer at the next
  of these.
- **Both ways** (read-write): new and changed files go across, in either direction.
  A file deleted in the workspace (by the agent or by you) is deleted on your
  computer too, and the chat says which. One deleted on your computer is deleted in
  the workspace. A file you changed on your computer while a sync ran isn't deleted,
  nor a folder you saved something into: the next sync brings them back into the
  workspace.
- **One way** (read-only): changes on your computer come in. Changes in the
  workspace, the agent's included, stay there: an edited, new or deleted file there
  leaves your computer's folder as it is. A file deleted on your computer goes from
  the workspace too, unless the workspace changed it.
- **Conflicts:** a file changed on both sides since the last sync keeps your
  computer's version, and the workspace's is saved beside it, on both sides (only
  in the workspace for a read-only link), as `<name>.workspace-conflict`. The chat says so. A change made against a deletion on
  the other side wins over the deletion.
- **Size:** a linked folder can hold up to 200 MB, since the workspace keeps it in
  browser memory. Nothing in it is skipped. A folder that grows past that stops
  syncing, with a message.
- **Unlinking:** delete the linked folder (🔗 in the list) in the Files tab. That only
  unlinks it: its files stay in the workspace as a plain folder, no longer synced,
  and nothing changes on your computer. Delete it again to remove that copy. The
  agent removing the folder, or replacing it with a new one of the same name, also
  unlinks it, and deletes nothing on your computer, even if a sync was running.
- **After a reload** the browser forgets the permission. The page says so, and
  **Reconnect** in the Files tab asks for it again. Until then the folder isn't synced,
  and the workspace keeps the copy it had.

### Skills

A skill is a folder of instructions for a kind of task: a `SKILL.md`, with the
skill's `name` and `description` in its frontmatter, and any scripts or reference
files it uses.

```markdown
---
name: git-release
description: Prepare release notes, version bumps, and GitHub releases.
---

# Steps
...
```

Skills are managed in **Settings → Skills**: **Import folder** (or dropping folders onto
that section, or onto its name in the list of sections) imports one skill's folder, or
a folder of them: every folder with a `SKILL.md` becomes a
skill, and the folder's name is its id. Importing a skill with an id you already
have replaces it. **Delete** removes one. **Open** shows the skill: its files on the
left, `SKILL.md` first, and the chosen file's text on the right (binary files and
files over 2 MB are not shown). **← Skills** goes back to the list.

The checkbox before each skill turns it on or off for the agent. An off skill is
dimmed and marked "(off)": the `skill` tool doesn't offer it and won't load it, and
its `@id` is left as you typed it. Its files stay in `/agent/skills`, where the
agent's other tools can still see them. The choice is kept in this browser with the
settings; a deleted skill's is forgotten, so importing it again turns it on.

#### Built-in skills

The page comes with four skills for office files. They use the Python of the bash.js
environment (Pyodide, with python-docx, openpyxl, XlsxWriter, python-pptx, pypdf,
pandas, lxml and Pillow), and their scripts are in each skill's `scripts/` folder:

| Skill | For | Its scripts |
|---|---|---|
| `@docx` | Word documents: creating, reading, editing, find and replace that keeps formatting, tracked changes, comments, fields (page numbers, table of contents), templates | `docx_read.py` (a document as Markdown), `docx_tools.py`, `ooxml.py` |
| `@xlsx` | Excel workbooks: formulas, formatting, charts, pandas, financial-model conventions | `xlsx_read.py` (cells by coordinate), `xlsx_check.py` (computes the formulas in Python, reports errors, and can store the results in the file), `ooxml.py` |
| `@pptx` | PowerPoint decks: 16:9 decks, layouts, native charts, notes, templates, slide design | `pptx_read.py`, `pptx_tools.py` (duplicate, delete, move slides; replace text), `pptx_check.py` (off-slide shapes, likely overflow, overlaps, empty placeholders), `ooxml.py` |
| `@pdf` | PDFs: reading text with positions, merging, splitting, stamping, encrypting, filling forms with or without fields, and creating PDFs | `pdf_read.py`, `pdf_forms.py`, `pdfgen.py` (a pure-Python PDF writer with the standard fonts; also Markdown to PDF), `pdf_aes.py` |

bash.js has no LibreOffice, Office, pandoc or poppler, so the skills tell the agent to
check its work with these scripts (it can't render a page) and to say what it couldn't
check. In a VM they work only if the system has the same Python packages; the skills
say how to check, and suggest bash.js otherwise. They were written with Anthropic's
[docx, xlsx, pptx and pdf skills](https://github.com/anthropics/skills) (Apache-2.0) as
a guide, for this page's environment.

Built-in skills are written into the library when the page loads, and are marked
*built-in* in Settings → Skills. A new release updates a built-in skill only if you
haven't changed its files. **Reset** puts the page's copy back, over your changes.
**Delete** removes one until you press **Restore built-in skills**, which appears
above the list while any is deleted. Importing a skill with a built-in skill's id
replaces it, and the page then leaves it as you imported it.

Skills are one library for every project, kept in this browser (IndexedDB), and are
at `/agent/skills/<id>` in every environment, so the agent's tools can read and run a
skill's files. bash.js and the page work on the library itself. A VM gets a copy,
brought up to date when it starts and before a call whenever the library changed:
a change the agent makes to `/agent/skills` from a VM's bash isn't kept in the library
(use write, which the page serves, or import the skill).

There are two ways to use one:
- **`@id` in your message.** Before the message is sent, each `@id` of a skill you
  have on is replaced by that skill's `SKILL.md`, without its frontmatter and on lines
  of its own. A note in the chat says which skills were included. The chat shows
  your message as you typed it.
- **The `skill` tool.** While you have skills on, the model gets a `skill` tool whose
  description lists each one's id and description. When a task matches one, the
  model calls it and gets back:

  ```
  [Loaded skill: <id>]
  Base directory: /agent/skills/<id>

  ---

  <the SKILL.md, without its frontmatter>
  ```

A change to the skills applies from your next message, in the same conversation.

### Machines

The **environment** chip in a chat's message box lists the systems
[TinyEMU-distros](https://gramthanos.github.io/TinyEMU-distros/) publishes (its
`manifest.json`, read at each load; when it can't be read, only the default is
offered), with their processor and, for the project, whether each is running, paused
or shared. Systems for a processor this page's engine can't run (it runs x86, riscv32
and riscv64) aren't offered. A project's settings pick its default system, its
**Memory**, 128, 256 (the default) or 512 MB, and **x86 JIT** (on by default; x86
systems only), which compiles hot guest code to WebAssembly; turning it off runs the
interpreter alone, a way to rule the JIT out of a problem.

The panel's **Environment** tab shows the open chat's environment: the system, the
engine release, its processor and memory, its state and how it started, its saved
state, and, while the tab is open (sampled every 2 s):
- **Speed:** instructions per second the emulated CPU runs now;
- **Instructions:** run since the machine booted. Like the disk figures, this
  counter lives in the machine's memory, so a resumed VM carries it on from the
  session that was saved;
- **Disk:** disk chunks downloaded, and their size as fetched;
- **Volume** `agent`, `workspace`, `skills`: the guest's reads and writes on each
  shared folder, and their bytes (`agent` carries the tool calls themselves);
- **Guest:** free memory, load averages and process count, as they were after the
  agent's latest bash command;
- **Starts:** the average cold boot and resume time of that system over the last 20
  starts in this browser.

Under it, the project's environments, with the chats using each, and **Pause** and
**Delete** (see [Projects and environments](#projects-and-environments)).

#### Imported machines

Some systems are too big for TinyEMU-distros' site and are only on its
[releases](https://github.com/GramThanos/TinyEMU-distros/releases/latest): the
**agentic** images (Debian 13 for x86 and riscv64, with Python and Node and their
libraries for spreadsheets, documents, slides and PDFs, pandoc, ImageMagick, git and
more), about 400 MB each. A page can't download a release's files itself (GitHub
doesn't allow another site to read them), so:
1. download the system's `<name>.tar` from the release (not its `-rootfs.img.gz`);
2. **Settings → Machines → Import a machine…** (also at the bottom of the environment
   chip's menu), and pick the file. A few seconds per 100 MB;
3. pick it like any other system: it comes first in the list, marked *imported*.

The file's contents are kept in this browser (its origin private file system, so
about the file's size) and served to the VM by the page's service worker
([public/sw.js](public/sw.js)), so it boots, reads its disk as it needs it and saves
its state like a system from the site, and works offline. The downloaded file can be
deleted. A system imported under a name the site also has is the one used.
Importing a system again replaces it; that, and **Delete**, stop its VMs in every
project and delete their saved states (the workspaces stay). Pick enough **Memory**
in the project's settings: the agentic images are made for 512 MB.

#### Service worker

The page's service worker ([public/sw.js](public/sw.js)) serves two things, from this
page and its storage only: the imported machines' files, to the emulator, and the
[previews](#previews) of workspace files. It caches nothing, and every other request
goes to the network as it would without it. It starts when a machine is imported or a
preview opened, and at each load while there are imported machines.
**Settings → Service worker** shows its state, **Start**s, **Stop**s or **Restart**s
it, and turns it off (**Use the service worker**; off, imported machines and previews
don't work). It also shows how much this site keeps of what the browser allows it,
**Keep this site's data** (asks the browser not to delete this site's data when space
runs low: imported machines are big), and **Delete imported machines**.

### Environment variables

A project's settings hold variables to set in its shells: **Add variable**, a name
(letters, digits and `_`, not starting with a digit) and a value, then **Save**. They
are kept in this browser and apply:
- to every command the project's agents run with bash, in every shell (sub-agents'
  included) and environment, bash.js too, from the next command. They are set at the
  start of each command, after what the shell exported before: a command can change
  one for itself, and the next starts from the list again. A variable removed from
  the list goes from the shells too;
- to new login shells in the project's VMs, through `/etc/profile.d/tinyemu-agent.sh`,
  which the page writes when a VM is ready and at each Save (the console's shell,
  already running, doesn't see them until `sh -l` or similar).

Values are stored as they are, like the API keys: don't put secrets there on a shared
computer.

### Saved state

Using a VM again, after a pause or a reload, resumes it from a saved snapshot instead
of booting it again. Each project keeps one saved state per system. The buttons are
in the panel's **Environment** tab.
- **After a cold boot,** the page saves the VM as soon as it is ready. The snapshot is
  about 32 MB, and the VM pauses for about 0.1 s while it is taken.
- **Pausing** (by hand, when idle, or to start another system in the project) saves it
  first.
- **Save state** saves the VM as it is now, including changes to its disk.
- **Fresh boot** stops the VM and forgets its saved state, after asking; it boots from
  scratch at once, in place, and the chats on it get new shells. For bash.js, the
  same button is **Reset shells**.
- **On resume,** the page reconnects to the guest and sets the guest's date, which
  stood still while the state was saved.
- **Automatic reboot:** the page boots from scratch, and saves a new state, if the
  saved one no longer matches the engine build, the VM config or the kernel and disk
  image, or if it fails to resume.

Changes outside `/workspace` made after the last save are lost on reload. Snapshots
only exist in the browser; the native `temu` can't save state.

### Data

**Settings → Data** lists what the page keeps in this browser: the projects, the open
chat's project's workspace (files, size and linked folders), the chats, the skills,
the saved states (of every project and system), the in-browser (WebGPU) models
downloaded, the providers, and the site's total
browser storage. Its buttons each ask first, and are refused while an agent works:
- **Empty <project>'s workspace** deletes everything in the open chat's project's
  `/workspace` but the chats' scratchpad folders. Linked folders are only unlinked: the folders on your computer stay
  as they are.
- **Delete skills** deletes every skill, the built-in ones included (**Restore built-in
  skills** in Settings → Skills brings those back).
- **Delete saved states** deletes the saved state of every system of every project.
  Running VMs carry on; a paused one boots from scratch when used again.
- **Delete in-browser models** deletes the WebGPU models' downloaded weights (WebLLM's
  `webllm/*` caches). A loaded model keeps running until the page reloads; using one
  again downloads it again.
- **Reset settings** puts the settings (tools, features, system prompt, context) and
  the layout back to their defaults and reloads. The providers, projects, workspaces,
  skills, chats and saved states stay; built-in skills you deleted come back.
- **Delete chats** deletes every chat and opens a new one.
- **Delete everything** does all of the above, for every project, also deletes the
  projects and the providers with their API keys, and reloads.

### Kernel arguments

The page appends these to an x86 distro's own (a RISC-V distro gets only
`loglevel=7`: it keeps time with the CLINT timer, which follows host time):
- `earlyprintk=ttyS0 loglevel=7` puts the boot log on the console from the start.
- `tsc_early_khz=100000 tsc=reliable` lets the guest keep time with the TSC, which the
  emulator runs at 100 MHz of host time. Linux can't calibrate the TSC against the
  emulated PIT, so without these it counts 1000 Hz timer ticks, which the emulator
  can't deliver, and the guest clock ran 15-45% slow.
- `highres=off nohz=off` keep the timer tick periodic, which is much cheaper to
  emulate than reprogramming the PIT for every timer.

### URL parameters

| Parameter | Effect |
|-----------|--------|
| `?nosnapshot=1` | Don't resume or save VM states |
| `?mem=<MB>` | Guest memory for every VM, instead of the projects' choice (default 256) |
| `?cfg=<url>` | Offer any TinyEMU config as a machine, "the config in the link", in the environment menu (relative URLs are to the page). The page changes it the way it changes a distro's: no network devices, and the three JS volumes added |
| `?engine=<release or folder>` | Use another TinyEMU engine release from its Pages (`v2026-11-22`, `latest`), or a folder on the page's own server holding `x86emu-wasm.js` and `.wasm` (a local build). Part of the saved state's fingerprint |
| `?jittail=1` | x86 guests: chain the JIT's compiled pages with WebAssembly tail calls instead of through C. Slower in tests (Chrome 156), so off; for comparing as browsers change. Part of the saved state's fingerprint |
| `?jit=0` | x86 guests: turn the engine's x86-to-WebAssembly JIT off, whatever the projects say. Against the interpreter alone it boots Alpine x86 in ~10 s instead of ~16, and, once warm, runs a shell loop and Python about twice as fast. It is part of the saved state's fingerprint, so switching it cold-boots |
| `?baseURL=<url>` | Send Claude requests to a local proxy or test server (localhost only) |

## Tools

All the tool calls in one model message run at the same time.

- **bash** runs a command in a new session, so a timeout or Stop kills the whole
  process tree. It runs in a **shell**: a name that keeps a working directory (it
  starts in `/workspace`) and the exported variables (`export NAME=value`) from one
  call to the next; other variables and functions don't carry over. The main agent's
  shell is `main`, and each sub-agent has its own, so a sub-agent's `cd` doesn't move
  the main agent. The model can name another shell (bash's `shell` input) to keep
  parallel work apart, such as a server in one and tests in another; a new one starts
  as a copy of the caller's. When a call moves its shell (a `cd`, even one inside
  `cd dir && cmd` whose command then fails), its result ends with a note naming the
  new directory, since later commands and relative paths in the file tools start
  there. Without it, a model can lose track and spread its files over two folders.
  Calls run in parallel whatever their shells. The default
  timeout is 30 minutes (set in Settings, next to bash) and the maximum 2 hours; when
  it runs out, or on Stop, the command and everything it started are killed at once.
  A command is killed after 2 MB of output. The model gets the last 2000 lines of a
  longer output (Settings, next to bash; 0 for all), with a note of how many there
  were, and at most the tool output limit of that (below). In a VM only those last
  lines leave the guest; while a command runs, the card streams its output until it
  passes 256 KB.
- **bash with `run_in_background`** returns at once with the job's output file, exit
  code file and kill command, so the model can keep working and check later. These
  jobs have no timeout or output cap, and Stop doesn't end them.
- **read** returns numbered lines, 2000 by default, and refuses binary files and
  anything over 20 MB.
- **edit** replaces text that must match exactly once, and refuses files that aren't
  valid UTF-8.
- **write** creates or overwrites a file, making its folders.
- **read, edit and write of `/workspace`, `/scratchpads` and `/agent/skills`** are done by the page
  itself, on the browser's copy the guest mounts, without a trip through the VM: they
  take milliseconds instead of seconds, and work while the VM still boots. Other
  paths, and paths with `..`, go through the VM. If the guest turns out not to have
  those folders mounted, or Settings turns this off, every path goes through the VM.
- **glob** and **grep** skip `.git`, `node_modules`, `/proc`, `/sys`, `/dev` and the
  tools' bridge folder. grep uses POSIX extended regular expressions, and its
  `include` filter matches file names only. Results stop at 1000 files and 500 lines.
- **skill**, only while you have skills, loads one skill's instructions (see
  [Skills](#skills)). It reads them in the page, so it works while the VM boots.
- **delegate** hands a task to a sub-agent: a new conversation with the same model
  and the same tools, except ask_user (sub-agents can't ask you anything) and,
  unless you turn it on in the Sub-agent mode (Settings → Modes), delegate. Turned
  on, sub-agents can start their own, up to 3 levels deep; theirs show under the
  chat you started, and count in its figures. It sees only the prompt the model writes for it, and only
  its final message comes back as the result. Its card shows its progress (each tool
  call, and any that failed) and then its report; its whole conversation is in its own
  chat tab. It works in its own shell, which starts where the caller's is. It
  compacts its context like the main agent, keeping its task word for word. If its
  turn ends without a report (cut off at the output limit, out of steps, an empty
  reply), it is asked for one, without tools, up to twice; an error is asked again
  once. It stops after 50 steps, and Stop ends it too. Several delegate calls in one message
  run at the same time, up to 4 at once (both numbers are set in Settings, next to
  delegate); the rest wait their turn, and their cards say so. With an in-browser model
  they take turns anyway, since it answers one at a time.
- **debate** runs a debate on a topic: 2 to 6 agents, named by the model, each with a
  role (say, a Fixer that makes a change and a Reviewer that checks it). They speak
  round robin, in the order given, each in its own shell, with the same model and
  the same tools as a sub-agent, in the Debater mode (Settings → Modes), plus
  `end_debate`. In its turn an agent works with its tools and ends with a statement.
  The others get only that statement, the files it changed, how many commands it
  ran, and whether it agreed to end, never its tool calls; its conversation carries
  over from turn to turn. An agent agrees by calling `end_debate` with its verdict.
  A turn without that call withdraws its agreement, and a turn that changed a file
  withdraws everyone else's, since they haven't seen the change: the debate ends when
  every agent agrees. A file counts as changed when edit or write changed it, or, in
  bash.js, when a bash command wrote, moved or deleted it (outside `/tmp`; a command
  that failed counts too). In a VM a bash command's changes can't be told from a
  command that only looks (running the tests), so there they don't count, and the
  agents are told to change files with edit and write.
  It ends without agreement after 6 rounds (a round: each agent speaks once; the
  model can ask for fewer, and Settings, next to debate, sets the most). The result
  is how it ended, each agent's verdict, the files changed, and each one's last
  statement. Each turn takes at most the sub-agents' steps; one that ends without a
  statement is asked for one, up to twice. The whole debate takes one of the
  sub-agents' places. Only the main agent has debate: sub-agents and debaters never
  get it. It is off in the Plan mode.
- **ask_user** asks you one or more questions with suggested answers and waits for
  yours (see [Using the page](#using-the-page)). Only the main agent has it.
- **todo_write** and **todo_read** keep the agent's to-do list for its task: todo_write
  sets the whole list (each step pending, in progress or completed), todo_read reads it
  back. The list belongs to that agent (each sub-agent has its own) and is kept with
  its chat; nothing is written in the workspace. Above the message box, the open chat
  shows its list: how many steps are done and the one in progress, and every step
  when you click it, plus a line for each working sub-agent's list.
- **attachments** lists the files you attached to messages in the chat, with their
  full paths, sizes and types (see [Using the page](#using-the-page)). A sub-agent or
  debater lists its main chat's. It needs no VM.
- **Tool names** are all snake_case. A call to a name that isn't one is put in
  snake_case and tried again, then compared without case or separators, so a model
  used to other names still reaches the tool: `Bash` gets bash, `TodoWrite` todo_write,
  `AskUser` ask_user, `todowrite` todo_write. Chats, settings and modes saved with the
  old names (Bash, TodoWrite, ...) carry over.
- **The tool output limit:** a result longer than the limit (30,000 characters by
  default, set in Settings → Agent), or than a quarter of the context window, reaches
  the model cut: its start and its end, with a note of what was left out and how to
  read the rest. The card shows the same.
- **Timeouts and a paused page:** when the browser stops the page (a frozen background
  tab, a sleeping computer, the debugger), the VM stops with it. That time doesn't
  count toward tool timeouts, a request to the model that failed during it is sent
  again once, and the chat notes the pause. The VM's timers leave the pause out too,
  so the guest doesn't see minutes pass in one tick (which Linux reports as an RCU
  stall); the page then sets the guest's date again. Settings → Keep running has
  ways to avoid the pause.
- **No connection:** when the model can't be reached (no internet, a dropped
  connection: "Failed to fetch"), the agent waits and asks again, 5 s twice, then 10 s
  twice, then every 20 s: 15 times in a row by default, then the turn stops with the
  error (Settings → Agent; 0 keeps trying for as long as it takes). It tries at once
  when the browser says it is back online. The chat notes the outage once and counts
  down to the next try; Stop ends the wait. Sub-agents wait the same way instead of
  failing. Errors the server answered (a bad key, a rejected request, a gateway
  timeout) are not retried this way.

### Modes

A **mode** is how the agent works in a chat: its system prompt and its tools. The
**mode** chip in the message box picks one for the chat (it starts in the mode of the
chat you were in); a change applies from your next message, in the same conversation,
and the chat notes it. Four are built in:

| Mode | What it does | Its tools |
|------|--------------|-----------|
| Build | Does the work: reads, changes and runs things. The default | As in Settings → Tools |
| Plan | Looks around and writes a plan; changes nothing | No edit, write, delegate or debate |
| Sub-agent | What delegate's sub-agents work in; never in the mode menu | No delegate, debate or ask_user |
| Debater | What a debate's agents work in; never in the mode menu | No delegate, debate or ask_user; always end_debate |

A Plan mode you saved before the debate tool existed gets it off as well.

**Settings → Modes** edits them and adds your own (**+ New mode**, which starts from
Build's prompt). For each mode:
- its **name** and a **description** (shown in the mode menu);
- whether the **mode menu offers it**: untick to hide a mode you don't want next to
  the message box (the Sub-agent and Debater modes never are);
- its **system prompt**, with variables (below) and a preview of the prompt as the
  open chat would get it (a debater's prompt then goes on with who it is, its role
  and the others');
- its **tools**: each one "as in Tools" (Settings → Tools decides), on, or off,
  whatever Settings → Tools says. Sub-agents and debaters never get ask_user or
  debate, whatever their mode says; delegate is off in the Sub-agent and Debater modes
  as they ship, and can be turned on.

**Save** keeps the changes, **Revert** drops them, **Reset to default** puts a built-in
mode back as it ships, and **Delete mode** removes one of yours (its chats go back to
Build). With Claude, a changed prompt makes the next request miss the prompt cache
once. If you had edited the system prompt before modes, that edit became Build's. A built-in
mode's prompt you never edited follows the page: a release that improves it gives you
the new one, while an edited prompt stays yours.

**Variables** in a prompt are filled in for each chat, at every message, and the
built-in prompts use them: `{{VAR_MODEL_NAME}}` with the chat's model's name as its
provider lists it (`Claude Opus 5.5`) and `{{VAR_MODEL_ID}}` with its id
(`claude-opus-5-5`); `{{VAR_MODE}}` with the mode's name; `{{VAR_ARCH}}` and
`{{VAR_OS_NAME}}` with the chat's environment's processor and system (`riscv64`,
`Debian 13`; for bash.js, a line saying so; for a `?cfg=` machine, `see uname -m` and
`Linux`); `{{VAR_SCRATCHPAD_DIR}}` with the agent's own scratchpad folder
(`/scratchpads/<chat id>`; a sub-agent's or debater's is its own). Under the editor, a list shows each variable with its value for the open
chat; clicking one inserts it at the cursor.

### Settings

**⚙ Settings**, at the bottom of the sidebar, has eight sections:
- **Models:** the providers and the models each offers (see [Models](#models)).
- **Modes:** the modes, their prompts and their tools (see [Modes](#modes)).
- **Tools:** a checkbox per tool: what the model gets in every mode that doesn't say
  otherwise. A tool you turn off is taken away from the model from your next message
  on, in the same conversation, and sub-agents don't get it either; a tool a mode
  turns on or off says so. Under bash, its default timeout and how many of a command's
  last output lines the model gets; under delegate, how many
  sub-agents run at once (0 for no limit; a debate counts as one) and how many steps
  each may take (a debater: in each turn); under debate, how many rounds a debate
  may take at most.
- **Skills:** the skill library, for every project (see [Skills](#skills)). What an
  import or a deletion did shows under its bar.
- **Integrations:** MCP servers (see [Integrations](#integrations-mcp-servers)).
- **Agent:**
  - **Features:** whether `@id` mentions are replaced by the skill's instructions,
    whether the model's thinking shows in the chat (turning it off hides blocks
    already there too), and whether, in a VM, read, edit and write of `/workspace`
    and `/agent/skills` are served by the page (on by default; off sends them
    through the VM like other paths, which is slower). bash.js always serves them.
  - **Images:** whether attached images are sent to models that take them (on), the
    longest side they are shrunk to (1568 pixels), and how many go with one message
    (8). See [Using the page](#using-the-page).
  - **Agent:** the most steps (model replies) per message, 100 by default, how many
    times an empty response is asked for again, how many times in a row the model is
    tried again while it can't be reached (15; 0: no limit), the tool output limit, and after how
    many idle minutes a VM is paused (10; 0: never). A change applies at once, even to
    a turn in progress.
  - **Keep running:** what keeps the browser from stopping the page while an agent
    works (only while a turn runs):
    - a Screen Wake Lock, on by default, so the screen stays on and the computer
      doesn't sleep. Browsers drop it while the tab is hidden; the page asks again
      when it's back. Some embedded browsers refuse it, and the line under the
      options says so;
    - a very quiet low tone every 15 s, off by default. Chrome and Edge don't freeze
      or throttle a tab that plays sound. The tab shows a speaker icon, and the tone
      waits for your next click if the browser didn't allow sound yet;
    - **Browser settings that help:** where to exempt the site in Chrome (Memory
      Saver's "Always keep these sites active", Energy Saver) and Edge (sleeping
      tabs), Firefox's `browser.tabs.unloadOnLowMemory`, and keeping the window in
      view.
- **Context:** the context window if the model doesn't report it, and the open
  chat's context figures (see [Context and compaction](#context-and-compaction)).
- **Context Engineering:** how the agent manages its context: presets, clearing old
  tool results, summarizing or trimming, the summarizer's prompt, a scratchpad, a
  project memory file, and what survives a summary (see
  [Context engineering](#context-engineering)).
- **Data:** what the page keeps, and deleting it (see [Data](#data)).

The settings are kept in this browser.

### Log

The panel's **Log** tab lists every exchange of the open chat as JSON,
sub-agents' included: each message you sent (and when one arrived during a turn),
each model reply with its text, thinking, tool calls, stop reason, token usage and
time, each tool call with its input, result and time, each sub-agent's start (its
task, prompt and shell) and each compaction. A row shows the time, the agent and a
preview; open it for the JSON. The menu shows one agent's rows.
- **Export** saves the log as a JSON file, with the conversation as the provider holds
  it (no API key is in either).
- **Import** opens an exported log in the tab. If the open chat's model is of the same
  kind (Claude, OpenAI-compatible or in-browser), the page offers to restore that
  conversation into it: your next message carries on from it, though the chat doesn't
  show the earlier messages.
- **Clear** empties the log; the conversation goes on.
- **Token usage and tool calls of this chat**, folded above the list: requests, input,
  cache write, cache read, output and thinking tokens, for the main agent, its
  sub-agents, compaction and in total (in a sub-agent's chat, its own), and per tool its
  calls, failures, total and average time, and the longest. Input counts uncached
  tokens only. Output includes thinking: Claude doesn't report thinking tokens apart,
  so that column shows —. Each has a **Reset**. The chat's header shows the token
  totals in short.

Each chat keeps its own log (the latest 2000 exchanges are saved with it); a
sub-agent's exchanges are in its chat's log and its main chat's.

### Context and compaction

A model reads its whole conversation with every request, and that has to fit its
context window. A long task (big files, long command output, many steps) fills it,
so the page compacts the conversation: the same model writes a summary of everything
so far, and the summary replaces the history. The agent carries on from the summary.
Its files and changes in the VM are untouched, and it can read them again.

**The meter** in the chat's header shows how much of the window the conversation
fills (`45.2k / 200k`), as of the last response; `~` marks an estimate, right after
a compaction. The bar turns amber near the threshold and red past it, and the tick
marks where automatic compaction starts. `⟲2` counts compactions. **Click it** for
the Context panel: how full the window is, as one bar split into parts, and a row for
each part with its tokens and share of the window: Messages, Tool definitions (and,
folded, each tool's), Skills (the `skill` tool's list), System prompt, the Compaction
buffer (the part past where automatic compaction starts, which stays free) and Free
space. Only the total is measured; the system prompt and tool definitions are
estimated from their text, at about 4 characters a token, and Messages is the rest.
Its tooltip, and
Settings → Context, give the details: the window and where it comes from, the tokens
in use, where compaction starts, compactions (the conversation's and its
sub-agents'), and the last one's size before and after.

**When it compacts:**
- **Automatically**, when the context passes the threshold (80% by default): before
  your next message, or between the steps of a long task, which then goes on. The
  threshold leaves room for a reply as well: for Claude, 80% of the window less the
  64k a reply may use (at most half the window). Settings → Context Engineering can
  make it drop old exchanges instead of summarizing, keep the latest exchanges as they
  were, or turn it off.
- **When the model says the conversation is too long**: the page compacts and sends
  the request again, once.
- **By hand**, with **Compact** (not while the agent is working).

Each compaction appears in the chat as a line with the sizes before and after;
expand it to read the summary the agent now works from. A sub-agent compacts its own
conversation the same way, and its card says so. Compaction costs a request, counted
under Compaction in the token table. If writing a summary fails, the page says so and
carries on without compacting.

**The context window** comes from the model listing where the provider reports it:
Claude's models do (`max_input_tokens`), as do OpenRouter, LM Studio, vLLM and
llama.cpp servers; in-browser models have 8192. When it is unknown (Gemini and OpenAI
among them), the page assumes 128,000 tokens and says so; set the right number in
Settings → Context. A value there overrides the model's for every conversation,
except a model whose own setting gives one (Settings → Models, its ⚙).

### Context engineering

**Settings → Context Engineering** chooses how the agent keeps its context useful as a
task grows, in the four groups the literature uses (LangChain's
[Context engineering for agents](https://www.langchain.com/blog/context-engineering-for-agents),
Anthropic's [Effective context engineering for AI agents](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents)).
Changes apply at the agent's next check (before a message and between steps), also in
a running turn.

**Presets** set everything at once; changing anything after shows Custom. A preset
leaves your summarizer prompt and memory file path alone.
- **Balanced** (the default): summarize at 80% of the window, nothing else.
- **Long tasks:** clear old tool results from 50% (keeping the latest 5), summarize at
  90% keeping the last 2 exchanges and your first message, and a scratchpad.
- **Small window** (in-browser and local models): clear old tool results from 40%
  (keeping 2, from 400 characters), and at 70% drop the oldest exchanges, keeping 2.
- **Project memory:** Balanced plus the memory file, a scratchpad and your first
  message kept.
- **Manual:** nothing happens by itself; use **Compact** in the chat's header.

**Compress: keep only what is needed.**
- **Clear old tool results** (observation masking), off by default: once the context
  reaches a share of the window (60%), the output of old tool calls is replaced by a
  short note saying how much was cleared; the calls themselves stay, so the model
  knows what it did and can run one again. It keeps the latest results (3), clears
  only results of at least 1000 characters, and never clears ask_user, the to-do
  tools, skill, delegate and scratchpad. No extra request. The chat shows a line for
  each clearing.
- **When the context reaches the threshold**, either **summarize** (compaction, above),
  optionally keeping the last exchanges as they were (an exchange is one of your
  messages and all the agent did for it; fewer are kept when they would take more than
  half the room), or **drop the oldest exchanges**, keeping the last few: a sliding
  window, with no extra request, but what is dropped is gone. A summary at the start
  stays, and when nothing can be dropped (one long exchange) it summarizes instead.
- **The summarizer's instructions** can be edited, and reset to the built-in ones.
- **Clear old tool results now** and **Drop old exchanges now** do it in the open
  chat, with the numbers above.

**Write: keep things outside the window.**
- **Scratchpad**, off by default: the `scratchpad` tool (read, write, append) keeps
  notes per chat outside the conversation: the plan, decisions, findings. They are
  the file `SCRATCHPAD.md` in the chat's [scratchpad folder](#scratchpad-folders), so
  the agent can also change them with its other tools, and go with the chat. Each
  sub-agent has its own.
- **Project memory file**, off by default: a file in the workspace
  (`/workspace/AGENTS.md` unless you choose another) read before each of your
  messages and put in the system prompt of every chat in the project, sub-agents'
  included (up to 20,000 characters). The agent is asked to keep it up to date with
  durable facts about the project, or, with that option off, to treat it as your
  instructions. The section shows its size as last read.

**Select: bring back what matters.**
- **After a summary or a trim, the agent sees its scratchpad and its to-do list
  again** (on by default).
- **Keep your first message word for word** through summaries and trims (up to 8,000
  characters), off by default: a summary may blur exactly what was asked. A sub-agent
  always keeps its task.

**Isolate: split the work.** Sub-agents (delegate) work in contexts of their own and
return only their report; the section repeats how many may run at once, their steps,
and how many lines of a command's output the model gets.

Calls that read or change the same file through read, edit and write apply in the
order the model made them. Nothing orders bash against other calls; if parallel bash
calls change directory, the last to finish wins.

## Developing

The page is a React app built with [Vite](https://vite.dev/) (`vite.config.js`):

| Command | What it does |
|---------|--------------|
| `npm run dev` | The dev server, at <http://localhost:8000/>: changes show at once |
| `npm run build` | Builds the site into `dist/` (see [Publishing](#publishing)) |
| `npm run preview` | Serves `dist/`, to try a build |
| `npm test` | The unit tests (Node only, no browser) |

The code is in three places:
- `src/components/`: the React components, one per part of the page;
- `src/app/`: what the page does, apart from drawing it: the chats and their
  sessions, each chat's agent and turns, projects, environments, providers,
  settings, the Files tab, Settings → Data. Components call into it, and it tells
  them to draw again (`src/app/store.js`);
- `js/`: the agent itself, with no page in it: the loop, the tools, the providers,
  the environments, MCP. The unit tests cover it.

The engine and the systems don't come from the dev server: the page loads them from
TinyEMU's and TinyEMU-distros' Pages. To try a local TinyEMU-distros build (a
`build/<name>/` directory, or a `<name>.tar` from its Releases, unpacked), name it in
`TINYEMU_DISTROS` (several separated by `:`, or `;` on Windows):

```bash
TINYEMU_DISTROS=../TinyEMU-distros/build/alpine-3.20-x86-lite npm run dev
```

It is served at `/distro/<name>/`; boot it with `?cfg=distro/<name>/config.cfg`. Its
`config.cfg` still says `${ASSET_BASE}` where the published copy has its URL; the
page reads that as the config's own folder. The dev server sends every file with
`Cache-Control: no-store`, and a distro's files with `Last-Modified`, which tells a
saved VM state that a local distro's kernel or disk changed.

**Using it from another computer:** `npm run dev -- --host 0.0.0.0` prints the
addresses to open. Over plain HTTP to anything but localhost the page isn't a
secure context. The browser then hides WebGPU, so only the API providers work. API
keys still go from the browser straight to the provider over HTTPS, but anyone who
can tamper with your network traffic could alter the page itself.

**A distro needs** 9p support in its kernel (TinyEMU-distros kernels have it),
`/bin/sh`, and `mount`, `setsid`, `mktemp` and `date`, all of which busybox
provides. It must boot to a shell prompt on the console.

## Publishing

`npm run build` builds the site into `dist/` (git-ignored, emptied first):

- `index.html` and `assets/`: the page, bundled (React, the agent's code, jsLab's
  runtime from `deps/jsLab/lib/`, bash.js from `deps/bash.js`), with jsLab's VM
  worker, bash.js and xterm.js as chunks of their own, loaded when first needed;
- `README.md` (from `scripts/release-README.md`), `LICENSE`, `LICENSES/` (each bundled part's
  licence: jsLab, bash.js, React, xterm.js, showdown, pixelarticons), `.nojekyll` (no Jekyll on Pages), and `build-info.json`: the commit
  it came from (and whether it had uncommitted changes), the submodules' commits, the
  engine release and where the systems come from.

Every path in it is relative, so it works wherever it is served, at a site's root or
under a path such as `/tinyemu-agent/`.

**The `deploy` workflow** builds it on GitHub, after the tests, and publishes it to
Pages. Run it by hand (Actions → deploy → Run workflow); it has no inputs. Pages must
be set to deploy from GitHub Actions (Settings → Pages → Source).

**Nothing big is published:** the site is about 1.3 MB (400 KB compressed). A new TinyEMU-distros release
reaches the page with no deploy here; so does a new system in it. A new engine
release needs `ENGINE` in `js/distros.js` changed, since saved VM states only resume
on the engine they were saved with. Pages lets browsers cache files for 10 minutes
and its headers can't be changed: right after a release, a browser can mix old and
new files and fail with `vm_start failed: Aborted()`, which a hard reload fixes.
Saved VM states are matched by each file's ETag there, so a release that changes the
kernel or disk makes the next load boot from scratch, and one that doesn't keeps them.

**Licences:** the agent is GPL-3.0-or-later, as is jsLab; the engine (TinyEMU) and
bash.js are MIT, as are the icons ([pixelarticons](https://pixelarticons.com/)' free set, part of the
build). The systems are none of these: the Linux kernel and BusyBox are
GPL-2.0 and the distributions' packages carry their own licences. They are
published by TinyEMU-distros, whose recipes record what went into each.

### The engine

The page uses TinyEMU's WebAssembly build, `x86emu-wasm.js` and `.wasm`, from
`https://gramthanos.github.io/TinyEMU/engine/<release>/`: the release `ENGINE` in
`js/distros.js` names (v2026-11-23 or later: it boots a `data:` config, which is
how the page's changes to a distro's config reach it). To try a build of the
`deps/TinyEMU` submodule instead, with Docker:

```bash
docker run --rm -v "$PWD/deps/TinyEMU":/src -w /src emscripten/emsdk:3.1.74 make -f Makefile.js
```

then open the page with `?engine=deps/TinyEMU/dist/wasm/`. On Windows Git Bash, use
`MSYS_NO_PATHCONV=1` and `"$(pwd -W)"` in place of `"$PWD"`. A new engine
invalidates saved VM states, so the next load boots from scratch.

## What the browser keeps

| Where | Name | What |
|-------|------|------|
| IndexedDB | `tinyemu-agent-workspace` | The first project's `/workspace` |
| IndexedDB | `tinyemu-agent-workspace:<project>` | Every other project's `/workspace` |
| IndexedDB | `tinyemu-agent-skills` | The imported skills (`/agent/skills`) |
| IndexedDB | `tinyemu-agent-skills-mirror:<project>` | A project's VMs' copy of the skills |
| IndexedDB | `tinyemu-agent-links` | Linked folders: their project, where each is, the browser's handle to it, and its sync state |
| IndexedDB | `tinyemu-snapshots` | The saved VM states, one per project and system |
| IndexedDB | `tinyemu-agent-bridge`, `tinyemu-agent-bridge:<project>` | A project's VMs' tool bridge folder (scripts, nothing of yours) |
| IndexedDB | `tinyemu-agent-chats` | The chats: project, environment, model, messages, the model's conversation, figures and log |
| Cache Storage | `webllm/model`, `webllm/config`, `webllm/wasm` | The in-browser models' downloaded weights and code (WebLLM's) |
| Origin private file system | `tinyemu-machines/<name>/` | The imported machines' files (kernel, disk chunks, config), served by the service worker |
| localStorage | `tinyemu-agent-projects` | The projects: names, defaults, environment variables |
| localStorage | `tinyemu-agent-mcp` | The MCP servers: name, URL, headers (tokens included), on or off, tools turned off |
| localStorage | `tinyemu-agent-providers` | The providers: kind, name, URL, API key, their models, which are offered, and each model's own settings |
| localStorage | `tinyemu-agent-active-chat` | Which chat is open |
| localStorage | `tinyemu-agent-layout` | Whether the sidebar and panel show, their widths, and the panel's tab |
| localStorage | `tinyemu-agent-tool-cards-open` | Whether tool cards start open |
| localStorage | `tinyemu-agent-settings` | Turned-off tools, features (Settings) and the thinking levels |
| localStorage | `tinyemu-agent-modes` | The modes: their names, prompts, whether the mode menu offers them, and their tools |
| localStorage | `tinyemu-agent-boot-history` | The last 20 VM starts' times |
| localStorage | `tinyemu-agent-worker` | `off` when the service worker is turned off |
| Service worker | `sw.js` | The page's service worker, while it is registered (Settings → Service worker) |
| localStorage | `tinyemu-agent-connection`, `tinyemu-agent-vm-settings`, `tinyemu-agent-env` | From before projects: read once, into the first provider and project |

**Settings → Data** deletes any of these (see [Data](#data)). **Remove** on a provider
removes it with its key, **Delete** in Settings → Machines an imported machine,
**Delete** in the Environment tab a VM's saved state, **×** on
a chat's row that chat, and **Delete project** a project with its chats and workspace.
Deleting files in the Files panel removes them from the workspace, and **Delete** in the
Settings → Skills a skill. Clearing this site's data in the browser removes all of it.

## Security

- **The environment is the sandbox.** The tools aren't confined to a folder, because
  the whole guest is the agent's to use. The guest has no network device. bash.js sees
  only the project's workspace, the skills and its own `/tmp`, and runs no programs
  but Python, which runs in a worker started from a `data:` URL: its origin is opaque,
  so the model's Python can't read this site's IndexedDB or storage (other projects,
  chats), though it can make requests. Chrome before 150 gives such a worker the
  page's origin, so there `python` refuses to run and says why.
- **The service worker** ([public/sw.js](public/sw.js)) answers only requests for
  `machines/<name>/<file>` (plain names), from the imported machines' folder, and for
  `preview/<token>/<path>`, which it asks the page for; it lets every other request
  through untouched and caches nothing. The page registers it the first time a machine
  is imported or a preview opened, or at load when there are imported machines; Settings
  → Service worker turns it off.
- **Previews of workspace files run sealed off.** Each one is served with a CSP
  `sandbox` (no `allow-same-origin`; the service worker refuses an answer without
  it), so its origin is opaque: its scripts can't read this site's storage, keys or
  chats, nor call the page. A preview's token names one project's workspace and is
  known only to the tab that made it, so a preview can't reach another project's files.
  A previewed HTML page can use the network.
- **Several tabs:** a project is written by one tab at a time (Web Locks), so two tabs
  can't overwrite each other's workspace or chats.
- **Projects are separate workspaces, not separate trust zones:** every chat's agent
  reads the same skills, and the page holds every project's files.
- **Nothing from the guest or the model runs in the page.** Their text, file names and
  file previews included, only ever goes into the page as text, never as HTML. A
  file reaches your computer only when you press Download.
- **API keys** go only to their own provider, never to the guest. They are saved
  with the provider in this browser's localStorage, until you **Remove** it in
  Settings → Models. Anyone who can run script in this page or read this browser's
  storage could read them, so use keys you can revoke. The built site has a Content
  Security Policy: scripts come only from the site and the CDNs the Claude SDK,
  WebLLM and Pyodide load from. Requests may go to any http(s) address, since models, MCP
  servers and local servers are yours to choose. `window.agentDemo`, which hands
  out the tools and the chats, exists only in the dev server.
- **Text the model reads in the VM** can steer what it does next, but only within the
  VM and the workspace. That includes skills: import only ones you trust, since
  their instructions go to the model as yours.
- **An MCP server is outside the sandbox:** its tools do whatever the server does,
  with whatever access its token gives. The model decides when to call them, and text
  it read in the VM or a file can steer that. Add only servers you trust, with tokens
  you can revoke; untick tools that change things you care about. Header values go
  only to their own server.
- **A linked folder is the one way out of the VM:** the agent can change and delete
  files in it, and those changes reach your computer. Link only folders you're
  willing to have it edit, and keep them under version control or backed up.

## How it works

**The tools' bridge.** The VM's console can't carry data reliably: its input buffer
is 1 KB and drops what overflows, and the terminal limits line length. So the page uses
the console once, to mount a shared folder (a 9p volume backed by JavaScript) and start
a small guest daemon, `agentd`. After that each tool call is a folder on that volume.
The page writes a script and any input files, `agentd` runs it, and the page polls for
the output and exit code. Polling adds about 0.5 s to each call. Timeouts are measured
by the page's clock, not the guest's.

**Environments** ([js/environments.js](js/environments.js)). Each project has one
bash.js environment and one per system, shared by the chats that pick it; each has its
own tools, with a shell per chat. A VM's tools reach the guest through a bridge that
starts (or resumes) the VM at its first call. bash.js's tools run the same shell
scripts in bash.js, through a stand-in for that bridge.

**Volumes** ([js/volumes.js](js/volumes.js)). A project's workspace is a 9p volume
backed by JavaScript, saved to IndexedDB, which has one writer at a time: the page,
or one VM, whose worker loads it when it starts. The page hands it to a VM before it
boots and takes it back once the VM has stopped and saved it, which is why a project
runs one VM at a time. Everything the page does with files (the Files panel, linked
folders, bash.js, Read/Edit/Write served from the page) goes through whoever holds it.

**The workspace** is a second shared folder of the same kind as the bridge's, mounted
at `/workspace`. **Skills** are a third, mounted at `/agent/skills`: the page's own
library, of which each VM gets a copy.

**Saved state.** In the browser, the whole emulated machine (guest RAM, CPU and
devices) lives in the engine's single WebAssembly memory. A snapshot is that memory,
minus empty pages, plus the disk blocks the engine keeps outside it. Restoring copies
it into a fresh engine. The full design is in `deps/jsLab/docs/runtime.md` under
Snapshots.

The details are in the code: [js/GuestBridge.js](js/GuestBridge.js) for the bridge's
layout, [js/tools.js](js/tools.js) for the tools, and [js/Agent.js](js/Agent.js) for
the agent loop and provider interface.

## Tests

```bash
node tests/tools.test.mjs
node tests/projects.test.mjs
node tests/providers.test.mjs
node tests/modes.test.mjs
node tests/mcp.test.mjs
node tests/python.test.mjs
node tests/machines.test.mjs
node tests/preview.test.mjs
```

`tests/preview.test.mjs` (7 tests) covers previews: which files have one, the headers
that sandbox every kind (never `allow-same-origin`; no script for Markdown), references
resolved within the workspace and nothing else, CSS `url()` and `@import` rewriting,
the Markdown page, the service worker's checks; and a volume host another tab owns:
writes refused, nothing saved, read again on demand. Building the documents, previews
in the panel and in a tab of their own (scripts sealed off, storage refused), and
several tabs (read-only, live chats, handing a project over, taking it back when the
owning tab closed, the busy case) were tried in Chrome.

`tests/machines.test.mjs` (6 tests) covers imported machines with a stand-in for the
origin private file system: reading tar archives (ustar, pax, damaged ones), what a
config and a file name say, importing, replacing, listing and deleting a machine,
refusing a file that isn't one without touching what was there, clearing an import
that didn't finish but not one in progress, and that the service worker looks in the
same folder. Importing, booting through the service worker, saving and resuming
across a reload were tried in Chrome, on the dev server and the built site.

`tests/python.test.mjs` (7 tests) covers Python in bash.js with a fake runtime in
place of Pyodide's worker: its command line, its runs as bash.js commands (pipes,
exit status, here-documents), files copied to it only when they changed and back
byte for byte, `/tmp` and `/scratchpads`, and ending or cancelling a run. Pyodide
itself was tried in Chrome: each of the packages, tracebacks, a module edited
between runs, and a runaway loop timed out.

`tests/modes.test.mjs` (5 tests) covers the modes (the built-in ones, yours, the prompt
from before modes), each mode's choice of tools through the tools layer, and the
todo_write / todo_read tools with a list per agent.

`tests/providers.test.mjs` (14 tests) covers each model's own settings (kept in range,
over the listing, in the requests under each API's name, applied to running chats) and the presets (cloud ones with fixed
URLs and keys, local ones with a default URL and none), OpenRouter's headers, error
bodies of every provider's shape, cached-token fields, and streamed replies against a
fake `fetch`: reasoning under each provider's name and sent back, Mistral's content
parts, Gemini's tool calls without `index` keeping their thought signatures, and
OpenRouter's `reasoning_details`.

`tests/mcp.test.mjs` (7 tests) runs the MCP client and hub against a small
Streamable HTTP server on this machine (`tests/fixtures/mcpServer.mjs`): sessions and
paging, answers as JSON and as an event stream (with a server request answered),
a wrong token, a lost session, stopping a call, tool names and schemas, and MCP
tools through the tools layer.

`tests/projects.test.mjs` (11 tests) covers projects (the first load from what the
page kept before, saving, storage keys, environment keys, each project's linked
folders), providers (the old saved connection, the offered models), handing a volume
to a VM and back, a bash.js environment running every tool on a project's workspace
(glob and grep included) with a shell per chat, and pausing an idle VM.
`tests/tools.test.mjs`'s 137 tests cover:
- the tools' real shell scripts, run with a local `sh` (Git Bash works on Windows)
  against a temp folder;
- the agent loop: parallel calls, call order, Stop, and waiting for a booting VM;
- the in-browser models' text tool protocol;
- the OpenAI-compatible provider and model listing, against a fake `fetch`;
- skills: `SKILL.md` parsing, `@id` expansion, grouping imported folders, the
  `skill` tool, turning a skill off, and handing a changed tool list to the provider;
  built-in skills: bundling `skills/`, installing them, a release updating unedited
  copies and leaving edited, deleted and same-named ones alone, Reset, and that each
  one is well formed (frontmatter, the scripts its instructions name, SPDX, LF). Their
  Python was run in Pyodide in Chrome: making, reading and editing a document, a
  workbook and a deck, the formula checker, the PDF writer, forms, AES;
- delegate's sub-agents (no ask_user for them, only their final report, asking again
  for a report cut off at the output limit, the view the page draws them with),
  turning tools off, token usage reporting, and the thinking level sent to
  OpenAI-compatible APIs;
- debates: turns in order, what each agent is told of the others (statements and
  changed files, not calls), agreement and how a change or a turn without
  `end_debate` withdraws it, rounds running out, input checks, sub-agents never
  getting debate, carrying on from a saved state, and a view's own tools;
- loose tool names, ask_user's questions and answers, the tool output limit, stopping
  one call, resuming a turn a reload cut off, asking again after a paused page, and
  waiting out a lost connection (its 5/10/20 s schedule, Stop, sub-agents);
- linked folders, against an in-memory stand-in for the browser's folder handles:
  linking, syncing both ways, conflicts, deletions, unlinking, reloads and the size cap;
- the list of systems read from TinyEMU-distros' manifest, and the changes the page
  makes to a system's config (no network, the JS volumes);
- context compaction: the transcript, overflow errors, automatic compaction before a
  message and between steps, the retry after a too-long error, failures and the off
  switch, the threshold, manual compaction, each provider's transcript and reset, and
  context windows from model listings.

They don't boot a VM or call a real model.

## Troubleshooting

- **"boot failed: vm_start failed: Aborted()" on the published site, right after a
  release.** The browser mixed cached and new files; do a hard reload (Ctrl+Shift+R).
- **The boot takes much longer than a minute.** Browsers slow down background tabs.
  Keep the tab visible while it boots.
- **"Could not list the models: Failed to fetch".** For a custom server, it isn't
  running, or doesn't allow requests from this page (CORS). For other providers,
  check your connection.
- **"API error 400/401" when listing models.** The key is wrong or doesn't belong to
  the selected provider.
- **"API error 503", "429".** The provider is overloaded or you hit a rate limit;
  the page already retried. Wait, or pick another model.
- **A chat's environment says "waiting for … to be idle".** Its project runs another
  machine, which a chat is working in; the new one starts when that turn ends. Stop
  that chat, or pick the same machine.
- **WebGPU models are missing.** The browser has no WebGPU, or the page isn't a secure
  context.
- **The VM always boots from scratch.** Saving needs IndexedDB, which a private window
  or blocked site data can prevent. `?nosnapshot=1` also turns it off.
- **Something looks stuck after resuming.** Press **Fresh boot** in the Environment tab.
- **The environment menu offers only the default system,** or a boot fails at
  once. The page couldn't reach GitHub Pages (`gramthanos.github.io`), where the
  engine and the systems are; check your connection, or what blocks that site.

## Files

| File | Purpose |
|------|---------|
| [index.html](index.html), [src/main.jsx](src/main.jsx) | The page's entry: its root element, its stylesheet ([src/styles.css](src/styles.css)), its start |
| [src/components/](src/components/) | The page in React: the sidebar of projects and chats, the chat and its message box, the panel's tabs, Settings and the project dialog |
| [src/app/](src/app/) | What the page does: chats and their sessions, agents and turns, projects and environments, providers, settings, the Files tab, Settings → Data, the start |
| [vite.config.js](vite.config.js), [package.json](package.json) | The build and the dev server |
| [js/projects.js](js/projects.js) | Projects: their records, defaults and storage keys, and each one's linked folders |
| [js/providerStore.js](js/providerStore.js) | The providers set up in Settings → Models, their models, and loading one per chat |
| [js/extraBody.js](js/extraBody.js) | Extra request fields: checking them, filling their variables, merging them into a request |
| [js/environments.js](js/environments.js) | Each project's environments (bash.js and VMs): sharing, starting, pausing, one VM at a time |
| [js/mcp.js](js/mcp.js) | MCP servers: the Streamable HTTP client, and their tools as the agent's |
| [js/volumes.js](js/volumes.js) | A project's volumes, held by the page or handed to a VM |
| [scripts/add-submodules.sh](scripts/add-submodules.sh) | Registers the `deps/` submodules (once) |
| [.github/workflows/deploy.yml](.github/workflows/deploy.yml) | Builds the site and deploys it to GitHub Pages (run by hand) |
| [scripts/release-README.md](scripts/release-README.md) | The README a release gets |
| [js/Agent.js](js/Agent.js) | The agent loop, the system prompts, the provider interface, delegate's sub-agents and when to compact |
| [js/debate.js](js/debate.js) | The debate tool: agents taking turns, what each is told, when they agree, its saved state |
| [js/distros.js](js/distros.js) | Where the systems and the engine come from, and the config the page boots a system with |
| [js/machineImport.js](js/machineImport.js), [public/sw.js](public/sw.js) | Imported machines: reading a release's `.tar` into this browser, and the service worker that serves them to the engine and serves previews |
| [js/preview.js](js/preview.js), [src/app/preview.js](src/app/preview.js) | Previews of workspace files: their sandboxing headers and paths, and the documents the page builds |
| [src/app/tabs.js](src/app/tabs.js) | The page in several tabs: which tab owns each project, handing one over |
| [js/compaction.js](js/compaction.js) | Compaction: the summary prompt, the transcript, overflow errors |
| [js/pause.js](js/pause.js) | Noticing when the browser paused the page, for timeouts |
| [js/keepAwake.js](js/keepAwake.js) | The wake lock and the quiet tone that keep the page running during a turn |
| [js/bashjs.js](js/bashjs.js) | Bash in bash.js, on a project's volumes: the bash.js environment |
| [js/python.js](js/python.js), [js/pyodideWorker.js](js/pyodideWorker.js) | Python in bash.js: the command, the copy of the files, and Pyodide's worker |
| [js/figures.js](js/figures.js) | What the Context and usage panels show, worked out from the agent and the chat |
| [js/tools.js](js/tools.js) | The tools, run as shell scripts in the guest (and `skill`, `ask_user`, the to-do tools), and each view's choice of tools |
| [js/modes.js](js/modes.js) | The modes: the built-in ones and their prompts, the store, each mode's choice of tools |
| [js/skills.js](js/skills.js) | Skills: the library, `SKILL.md` parsing, `@id` expansion, the `skill` tool, installing the built-in ones |
| [skills/](skills/), [src/app/builtinSkills.js](src/app/builtinSkills.js) | The built-in skills (docx, xlsx, pptx, pdf; `_shared/` holds files several use), and bundling and installing them |
| [js/GuestBridge.js](js/GuestBridge.js) | The bridge to the guest: bootstrap, `agentd`, jobs |
| [js/chats.js](js/chats.js) | The chats' store and record shape |
| [js/rewind.js](js/rewind.js), [src/app/messages.js](src/app/messages.js) | A message's own buttons: copy, roll back, retry, fork; and notifications |
| [js/attachments.js](js/attachments.js), [src/app/attachments.js](src/app/attachments.js) | Attachments: their names, the note a message carries, the attachments tool, saving them in the scratchpad folder |
| [js/zip.js](js/zip.js) | Folder downloads as .zip |
| [js/LinkedFolders.js](js/LinkedFolders.js) | Linked folders: linking, the sync (both ways, or read-only) and unlinking |
| [js/providers/claude.js](js/providers/claude.js) | Claude, through the Anthropic SDK |
| [js/providers/openai.js](js/providers/openai.js) | Any OpenAI-compatible API, and the presets: OpenAI, Gemini, OpenRouter, Mistral, Groq, ..., and local servers |
| [js/providers/webllm.js](js/providers/webllm.js) | Local models through WebLLM |
| [js/providers/toolProtocol.js](js/providers/toolProtocol.js) | The text tool-call format for local models |
| [tests/tools.test.mjs](tests/tools.test.mjs) | The tests of the tools, the loop and the providers |
| [tests/projects.test.mjs](tests/projects.test.mjs) | The tests of projects, providers, volumes and environments |
| [tests/modes.test.mjs](tests/modes.test.mjs) | The tests of the modes and the to-do tools |
| [tests/rewind.test.mjs](tests/rewind.test.mjs) | The tests of rolling back, retrying and forking, and of attachments |
| [tests/lineConsole.test.mjs](tests/lineConsole.test.mjs) | The tests of bash.js's console |
| [tests/providers.test.mjs](tests/providers.test.mjs) | The tests of the provider presets and of each API's differences |
| [tests/python.test.mjs](tests/python.test.mjs) | The tests of Python in bash.js |
| [tests/machines.test.mjs](tests/machines.test.mjs) | The tests of imported machines |
| [tests/preview.test.mjs](tests/preview.test.mjs) | The tests of previews and of a read-only volume host |
| [tests/mcp.test.mjs](tests/mcp.test.mjs), [tests/fixtures/mcpServer.mjs](tests/fixtures/mcpServer.mjs) | The MCP tests, and the small server they (and you) can run |

The VM runtime it builds on (`VMManager`, snapshots, volumes) is jsLab, in
`deps/jsLab/lib/` and described in `deps/jsLab/docs/`. bash.js is `deps/bash.js`.
