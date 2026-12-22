# GolemCode

A desktop workspace for coding with OpenCode 2 and Codex CLI. Keep a project's conversations together, follow parallel agents, and read the code they worked on in the same window.

[Run GolemCode](#quick-start) · [Watch the walkthrough](#fieldnotes-demo)

![GolemCode home screen with the Fieldnotes project and a new thread composer](assets/readme/home.png)

## Fieldnotes demo

Fieldnotes is a sample dashboard for comparing neighborhood walkability surveys. The demo opens its project overview, then follows the dashboard thread to see the scoring and research agents beside the conversation.

![GolemCode walkthrough from the composer to the Fieldnotes overview and thread details](assets/readme/fieldnotes-workspace.gif)

[Workspace screenshot](assets/readme/workspace.png) · [Thread and agents screenshot](assets/readme/thread.png)

Open `score.mjs` in GolemCode to inspect the calculation without leaving the project.

![GolemCode walkthrough from the dashboard thread to score.mjs in the read-only code viewer](assets/readme/fieldnotes-code.gif)

[Code viewer screenshot](assets/readme/code.png)

## Quick start

Install Node.js 24+ and OpenCode 2. To use Codex, install the Codex CLI and run `codex login`.

```sh
npm ci
npm start
```

If the OpenCode model list is empty, run `opencode`, connect a provider with `/connect`, then refresh models in GolemCode.

## Development

GolemCode uses Electron, React, Vite, and SQLite. Chat history stays in the app’s local SQLite database.

```sh
npm run dev
npm test
npm run lint
```
