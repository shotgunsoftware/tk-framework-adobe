# UXP plugin protocol

How the UXP plugin and the Python engine talk to each other. The protocol is
host-agnostic: nothing here is specific to Photoshop, so other Adobe engines can
reuse it.

Implementations:

- Python: `python/tk_framework_adobe/uxp/protocol.py` (messages and handshake),
  `server.py` (transport) and `bridge.py` (engine API).
- JavaScript: `uxp/protocol.js` (constants), `uxp/connection.js` (transport),
  `uxp/handlers.js` (the handlers and their queue) and `uxp/photoshop.js`
  (documents and document events).

Keep the three in sync with this document.

## Transport

- Raw WebSocket (RFC 6455), no socket.io. The engine is the server, listening on
  the loopback interface (`127.0.0.1` and `::1`); the plugin is the client and
  connects to `ws://localhost:<port>`.
- One JSON object per text frame. Binary frames are ignored.
- The manifest declares network domains `"all"`. UXP accepts a
  `ws://localhost:*` wildcard but then blocks the connection.

## Launch

UXP can't start processes or read environment variables, so the launcher does
both:

1. It picks a free port and a random token (32 hex characters).
2. It starts the engine in its own Python process, with the port and token in its
   environment.
3. It launches the host application with the same variables in its environment.
4. When its panel opens, the plugin reads the variables with ExtendScript
   `$.getenv`, run through batchPlay (`AdobeScriptAutomation Scripts`), and
   connects.

| Variable | Value |
| --- | --- |
| `SHOTGUN_ADOBE_UXP_PORT` | The engine's port. |
| `SHOTGUN_ADOBE_UXP_TOKEN` | The token the plugin sends in its handshake. |
| `SHOTGUN_ADOBE_UXP_STATUS_FILE` | The engine process's status file. See Start-up and failures. |

If the port and token aren't set, the host application wasn't started by
Toolkit and the plugin doesn't connect.

## Start-up and failures

The engine starts before the host application, but it only listens once its
apps start loading, and it can fail before that. So the plugin learns the
engine's state in two ways:

- **While it can't connect**, from the status file. The plugin tries to
  connect every second; after each failed try, it reads the file.
- **Once connected**, from the engine: the plugin sends `get_state` after each
  handshake, and the engine sends `set_state` when its state changes. The
  engine's server thread answers `get_state`, so it's answered while the
  engine's main thread is still loading apps.

### Status file

A JSON object, written by the launcher before it starts the engine process,
then by the engine process (`tk_framework_adobe_utils/uxp/bootstrap.py`). It's
replaced as a whole, never written in place.

| Field | Type | Description |
| --- | --- | --- |
| `port` | integer | The engine's port. The plugin ignores a file for another port, for example an earlier launch's. |
| `state` | string | `starting`, `error`, `pyside_unavailable` or `stopped`. |
| `progress` | number or null | `starting`: from 0 to 1. |
| `message` | string or null | What's happening, or the error. |
| `stack` | string or null | `error`: the traceback. |
| `log_file` | string or null | Toolkit's log file, once Toolkit logging has started. |
| `process_log` | string or null | The engine process's output, which has everything logged before Toolkit logging started. |
| `python` | string or null | The Python interpreter the engine runs with. |

Rules:

- `error`, `pyside_unavailable` and `stopped` are final: the engine process
  has exited or is exiting, and the plugin stops trying to connect.
- If the plugin can't connect, and the file hasn't changed, for 120 s, it says
  the engine didn't start in time and offers to try again. It keeps trying
  every 5 s meanwhile, in case the engine is only slow.
- If the connection closes, the plugin reads the file: a final state is shown
  as such. Otherwise close code 1001 means the engine shut down, and any other
  code that it stopped unexpectedly.
- If the plugin never connected, it shows the end of `process_log` in its log
  console, since the engine's messages are nowhere else.

### Engine state

`get_state`'s result, and `set_state`'s params:

| Field | Type | Description |
| --- | --- | --- |
| `state` | string | `starting` or `ready`. |
| `progress` | number or null | `starting`: from 0 to 1. |
| `message` | string or null | `starting`: what the engine is doing, for example `Loading apps…`. |
| `log_file` | string or null | Toolkit's log file. |

Once the engine is `ready`, the panel shows the context the engine sends. An
engine that answers `get_state` with `method_not_found` is taken as `ready`.

## Handshake

The plugin's first message must be a `handshake` request. The engine replies with
a result, or with an error followed by a close.

Request params:

| Field | Type | Description |
| --- | --- | --- |
| `token` | string | The token from `SHOTGUN_ADOBE_UXP_TOKEN`. |
| `protocol_versions` | array of integers | The protocol versions the plugin supports. |
| `host.app` | string | Host application code, for example `PHSP`. |
| `host.name` | string | Host application name, for example `Photoshop`. |
| `host.version` | string | Host application version, for example `27.1.0`. |
| `plugin.version` | string | The plugin's version, from its manifest. |

Result:

