<img src="src/renderer/public/golem-logo.png" alt="" width="88" />

# GolemCode

GolemCode is a desktop coding harness for programmers who want to run their own agent sessions. Inspired by T3 Code, it gives you one workspace to assign work, follow agents as they run, and read the code they change.

[Run GolemCode](#quick-start) · [Watch the walkthrough](#fieldnotes-demo)

![GolemCode home screen with the Fieldnotes project and a new thread composer](assets/readme/home.png)

## How you work in GolemCode

- **Give each agent a job.** Keep implementing in your main thread while one agent reads the tests and another traces a dependency. Spawn them yourself, follow their progress, and take over when you want to dig in.
- **Pick up a thread without rereading it.** Scan the workspace overview to see which threads are active, then open a thread’s summary and agent activity to get back up to speed.
- **Review the actual changes.** Open per-file diffs from the workspace or read a source file in the built-in code viewer with the conversation close at hand.
- **Bring your own provider.** Connect a supported provider and choose your model in the composer.

## Fieldnotes demo

Fieldnotes is a sample dashboard for comparing neighborhood walkability surveys. The demo opens its project overview, then follows the dashboard thread to see the scoring and research agents beside the conversation.

![GolemCode walkthrough from the composer to the Fieldnotes overview and thread details](assets/readme/fieldnotes-workspace.gif)

[Workspace screenshot](assets/readme/workspace.png) · [Thread and agents screenshot](assets/readme/thread.png)

Open `score.mjs` in GolemCode to inspect the calculation without leaving the project.

![GolemCode walkthrough from the dashboard thread to score.mjs in the read-only code viewer](assets/readme/fieldnotes-code.gif)

[Code viewer screenshot](assets/readme/code.png)

## Quick start

Install Node.js 24 or newer, then set up and authenticate a supported coding provider on your machine.

```sh
npm ci
npm start
```

Select your provider and model in the composer.

## Development

GolemCode uses Electron, React, Vite, and SQLite. Chat history stays in the app’s local SQLite database.

```sh
npm run dev
npm test
npm run lint
```
