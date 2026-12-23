# Flow Production Tracking UXP plugin

The UXP plugin that connects Photoshop to the Toolkit engine. It replaces the CEP
extension in `cep/` for Photoshop; the CEP extension stays for other engines.

> **Work in progress.** The plugin connects to the engine, shows its start-up,
> errors and log, and the context, which follows the active document. The
> panel doesn't show or run commands yet. Don't use it in production.

Plain JavaScript (CommonJS modules), no bundler:

| File | Purpose |
| --- | --- |
| `manifest.json` | Plugin id, version, host and permissions. |
| `index.html` | The panel's markup. |
| `css/style.css` | The panel's styles. |
| `main.js` | Wires the panel together: Photoshop, the connection, the views, the log console, links and the flyout menu. |
| `controller.js` | The panel's logic: connects, follows the engine's state, and reads the status file while it can't connect. |
| `views.js` | The panel's states: loading, start-up progress, context, errors and messages. |
| `html.js` | Prepares the context display's HTML: its links open through the panel. |
| `thumbnail.js` | The context thumbnail's image source. |
| `logconsole.js` | The log console, and the parser for the engine process's output. |
| `status.js` | Reads the engine process's status file. |
| `connection.js` | WebSocket and JSON-RPC client. |
| `handlers.js` | The handlers the engine calls, and the queue modal handlers run in. |
| `photoshop.js` | Host info, documents, and the watcher that reports active document changes. |
| `extendscript.js` | Runs ExtendScript through batchPlay, including `$.getenv` and `$.setenv`. |
| `protocol.js` | Constants shared with the Python bridge. |
| `images/` | The logos and default thumbnails the panel shows. |
| `PROTOCOL.md` | The protocol between the plugin and the engine. |
| `test/` | Unit tests, run in Node.js with fake `photoshop` and `uxp` modules and a minimal DOM. Not packaged. |

## Try it

1. Turn on the UXP plugin, either:
   - In the configuration: set `use_uxp_plugin: true` in tk-photoshopcc's
     settings.
   - On one machine: set `SHOTGUN_ADOBE_PHOTOSHOP_UXP=1` in the environment that
     starts the Flow Production Tracking desktop app.

   **Note:** when `SHOTGUN_ADOBE_PHOTOSHOP_UXP` is set, it takes precedence over
   the `use_uxp_plugin` setting. `1` turns the UXP plugin on and `0` turns it
   off, whatever the configuration says. When it isn't set, the setting decides.

   Then launch Photoshop 2025 or later. The launcher starts the engine and passes
   Photoshop the port and token.
2. Load the plugin in Photoshop, either:
   - With the UXP Developer Tool (UDT): **Add Plugin**, pick `uxp/manifest.json`,
     then **Load**. Developer mode must be on in Photoshop's preferences.
   - Or build and install the `.ccx` (below).
3. Open the panel from Photoshop's **Plugins** menu. It shows the engine's
   start-up progress, then the context. The panel's flyout menu has
   **Log console**.

The plugin loads only when its panel opens. A panel left open when Photoshop
quits reopens, and connects, at the next start-up.

If Photoshop wasn't started by Toolkit, the panel says so and doesn't connect.

## The panel

| State | When |
| --- | --- |
| Loading | The panel has opened and is looking for the engine. |
| Start-up progress | The engine is starting: from the status file until it listens, then from the engine. |
| Context loading | The engine has started, or the context is changing. |
| Context | The engine sent the context: the `context_fields_display` hook's HTML beside the thumbnail. Their links open the entity in the browser. |
| Integration disabled | The active document has no known context. |
| Critical error | The engine failed to start (with its traceback), stopped unexpectedly, or didn't start in time (with **Try again**). |
| PySide unavailable | The engine's Python has no PySide. |
| Messages | Photoshop wasn't started from Flow Production Tracking, the engine stopped or rejected the panel, or another panel replaced this one. |

Errors and messages link to the log file and to Autodesk support. Photoshop
asks once before it opens a link or the log file.

The context header shows the hook's HTML as the CEP panel did, with these
differences:

- UXP runs no inline event handlers. Links from the engine's `get_panel_link`
  (an `onclick` that calls `open_external_url`) and plain `<a href="https://...">`
  links get a `data-action` and open through the panel. Any other inline
  handler is removed, and the plugin logs a warning naming it.
- UXP has no `float`, and the rows of the hook's tables are laid out as flex
  rows.
- The thumbnail is a `file:` URL to Toolkit's cache. If it doesn't load, the
  plugin reads the file into a data URL, or shows the default thumbnail.

The log console shows the engine's (`py`) and the plugin's (`js`) messages,
colored by level. It scrolls to the bottom on an error, and while you're at
the bottom. **Copy** copies the whole log: UXP can't select text from code, so
there's no Select All. The plugin's messages also go to the engine's log file.

To see the failure states while developing:

- **Critical error:** break the engine's start-up, for example with a bad app
  location in the configuration's Photoshop environment, or a `raise` in
  `engine.py`'s `pre_app_init`.
- **Stopped unexpectedly:** end the engine's `python` process while the panel
  is connected.
- **Didn't start in time:** end the engine's `python` process, then reload the
  plugin in UDT (or open the panel for the first time since Photoshop started)
  and wait 2 minutes. Closing and reopening the panel doesn't reload the
  plugin.
- **Any status file state, PySide unavailable included:** the panel reads
  `tk-photoshopcc-uxp-status.json` whenever it can't reach the engine. End the
  engine's process, set the file's `state` (keep its `port`), then reload the
  plugin in UDT. Desktop's Python always has PySide, so this is the easy way
  to see that state in Photoshop.

## Build and install

```shell
python dev/build_uxp_plugin.py
```

This writes `uxp/dist/<id>_<version>.ccx`. Install it by double-clicking it, or
with the Unified Plugin Installer Agent (UPIA):

- Windows: `"C:\Program Files\Common Files\Adobe\Adobe Desktop Common\RemoteComponents\UPI\UnifiedPluginInstallerAgent\UnifiedPluginInstallerAgent.exe" /install <file>.ccx`
- macOS: `"/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent" --install <file>.ccx`

Things to know:

- Installing a `.ccx` with the same version as the installed one keeps the old
  files. Bump `version` in `manifest.json` for every build you install.
- UPIA can fail silently and still exit with 0. Check the plugin's version in
  Photoshop's **Plugins** panel.
- UDT's **Reload** doesn't pick up manifest changes. Restart Photoshop.

## Lint and test

```shell
cd uxp
npm ci
npm run lint
npm test
```

The tests use Node.js's built-in test runner (Node.js 20 or later) and need no
other packages.

## Debugging

- Plugin logs go to UDT's **Debug** console.
- The engine logs to `tk-photoshopcc.log` in the Toolkit log folder. Output from
  the engine process before Toolkit logging starts goes to
  `tk-photoshopcc-uxp-process.log` in the same folder, and its state to
  `tk-photoshopcc-uxp-status.json`.
- `SHOTGUN_ADOBE_NETWORK_DEBUG=1` logs network traffic in the engine's log.
