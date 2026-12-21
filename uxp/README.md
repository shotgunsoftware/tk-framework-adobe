# Flow Production Tracking UXP plugin

The UXP plugin that connects Photoshop to the Toolkit engine. It replaces the CEP
extension in `cep/` for Photoshop; the CEP extension stays for other engines.

> **Work in progress.** The plugin connects to the engine, and the context
> follows the active document, but the panel doesn't show the context or run
> commands yet. Don't use it in production.

Plain JavaScript (CommonJS modules), no bundler:

| File | Purpose |
| --- | --- |
| `manifest.json` | Plugin id, version, host and permissions. |
| `index.html` | The panel. |
| `main.js` | Panel logic: reads the launcher's port and token, connects, shows status and log messages. |
| `connection.js` | WebSocket and JSON-RPC client. |
| `handlers.js` | The handlers the engine calls, and the queue modal handlers run in. |
| `photoshop.js` | Host info, documents, and the watcher that reports active document changes. |
| `extendscript.js` | Runs ExtendScript through batchPlay, including `$.getenv` and `$.setenv`. |
| `protocol.js` | Constants shared with the Python bridge. |
| `PROTOCOL.md` | The protocol between the plugin and the engine. |
| `test/` | Unit tests, run in Node.js with fake `photoshop` and `uxp` modules. Not packaged. |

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
3. Open the panel from Photoshop's **Plugins** menu. It shows **Connected** and
   the engine's log messages.

The plugin loads only when its panel opens. A panel left open when Photoshop
quits reopens, and connects, at the next start-up.

If Photoshop wasn't started by Toolkit, the panel says so and doesn't connect.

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
  `tk-photoshopcc-uxp-process.log` in the same folder.
- `SHOTGUN_ADOBE_NETWORK_DEBUG=1` logs network traffic in the engine's log.
