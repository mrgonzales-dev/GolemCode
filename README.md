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
- **Permission modes** — Supervised (asks before commands and edits), Auto-accept edits (edits apply freely, shell still asks), and Full access (approves everything and never asks the model questions). Stored per chat and applied to every turn.
- **Thinking display** — reasoning streams inline as collapsible "Thought for Xs" rows with a live shimmer while running.
- **Tool and permission activity** — shell commands, edits, and approval prompts render as timeline items you can approve or deny.
- **Attachments** — attach UTF-8 text files, or paste, drop, or select images for a model that supports them.
- **Chat history** — click **GOLEM CODE** to change the workspace, start a new chat, or reopen a previous conversation. Each chat keeps its own workspace, model, effort, and permission mode.
- **Conversation minimap** — appears when a chat has at least two turns, with hover previews and keyboard navigation.

Enter sends a message and Shift+Enter adds a line. `Ctrl+N` starts a new chat.

## Storage

Chat history is stored in SQLite at `<userData>/chats.db` (`~/.config/GolemCode/chats.db` on Linux). An existing `chats.json` is imported automatically once and renamed `chats.json.imported`; SQLite WAL files (`chats.db-wal`, `chats.db-shm`) may appear alongside the database.

Run `npm test` for the protocol and record tests and `npm run build` to build the renderer.
