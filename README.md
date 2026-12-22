<div align="center">

# GolemCode

**A quiet, pure-black desktop home for the OpenCode 2 and Codex coding harnesses.**

![Electron](https://img.shields.io/badge/Electron-45-111111?style=for-the-badge&logo=electron&logoColor=9FEAF9)
![React](https://img.shields.io/badge/React-19-111111?style=for-the-badge&logo=react&logoColor=61DAFB)
![OpenCode](https://img.shields.io/badge/OpenCode-2-111111?style=for-the-badge)
![Node](https://img.shields.io/badge/Node-24%2B-111111?style=for-the-badge&logo=node.js&logoColor=5FA04E)

[Quick start](#quick-start) · [Features](#features) · [Screenshots](#screenshots) · [Development](#development)

</div>

<p align="center">
  <img src="assets/readme/home.png" alt="GolemCode home screen with the prompt, composer, and project sidebar" width="100%" />
</p>

GolemCode brings projects, threads, parallel agents, and local voice into one focused desktop window. It uses your existing OpenCode providers and sign-in, including OpenCode Go, and optionally your Codex CLI ChatGPT subscription.

## Quick start

**Requirements:** Node.js 24 or later and OpenCode 2. Codex CLI is optional — install it and sign in with your ChatGPT subscription using `codex login`.

```sh
npm ci
npm start
```

For renderer hot reload, run `npm run dev` instead.

GolemCode looks for OpenCode in `~/.opencode/bin` and `PATH`. Set `GOLEMCODE_OPENCODE_BIN` to use a specific executable. If the model list is empty, run `opencode`, connect a provider with `/connect`, then refresh in GolemCode.

GolemCode uses the Codex CLI’s own login through `codex app-server`; it never reads your credentials directly. It looks for Codex in `~/.local/bin`, `~/.codex/bin`, `/opt/homebrew/bin`, `/usr/local/bin`, and `PATH`. Set `GOLEMCODE_CODEX_BIN` to use a specific executable. If Codex is not signed in, run `codex login`, then refresh models in GolemCode.

## Features

- **OpenCode and Codex** — run threads on OpenCode 2 or Codex CLI with your ChatGPT subscription. Codex models appear alongside OpenCode models in the model picker with reasoning effort, streaming replies, shell and file-change diffs, approvals, questions, steering, compaction, and thread summaries. Switching a thread from OpenCode to Codex starts a new native Codex session with a handoff summary of the prior context. Usage limits read OpenCode data only.
- **Projects and threads** — folder projects, searchable sidebar, and per-chat model, effort, and permission mode.
- **Inline workspace images** — agents can embed project images (PNG, JPEG, GIF, WebP up to 10 MB) with Markdown image syntax using absolute or relative paths; replies show them inline with a click-to-expand preview.
- **Thread summary and title** — Thread details shows the thread title and summary together under **Summary** with one **Update thread summary** action. Workspace cards and sidebar rows expose the same action. It writes the title from the summary in one model call, with both title and summary shimmering while updating and blur-fading in when refreshed. The first summary generates automatically after the first completed reply; after that, completed turns and agent activity refresh it only after 60 seconds of thread-tree idle, or you can update it manually. Automatic refreshes preserve manually renamed titles. Root threads also expose the `update_thread_summary` MCP tool.
- **Parallel agents** — spawn helpers in the same project, follow live transcripts, then take over or hand off. Root threads also expose GolemCode MCP tools (`spawn_agent`, `agent_status`, `agent_cancel`, `agent_remove`) so a model can start, inspect, stop, and delete app-owned sub-agents with inherited context, optional model override, and completion wakes.
- **Workspace overview** — live cards for every thread with scrollable summaries, status, file changes, a project quick composer, and a footer message icon on each node to send a follow-up to that thread (steers a busy thread, voice input included). Clicking a node's file-change summary opens a grouped diff modal with changes from the thread and its sub-agents. The header action **Update thread summary** (also the empty-summary button) regenerates the title and summary together in one request; both shimmer while updating and blur-fade in when refreshed.
- **Code viewer** — titlebar code toggle opens a read-only Sublime-style viewer in the main pane for the current project (mutually exclusive with Workspace overview; the left sidebar and Thread details stay available). Includes a collapsible file explorer, tabs, CodeMirror syntax highlighting, search (`Ctrl/Cmd+F`), text selection/copy, and `edit`/`write` diff paths that open at the first changed line. Files over 2 MB and binaries open as notices; tabs are per-project in memory for the session; no editing or file creation yet.
- **Steer or queue** — send follow-ups into a running turn or line them up behind it.
- **Local voice** — on-device dictation with a floating waveform pill; audio never leaves your computer.
- **Usage** — **Limits** is the default view, showing OpenCode Go rolling session, weekly, and monthly quotas with reset countdowns; switch to **Cost** or **Tokens** for 7/30/90-day totals, estimated cost, charts, and breakdowns from local OpenCode data.
- **Polished core** — streamed thinking, tool approvals, inline diffs, image attachments, folded turns, minimap, and crash recovery.

## Screenshots

<p align="center">
  <img src="assets/readme/workspace.png" alt="GolemCode workspace overview with live thread cards, status, and file changes" width="100%" />
</p>

<p align="center">
  <em>Workspace overview — every thread at a glance with live status, summaries, and file changes.</em>
</p>

## Development

GolemCode is built with Electron, React, Vite, and SQLite.

```sh
npm run dev      # run with renderer hot reload
npm start        # build renderer and launch
npm test         # run the Node test suite
npm run lint     # lint the codebase
npm run build    # build the renderer
```

Chat history lives in local SQLite under the app's user data folder. Voice preferences and models stay on this machine too.
