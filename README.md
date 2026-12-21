# GolemCode

A desktop chat for the OpenCode 2 coding harness. GolemCode uses your existing OpenCode providers and sign-in, including OpenCode Go.

## Run locally

Install Node.js 24 or later and OpenCode 2, then run:

```sh
npm ci
npm start
```

For renderer development with hot reload, use `npm run dev` instead.

GolemCode checks `~/.opencode/bin` and `PATH` for OpenCode. Set `GOLEMCODE_OPENCODE_BIN` to use a specific executable. If the model list is empty, run `opencode`, use `/connect`, then refresh in GolemCode.

## Features

- **Model picker** — provider rail, fuzzy search, and a docked effort column with per-model reasoning levels.
- **Permission modes** — Full access (approves everything and never asks the model questions) is the default for new chats; Supervised (asks before commands, edits, and outside files) and Auto-accept edits (edits apply freely, shell still asks) remain selectable. Stored per chat and applied to every turn.
- **Thinking display** — reasoning streams inline as collapsible "Thought for Xs" rows with a live shimmer while running.
- **Folded completed turns** — once a completed reply settles, its thoughts, tools, and intermediate commentary collapse behind one expandable row such as `Worked for 12s · 2 thoughts · 4 tools`, with failed-tool counts and `Continued` segments after steer/anchor breaks. Running, stopped, failed, and interrupted turns stay fully itemized.
- **Tool and permission activity** — shell commands, edits, and approval prompts render as timeline items you can approve or deny.
- **Attachments** — attach UTF-8 text files, or paste, drop, or select images for a model that supports them. Image attachments appear as thumbnails in the composer and in sent, steered, and queued messages; click a thumbnail to open the full preview (arrow keys cycle images, `Esc` closes).
- **Voice input (local)** — dictate into the composer with the microphone button or `Ctrl/Cmd+Shift+D`; transcripts are inserted into the draft for review, or pressing **Send** / **Enter** while dictating stops recording and sends automatically once the transcript lands. Audio and transcripts stay on this computer. In **Settings → Voice**, enable dictation, pick a model (Parakeet Unified English 0.6B by default, Canary 180M Flash, or Nemotron Streaming 3.5 0.6B), and download it once from Hugging Face with verified progress and cancel. Recordings are capped at 5 minutes; `Esc` cancels an active recording or pending send.
- **Folder projects** — folders you open are saved as projects, and each chat belongs to one project. Existing chats are grouped into projects by folder automatically. Project operations are available to the desktop backend and preload API.
- **Resume after reopen** — if GolemCode closes while turns are still running, reopening GolemCode continues every interrupted thread and spawned agent in its own saved OpenCode session with a continuation prompt (up to three automatic attempts per turn; `Stop` cancels pending or active auto-resume). Pressing Stop cancels the automatic resume.
- **Project sidebar** — the left sidebar lists projects and their chats. A search bar sits at the top of the sidebar and searches chat titles, project names, and message text within the current project scope; use arrow keys and Enter to open a result, review recent searches when the field is focused, and press Escape or clear to return to the project list. Add a project from a local folder, start a new chat in any project, switch between projects/chats, delete projects (the folder on disk is untouched), rename, regenerate the title of, or delete chats (the regenerate-title button sits beside Rename and stays available while a chat is working), collapse folders, resize or hide the sidebar (`Ctrl/Cmd+B`), and use the project scope menu to view all, one, or Shift-click multiple projects. A chat title also regenerates from the conversation after a completed reply gives enough context, using that chat's own model; manual renames are preserved, and pending rows show `Regenerating title`. Drag projects or chats to rearrange them in the sidebar; the order is saved on this device, and sessions keep their place while running or finishing in both the sidebar and workspace overview. New projects and chats appear at the top when created; only drag-to-reorder changes existing order. Unsent drafts stay per project during the session. Each chat keeps its own model, effort, and permission mode. Chat rows show a solid green dot on the left when idle, or a rotating dashed green ring with no center dot and a live `Working` timer while that chat runs in the background, plus the chat's created age beneath the title. Agent rows in the right panel use the same solid green dot when idle and rotating dashed green ring while running.
- **Spawned agents** — start a child agent session in the same project from the composer's agent toggle (click the Bot button beside the mic, then type or dictate a task with optional attachments and send) or with `/spawn <query>`. While agent mode is on, the composer routes typed/mic input and attachments to a new agent until toggled off; slash commands and questions still take precedence, and the mode resets when you switch threads or open an agent. Agents run in parallel with the parent and with each other; switching chats, projects, or agent views never pauses background work. Idle parents fork the full OpenCode session history; spawning while the parent is still generating starts immediately with a snapshot of the parent's current request, visible partial reply, and tool progress so far. Agents inherit the parent's model, effort, and permission mode (editable in the agent view), stay available for follow-ups, and appear in the **Agents** list in the right panel. Click an agent to switch the main view to its transcript and composer; use the back bar to return to the thread. Stop or remove individual agents from the panel. Running agents also offer **Take over**, which hard-stops the agent (holding its queued follow-ups) and starts a main-thread turn with the agent's full stored context while leaving the agent row as Stopped; finished agents offer **Hand off**, which refers their context/result to the main thread without stopping or deleting them. If the main thread is busy, handoff/takeover queues until the main thread and its queued messages are idle; agents are never deleted automatically.
- **Right panel** — toggle the right panel from the titlebar thread-details icon; it sits beside the chat column as a rounded floating card matching the composer. It shows the thread title (with a regenerate-title icon) above a **Summary** section and the **Agents** list: a short thread summary generated in a temporary session using the thread's own model, refreshed automatically on completed turns 1–5 and then after a full minute of thread idle on later activity; manual refresh resets the idle countdown and is available from the regenerate button. Summaries persist with the chat and open the panel automatically when an agent is spawned from `/spawn` or the composer agent toggle.
- **MCP foundation** — GolemCode runs a loopback MCP server with a per-conversation scoped credential and registers it with OpenCode before a turn. It exposes the root-scoped `regenerate_summary` and `regenerate_title` tools; its scoped tool registry is the foundation for future tools.
- **Usage** — open **Usage** directly below **Settings** in the sidebar footer to see 7/30/90-day OpenCode token usage and API-equivalent cost estimates, with a daily chart, token totals, cache savings, and a per-model or per-day breakdown. Reads OpenCode's local data read-only; no credentials or transcript text are shown, and no new keyboard shortcut is added.
- **Conversation minimap** — appears when a chat has at least two turns, with hover previews and keyboard navigation.

