<p align="center">
  <img src="src/renderer/public/golem-logo.png" alt="" width="88" />
</p>

<h1 align="center">GolemCode</h1>

GolemCode is a desktop coding harness for programmers who want to run their own agent sessions. Inspired by T3 Code, it gives you one workspace to assign work, follow agents as they run, and read the code they change. Each project can be opened as a workspace of split panes so several live threads run side by side, with the full focused thread view kept as a pane maximize mode. Splitting a pane opens the new pane with the same model and reasoning effort as the pane you split from; the sidebar New-thread action still uses your configured default model.

<p align="center">
  <img src="assets/readme/home-rounded.png" alt="GolemCode welcome screen with the What should Golem do? composer and a populated project sidebar" />
</p>

<p align="center">
  <img src="assets/readme/fieldnotes-workspace.gif" alt="Workspace overview, thread details, and agent panel in use" />
</p>

## Quick start

Install Node.js 24 or newer, then set up and authenticate a supported coding provider on your machine.

```sh
npm ci
npm start
```

Select your provider and model in the composer. The Usage view in the sidebar footer shows OpenCode Go and Codex (ChatGPT plan) limits, plus token history and cost estimates for both providers. Codex cost uses standard API rates, which are separate from ChatGPT subscription billing.

## Development

GolemCode uses Electron, React, Vite, and SQLite. Chat history stays in the app’s local SQLite database.

```sh
npm run dev
npm test
npm run lint
```

## Thread workflows

Open **Workflow** in a thread pane or in Thread details. Add Process, Boolean, and Human Review nodes, connect their exits, then save. Use `/workflow-plan <task>` to author a graph with Agentic (plan only), `/workflow-implement <task>` to run the saved graph, or `/workflow-clear` to clear an unlocked graph. The active node lights up as the run progresses. Human Review pauses the run until you approve or stop it.

Thread details shows a compact read-only map of the thread's workflow. Scroll or use the +/− controls to zoom, drag or use the arrow keys to pan, and press **Fit** (or Home) to fit the graph again. The map highlights the current node and the path already visited.

Turn on **Agentic** and save to let the thread's agent create or edit its workflow. The command gives the agent an authoring turn before execution. GolemCode locks the selected graph before dispatching the first node and holds the lock until the run completes or you stop it. A failed or interrupted step can be retried from the modal.
