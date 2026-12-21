<div align="center">

# GolemCode

**A quiet, pure-black desktop home for the OpenCode 2 coding harness.**

![Electron](https://img.shields.io/badge/Electron-45-111111?style=for-the-badge&logo=electron&logoColor=9FEAF9)
![React](https://img.shields.io/badge/React-19-111111?style=for-the-badge&logo=react&logoColor=61DAFB)
![OpenCode](https://img.shields.io/badge/OpenCode-2-111111?style=for-the-badge)
![Node](https://img.shields.io/badge/Node-24%2B-111111?style=for-the-badge&logo=node.js&logoColor=5FA04E)

[Quick start](#quick-start) · [Features](#features) · [Screenshots](#screenshots) · [Development](#development)

</div>

<p align="center">
  <img src="assets/readme/hero.svg" alt="GolemCode desktop app" width="100%" />
</p>

GolemCode brings projects, threads, parallel agents, and local voice into one focused desktop window. It uses your existing OpenCode providers and sign-in, including OpenCode Go.

## Quick start

**Requirements:** Node.js 24 or later and OpenCode 2.

```sh
npm ci
npm start
```

For renderer hot reload, run `npm run dev` instead.

GolemCode looks for OpenCode in `~/.opencode/bin` and `PATH`. Set `GOLEMCODE_OPENCODE_BIN` to use a specific executable. If the model list is empty, run `opencode`, connect a provider with `/connect`, then refresh in GolemCode.

## Features

- **Projects and threads** — folder projects, searchable sidebar, and per-chat model, effort, and permission mode.
- **Parallel agents** — spawn helpers in the same project, follow live transcripts, then take over or hand off. Root threads also expose GolemCode MCP tools (`spawn_agent`, `agent_status`, `agent_cancel`) so a model can start, inspect, and cancel app-owned sub-agents with inherited context, optional model override, and completion wakes.
- **Workspace overview** — live cards for every thread with summaries, status, file changes, a project quick composer, and a footer message icon on each node to send a follow-up to that thread (busy threads queue). The header action **Update node** regenerates the node's title and summary together in one request, while double-clicking a summary area (or Enter/Space when focused) regenerates only the summary with a shimmer then blur reveal.
- **Steer or queue** — send follow-ups into a running turn or line them up behind it.
- **Local voice** — on-device dictation with a floating waveform pill; audio never leaves your computer.
- **Usage and cost** — 7/30/90-day token totals, estimated cost, charts, and breakdowns from local OpenCode data.
- **Polished core** — streamed thinking, tool approvals, inline diffs, image attachments, folded turns, minimap, and crash recovery.

## Screenshots

> Replace the placeholder files in `assets/readme/` with real captures.

|                                Workspace overview                                 |                             Parallel agents                              |
| :-------------------------------------------------------------------------------: | :----------------------------------------------------------------------: |
| [![Workspace overview](assets/readme/workspace.svg)](assets/readme/workspace.svg) | [![Parallel agents](assets/readme/agents.svg)](assets/readme/agents.svg) |
|                            _Every thread at a glance._                            |                  _Child agents beside the main thread._                  |

|                            Local voice input                             |                            Usage and cost                             |
| :----------------------------------------------------------------------: | :-------------------------------------------------------------------: |
| [![Local voice input](assets/readme/voice.svg)](assets/readme/voice.svg) | [![Usage and cost](assets/readme/usage.svg)](assets/readme/usage.svg) |
|                          _On-device dictation._                          |                        _Local OpenCode usage._                        |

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
