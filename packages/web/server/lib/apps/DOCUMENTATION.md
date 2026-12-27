# Standalone PiChamber apps

This host belongs to the web server, not the Pi session daemon. The server discovers trusted local app packages, stores the instance-wide enabled set, and serves named panels and actions. It does not import an app to list or enable it. No session or project directory is required. Existing Pi extensions, bundled plugins, and their session state are unchanged.

## Install and try the fixture

Set `PICHAMBER_APPS_DIR` on the PiChamber **server** to an absolute, operator-controlled directory outside the repo and outside any agent- or project-writable folder. Create a kebab-case subdirectory for each app, with `app.json` and `app.mjs`. Restart after installing or changing code/manifests. Unset the variable to disable discovery. An app starts off; enable it in **Settings → Extensions & Plugins → PiChamber apps**. On desktop each enabled panel has its own entry in the right rail, between the built-in tools and the session-backed plugin and extension panels. On mobile each enabled panel has its own tab after the built-in tabs and opens inline in the right workspace. Right-click or press and hold an icon to hide only that panel; restore it from **Extensions → PiChamber apps**.

For a working example, point the variable at the absolute path to `fixtures/app-directory` beside this document. The counter demo declares separate block and HTML panels sharing one action. Its state is in memory and resets when the server restarts. It is not automatically registered, even in development.

`prototypes/` contains the opt-in Scheduler migration prototype, which is not auto-registered. It is a read-only view over the legacy schedule file and does not execute or edit work; it still needs a durable background runner, safe Pi execution/approval handling, and restart recovery before cutover.

The `fixtures/app-directory/provider-usage/` example is a regular, opt-in PiChamber app (not a Pi extension) and is not auto-registered. It reads OpenCode Go/ChatGPT Codex usage server-side and aggregates local Pi token and call totals by provider and top models, with plan reset countdowns, monthly estimates, and stale last-good values on refresh failure. Treat it as trusted code because it reads the Pi agent auth file and session metadata, although its panel never receives credentials. It refreshes when opened and on manual refresh; V1 does not push app data or provide dynamic rail badges. Test it only against temporary data. Do not point a development server at production data or disable legacy extensions as part of testing.

`@pi-chamber/web/app` provides types for the manifest, default server export, blocks, and frame bridge. No runtime import is required. Manifest example:

```json
{
  "apiVersion": 1,
  "id": "example",
  "title": "Example",
  "panels": [{ "id": "status", "title": "Status", "icon": "puzzle" }]
}
```

`app.mjs` exports `{ panels: { status: { read, actions? } } }` as its default export. `read()` returns `{ kind: 'blocks', blocks, buttons? }` or `{ kind: 'html', html, data? }`. Blocks reuse the PiChamber component vocabulary (markdown, items, sections, and other visual blocks), not session commands. Each button declares `{ label, action, input? }`. Each action defines `validate(input): boolean` and `run(input)`, returning optional JSON. Inputs and outputs are JSON; missing input and a void result are both represented as `null`. Block actions reload the panel on success. HTML uses `window.pichamberApp.data`, `.onData(callback)`, and `await .invoke(name, input?)`, and can use the returned JSON to update its own UI. It has no Pi command or session panel bridge. Action names are local to the panel, and requests to disabled, missing, or undeclared panels/actions fail even if a stale browser still shows them. In-flight server actions are not canceled or rolled back by disablement; the app owns their side effects.

## Boundaries

- `registry.js` validates static manifests and isolates failing apps. The registry is read on first use and held until restart. It accepts at most 40 app directories and caps catalog, panel, and action JSON responses at 256 KiB. Missing configuration is an empty catalog; unavailable configured roots fail distinctly. An unreadable or unsupported manifest does not hide other apps. Imports accept only the fixed local module path, not URLs or query parameters. The operator must trust the app and everyone who can write its directory or dependencies: Node modules run with server privileges and are **not sandboxed**. Do not edit enabled code in place while the server is running.
- `store.js` owns `<PiChamber data dir>/apps/enabled.json`. Writes use the shared cross-process lock and atomic replacement. Missing state means all apps off; corrupt state fails closed and is never silently overwritten. App domain storage is not standardized yet.
- `routes.js` is registered after the common `/api` authentication gate. There is no public token or unauthenticated assets route. Catalog/read/action use `runtimeFetch` across browser, desktop, hosted mobile and Capacitor. Requests and view responses are bounded to 256 KiB. Switching servers aborts the old client's requests and clears its app catalog and selection. Settings changes refresh this shell immediately; other clients refresh on focus, with the server checking enabled state on every action.
- Shared UI (`packages/ui/src/components/apps`) keeps selection at shell scope. Native blocks never dispatch Pi session commands. HTML reuses the existing offline double sandbox from Visuals, with a different message protocol, no link opening from the frame, owned-frame message checks, and a focus, in-frame gesture, and rate gate for actions. Only JSON explicitly sent to the frame is available there. Payloads must not contain secrets. HTML apps supply any CSS and JavaScript inline.
- V1 is an instance-wide, opt-in panel and action API. It does not provide per-project authorization, a scheduler, automatic Pi handoff, app-to-app RPC, remote app installation, or generic app-state storage. App modules can keep their own domain logic without these facilities being part of the host API.