Enter sends a message and Shift+Enter adds a line. `Ctrl+N` starts a new chat in the current project. Toggle the **workspace overview** from the titlebar (or `Ctrl/Cmd+Shift+G`) to see the current project as an org-chart board: the project node at the top, live read-only previews of its threads below with wrapped thread titles, and a **New thread** composer that starts a thread directly from the board (dictation can be stopped and sent automatically from it too). Cards show what each thread is currently doing, have an **Update node** action that regenerates the title and summary together in one request, and a footer with the thread tree's completed file changes (for example `3 files changed +42 -17`, or `No file changes`) plus a message icon that opens a compact composer to send a follow-up to that thread from the overview (busy threads queue; text only). Double-clicking a node's summary area (or pressing Enter/Space when focused) regenerates only the summary with a shimmer then blur reveal; click a card to enter its session, and toggle back to return to the overview.

Open **Settings** from the bottom of the sidebar. Use the left nav to switch sections:

- **General** — background compaction (when supported by OpenCode), whether messages sent during a running turn steer it or queue behind it, and **Agent Poke** / **Auto-start** for finished background agents. Agent Poke injects a short summary from a finished agent into the main thread and auto-starts a main-thread turn (rendered as an `Agent poke` divider without the agent title, not a user bubble, with a markdown summary note of what the agent did directly below it); with Auto-start off, the finished agent shows `Done` and shimmers in the Agents card every 5 seconds until opened, handed off, removed, or given a new turn. Turning Agent Poke off also turns off its Auto-start sub-toggle and disables automatic injection and shimmer while manual Take over / Hand off still works.
- **Voice** — local dictation on this computer: turn it on, choose a speech model, download it once, and review the `Ctrl/Cmd+Shift+D` shortcut. No cloud service or API key is used; speech models are stored under the app's user data folder and microphone permission is required the first time you record.
- **About** — GolemCode, Electron, and connected OpenCode versions.

Press `Esc`, click the backdrop, or use the close button to dismiss Settings. While Settings is open, `Tab` and `Shift+Tab` stay inside the dialog, and closing returns focus to the sidebar Settings item.