| Field | Type | Description |
| --- | --- | --- |
| `protocol_version` | integer | The agreed version: the newest one both sides support. |
| `engine.name` | string | For example `tk-photoshopcc`. |
| `engine.version` | string | The engine's version. |
| `framework.version` | string | tk-framework-adobe's version. |

Example:

```json
{"jsonrpc": "2.0", "id": 1, "method": "handshake", "params": {
  "token": "4f1c…", "protocol_versions": [1],
  "host": {"app": "PHSP", "name": "Photoshop", "version": "27.1.0"},
  "plugin": {"version": "0.1.0"}}}

{"jsonrpc": "2.0", "id": 1, "result": {"protocol_version": 1,
  "engine": {"name": "tk-photoshopcc", "version": "v1.13.0"},
  "framework": {"version": "v1.3.0"}}}
```

Rules:

- A wrong or missing token gets an `invalid_token` error and close code 4001.
- No common protocol version gets `unsupported_protocol` and close code 4002.
- Any other first message, or none within 10 s, gets `handshake_required` and
  close code 4003.
- Both sides ignore fields they don't know. New fields are how the protocol grows
  without a version change.
- Versioning: the plugin is installed once per user, while frameworks are per
  configuration. So the plugin supports the current and the previous protocol
  version, and installing never downgrades it.
- One plugin connection per engine. A new connection that completes its handshake
  replaces the current one, which is closed with code 4004.

Reserved for later:

- Reconnecting after a panel reload, an engine restart or a crash.
- Connecting when the host application wasn't started by Toolkit (no port or
  token).

## Messages

JSON-RPC 2.0 in both directions. Batches aren't used.

- Requests (`id`, `method`, `params`): either side calls the other. The engine
  calls handlers in the plugin; the plugin calls the engine.
- Responses (`id`, `result` or `error`).
- Notifications (no `id`): one-way pushes such as log lines.

`params` is always an object when present.

### Errors

Error objects carry an integer `code`, a `message` that Python raises as is and
that the plugin can show to users, and the error's name in `data.name`.

| Code | Name | Meaning |
| --- | --- | --- |
| -32700 | `parse_error` | The frame isn't valid JSON. |
| -32600 | `invalid_request` | Not a valid JSON-RPC 2.0 message. |
| -32601 | `method_not_found` | No handler for this method. |
| -32602 | `invalid_params` | The params are wrong for this method. |
| -32603 | `internal_error` | The handler failed. |
| 1001 | `invalid_token` | The handshake's token is wrong. |
| 1002 | `unsupported_protocol` | No common protocol version. |
| 1003 | `handshake_required` | The first message wasn't a handshake. |
| 1100 | `photoshop_busy` | The host stayed in a modal state, for example with a dialog open. |
| 1101 | `cancelled` | The user cancelled the operation from the host's progress bar. |
| 1200 | `document_not_found` | No open document has the given id. |

Code 1004 (`not_connected`) is used inside the Python bridge for requests that
fail because the plugin isn't connected. It's never sent.

### Close codes

| Code | Meaning |
| --- | --- |
| 1001 | The engine is shutting down. |
| 4001 | Invalid token. |
| 4002 | Unsupported protocol version. |
| 4003 | No valid handshake. |
| 4004 | Replaced by a new connection. |

## Keepalive and timeouts

- The engine sends WebSocket ping frames every 10 s. UXP answers them outside
  plugin JS, so pongs keep coming while plugin JS or the host is blocked by a long
  native call. There's no ping at the JSON-RPC level.
- The engine treats the plugin as gone after 30 s without a pong or any other
  message, or at once when the socket closes.
- Every engine request has a timeout, measured with a monotonic clock: 30 s by
  default. A closed socket fails every pending request at once. Planned: handlers
  that save, export or place files set their own timeout, and it includes time
  spent in the plugin's queue.
- The plugin never drops the connection for a slow engine. After 10 s without a
  reply it shows that the engine is busy.
- The engine's server runs in its own thread, so pings and replies are handled
  while the engine's main thread is busy. The engine never processes Qt events
  while it waits for a reply.

Settings, in seconds, read by the engine from its environment:

| Variable | Default |
| --- | --- |
| `SHOTGUN_ADOBE_UXP_PING_INTERVAL` | 10 |
| `SHOTGUN_ADOBE_UXP_PING_TIMEOUT` | 30 |
| `SHOTGUN_ADOBE_UXP_REQUEST_TIMEOUT` | 30 |

Open question: should the plugin tell the engine when a queued request starts, so
that the request's timeout starts then? Decide when the first long handlers are
added.

## Modal scopes and queueing

- Handlers that change the host are modal. The plugin runs them through one
  queue, one at a time and in the order they arrived, each in a single
  `executeAsModal` scope. The host doesn't do this for us: one plugin's
  `executeAsModal` calls run at the same time, interleaving at each `await`.
