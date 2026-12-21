# GolemCode

A desktop chat for the OpenCode 2 coding harness. GolemCode uses your existing OpenCode providers and sign-in, including OpenCode Go.

## Run locally

Install Node.js 22.12 or later and OpenCode 2, then run:

```sh
npm ci
npm start
```

GolemCode checks `~/.opencode/bin` and `PATH` for OpenCode. Set `GOLEMCODE_OPENCODE_BIN` to use a specific executable. If the model list is empty, run `opencode`, use `/connect`, then refresh in GolemCode.

Click **GOLEM CODE** to change the workspace, start a new chat, or open a previous conversation. Enter sends a message and Shift+Enter adds a line. Attach UTF-8 text files or paste, drop, or select images for a model that supports them. The conversation minimap appears when there are at least two turns.

Run `npm test` for the protocol and record tests and `npm run build` to build the renderer.