Type `/` to open the command menu. `Ctrl+/` or `Cmd+/` opens it while a reply is running.

| Command          | Action                                                                               |
| ---------------- | ------------------------------------------------------------------------------------ |
| `/model`         | Open the provider, model, and effort picker.                                         |
| `/clear`         | Start a fresh chat in the current project and keep the previous chat in the sidebar. |
| `/stop`          | Interrupt the current reply or context compaction.                                   |
| `/compact`       | Compact the current OpenCode session and keep the visible transcript.                |
| `/spawn <query>` | Spawn a child agent session from the current thread (root threads only).             |

OpenCode 2.3.1 and later can prepare automatic compaction summaries in the background. GolemCode follows OpenCode’s configuration by default. Choose **Background compaction** under **Settings → General** to turn this off the next time GolemCode starts OpenCode. The switch controls background preparation. OpenCode’s own `compaction.auto` setting controls automatic compaction.

### Usage

Open **Usage** directly below **Settings** in the sidebar footer. The modal reads OpenCode's local `opencode*.db` and legacy message files read-only (never transcripts or credentials), counts forked session copies once, and shows usage for the last 7, 30, or 90 days. Switch between **Cost** and **Tokens**, toggle **Model** or **Day** in the breakdown, and use refresh to rescan OpenCode's files.

Costs use OpenCode-reported cost when present; otherwise they are API-equivalent estimates from a cached LiteLLM rate table stored at `<userData>/usage-rates.json` (refreshed every 24 hours, with the previous copy used if offline). Models without a known rate are labeled `Unpriced` instead of `$0.00`. The chart, totals, and token-type share bar update with the selected period and metric. Press `Esc`, click the backdrop, or use the close button to return focus to the sidebar Usage button.

### Steer and queue while a turn is running

The composer stays editable while a turn runs. With **Follow-ups** set to **Steer** (the default), `Enter` sends your message into the active OpenCode turn; the message appears in the thread with a **Steer** marker (`Steer · waiting to be read` until OpenCode delivers it). Use `Ctrl+Enter` (`Cmd+Enter` on macOS) to queue instead. Set **Follow-ups** to **Queue** in **Settings → General** to make queueing the default and the shortcut steer. During compaction, messages always queue and start after compaction finishes.

Queued messages appear above the composer with **Send now** (promotes to a steer while a turn is active, or starts the turn when idle), **Edit** (loads the message into the composer), **Remove**, and **Move up / Move down** controls. Queued messages persist in SQLite and start automatically after the active turn unless the queue is paused. Pressing **Stop** pauses the queue; use **Resume** (Send now) or send a new message to continue. A new message sent while idle clears the pause and drains the remaining queue after it finishes.

## Project structure

All application source lives under `src/`:

```text
src/
  main/       Electron main process — app lifecycle, windows, IPC, preload, launch/dev scripts, shell helpers
  engine/     Node-side backend engine
    chat/     Chat controller plus agents, queue, turn events, compaction, recovery, projects and permissions
    mcp/      Loopback MCP server, per-conversation credentials, and scoped tool registry
    providers/
      opencode/ OpenCode adapter — process/HTTP client, model catalog, SSE event parsing
    storage/  SQLite store, schema migrations and row encoding
    projects/ Workspace path normalization and project title helpers
  renderer/   React renderer — App controller, components (including components/sidebar), hooks, pure UI helpers and split stylesheets
test/         Node test suite
```

The old `desktop/` folder was removed; the Electron entry point is `src/main/index.mjs` and the Vite renderer entry is `src/renderer/index.html`.

## Storage

Chat history is stored in SQLite at `<userData>/chats.db` (`~/.config/GolemCode/chats.db` on Linux). Schema migrations run automatically; existing chats are grouped into folder projects. Sent image bytes are stored in SQLite (`media`) and loaded on demand for thumbnails and previews, so snapshots stay small. An existing `chats.json` is imported automatically once and renamed `chats.json.imported`; SQLite WAL files (`chats.db-wal`, `chats.db-shm`) may appear alongside the database. Voice preferences live in `<userData>/voice.json` and downloaded speech models under `<userData>/speech-models`.

Run `npm test` for the protocol and record tests and `npm run build` to build the renderer.