- Read-only handlers and notifications skip the queue.
- With a native dialog open or text being edited, `executeAsModal` throws
  "host is in a modal state" (number 9) at once. The plugin retries every 0.5 s
  for up to 2 s, then replies `photoshop_busy` with the message "Photoshop is
  busy. Close any open dialog or finish editing text, then try again."
- A cancel from the host's progress bar rejects with "user cancelled" (number
  2); the plugin replies `cancelled`. Long handlers await between steps so
  cancel can take effect.
- `batchPlay` doesn't throw when a command fails: it returns an error
  descriptor. The plugin replies `cancelled` if its result is -128 (the user
  cancelled), and `internal_error` with its message otherwise.
- Any other failure gets `internal_error` with the failure's message.
- Handlers never run long synchronous loops: a busy loop blocks every reply and
  timer in the plugin.
- A handler's ExtendScript runs in the handler's modal scope, not in a scope of
  its own.

## Methods

### Plugin to engine

| Method | Kind | Params | Description |
| --- | --- | --- | --- |
| `handshake` | Request | See above. | Must be the first message. |
| `get_state` | Request | None | The engine's state. See Engine state. |
| `log` | Notification | `level`, `message` | Writes a plugin message to the engine's log file, if the file's level lets it through. Levels: `debug`, `info`, `warn`, `error`. Messages logged before the plugin connects (up to 200) are sent after the handshake. |
| `active_document_changed` | Notification | `document`, `event` | The active document, or its path, changed. See Documents. |

### Engine to plugin

Requests, answered by the plugin's handlers:

| Method | Modal | Params | Result |
| --- | --- | --- | --- |
| `get_host_info` | No | None | `app` (for example `PHSP`), `name` (for example `Photoshop`) and `version` (for example `27.1.0`). |
| `get_active_document` | No | None | The active document, or null if none is open. |
| `list_documents` | No | None | `documents`: every open document, in the host's order. |
| `set_active_document` | Yes | `id` | Makes the document active and returns it. Errors: `invalid_params` without an integer id, `document_not_found`. |
| `set_environment` | Yes | `variables`: names and string values | Sets them in the host's environment with ExtendScript `$.setenv`; the result is null. Processes the host starts afterwards inherit them. |

Notifications. The payload of `set_commands` is provisional until the panel
shows the commands.

| Method | Params | Description |
| --- | --- | --- |
| `set_state` | See Engine state. | The engine's state changed. |
| `log_message` | `level`, `message` | A message for the panel's log console. A multi-line message, like a traceback, keeps its level on every line. |
| `set_log_file_path` | `path` | The engine's log file, to point users to. |
| `suppress_document_events` | `suppressed` | Starts or stops leaving out document changes. See Documents. |
| `context_about_to_change` | None | The context is about to change. |
| `set_context_display` | `html` | The context header's HTML, from the `context_fields_display` hook, or the error text when the engine couldn't query the context. Links use the CEP panel's `onclick` handler, which the plugin turns into its own links. |
| `set_context_thumbnail` | `thumb_path`, `url` | The context thumbnail: a default thumbnail as a CEP panel path (`../images/default_<type>_thumb_dark.png`) or the downloaded thumbnail's absolute path, and the URL clicking it opens. Comes before or after `set_context_display`. |
| `set_unknown_context` | None | The active document has no known context. |
| `set_commands` | Object | The engine's commands, favorites and context menu. |

Notifications the engine sends before the plugin connects are kept (up to 1,000)
and sent after the handshake. The engine also sends its current state on every
connection.

## Documents

Documents are identified by the host's document id. Messages carry
descriptions of documents, never live objects:

| Field | Type | Description |
| --- | --- | --- |
| `id` | integer | The host's id for the document. |
| `name` | string | For example `shot_v001.psd`. |
| `path` | string or null | The file path. Null if the document has never been saved, or is a cloud document. |
| `saved` | boolean | False if the document has unsaved changes. |
| `active` | boolean | True for the active document. |

### Document events

Once connected, the plugin listens for the host's `select` (of a document),
`open`, `close` and `save` events. After each, it reads the active document,
and if its id or path changed, it sends `active_document_changed`:

| Field | Description |
| --- | --- |
| `document` | The active document, or null if none is open. |
| `event` | What revealed the change, for example `select` or `save`. Informational. |

Rules:

- The document that's active when the plugin connects isn't reported. The
  engine asks for it.
- An unsaved active document is reported, with a null path. The engine ignores
  it, as with CEP.
- A change made by `set_active_document` is reported like a user's, unless
  document events are suppressed.
- Between `suppress_document_events` with `suppressed` true and with
  `suppressed` false, the plugin keeps track of the active document without
  reporting it. When suppression ends, the active document becomes the new
  starting point, so a change made while suppressed is never reported, even if
  the host's event arrives late. The engine suppresses document events while it
  changes documents itself (`context_changes_disabled` in tk-photoshopcc).
  Notifications and replies travel in order on one socket, and the plugin
  starts and stops suppressing in turn with the modal handlers, so the engine's
  requests in between are all covered, even one the engine stopped waiting
  for.
