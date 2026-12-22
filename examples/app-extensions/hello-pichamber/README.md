# Hello PiChamber app extension

Minimal working app extension for PiChamber. It registers two right-rail
panels (one using blocks, one using a sandboxed HTML page), three commands
(`greet`, `increment`, `reset`), per-extension storage, and an optional
`agent.js` entry that adds a `hello_ping` tool to PiChamber sessions.

The full agent reference is [`packages/docs/content/docs/app-extensions.mdx`](../../../packages/docs/content/docs/app-extensions.mdx);
types are in [`packages/web/pichamber-app.d.ts`](../../../packages/web/pichamber-app.d.ts).

## Files

| File | Purpose |
| --- | --- |
| `pichamber-app.json` | Manifest: `apiVersion: 1`, id `hello-pichamber`, `server` and `agent` entries |
| `server.js` | ESM server entry exporting `activate(api)` and returning cleanup |
| `agent.js` | Optional Pi extension entry loaded into PiChamber sessions |

## Try it

1. Copy this folder into the server's data-dir extensions folder:

   ```bash
   cp -R examples/app-extensions/hello-pichamber ~/.config/pichamber/extensions/hello-pichamber
   ```

   For a throwaway server, set `PICHAMBER_DATA_DIR=/tmp/pichamber-hello-data` and
   put it under `/tmp/pichamber-hello-data/extensions/hello-pichamber`.

2. Start or restart PiChamber. The extension is discovered but starts disabled.
3. Open **Settings → Extensions & Plugins → App extensions** and turn on
   **Hello PiChamber**. Two rail panels appear: **Hello status** (blocks) and
   **Hello page** (HTML). Clicking a panel's actions or page buttons runs
   `greet`, `increment`, or `reset`.
4. Open a session and ask the model to call `hello_ping`; it returns
   `pong from hello-pichamber`.

Storage lives at `<dataDir>/app-extensions/hello-pichamber/storage.json` and
persists across disable/enable. Disable the extension to remove its panels and
commands; the folder and storage stay on disk.

## Call a command directly

With an authenticated session cookie or bearer token:

```bash
curl -sS -X POST \
  -H 'Content-Type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"args":"hello from curl"}' \
  http://127.0.0.1:3000/api/app-extensions/hello-pichamber/commands/greet
```

Response: `{ "command": "greet", "args": "hello from curl", "result": { "greetings": 1, "last": "hello from curl" } }`.

## Validate

From the repository root:

```bash
node --check examples/app-extensions/hello-pichamber/server.js
node --check examples/app-extensions/hello-pichamber/agent.js
node -e "JSON.parse(require('node:fs').readFileSync('examples/app-extensions/hello-pichamber/pichamber-app.json','utf8'))"
node --input-type=module -e "
  import { readAppExtension } from './packages/web/server/lib/app-extensions/manifest.js';
  console.log(await readAppExtension('$PWD/examples/app-extensions/hello-pichamber'));
"
bun run docs:validate
```
