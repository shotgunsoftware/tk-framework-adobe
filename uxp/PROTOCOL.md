# UXP plugin protocol

How the UXP plugin and the Python engine talk to each other. The protocol is
host-agnostic: nothing here is specific to Photoshop, so other Adobe engines can
reuse it.

Implementations:

- Python: `python/tk_framework_adobe/uxp_protocol.py` (messages and handshake),
  `uxp_server.py` (transport) and `uxp_bridge.py` (engine API).
- JavaScript: `uxp/protocol.js` (constants), `uxp/connection.js` (transport).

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

If the variables aren't set, the host application wasn't started by Toolkit and
the plugin doesn't connect.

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
| 1100 | `photoshop_busy` | The host is in a modal state. Not sent yet (see Modal scopes and queueing). |
| 1101 | `cancelled` | The user cancelled the operation. Not sent yet. |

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

### Current state

- The plugin can answer requests from the engine: `EngineConnection.setHandler`
  registers a handler for a method, and a request for a method without one gets
  `method_not_found`. No handlers are registered yet, so the engine doesn't send
  requests.
- Requests from the engine aren't queued: each handler runs as soon as its request
  arrives.
- `executeAsModalWithRetry` in `uxp/extendscript.js` handles a host in a modal
  state. With a native dialog open or text being edited, `executeAsModal` throws
  "host is in a modal state" (number 9) at once. The function retries every 0.5 s
  for up to 2 s, then throws `PhotoshopBusyError` with the message "Photoshop is
  busy. Close any open dialog or finish editing text, then try again." The only
  caller is the environment read at connect, and the panel shows the message.
- `photoshop_busy` (1100) and `cancelled` (1101) are defined in both
  implementations but never sent.

### Planned

For when the first request handlers are added:

- The plugin runs engine requests through one queue, one at a time, each handler
  in a single `executeAsModal` scope. The host doesn't do this for us: one
  plugin's `executeAsModal` calls run at the same time, interleaving at each
  `await`. Notifications and read-only requests that don't need a modal scope
  skip the queue.
- Handlers use `executeAsModalWithRetry`, and a host that stays in a modal state
  gets a `photoshop_busy` reply with the message above.
- A cancel from the host's progress bar rejects with "user cancelled" (number 2);
  the plugin replies with `cancelled`. Long handlers await between steps so
  cancel can take effect.
- Handlers never run long synchronous loops: a busy loop blocks every reply and
  timer in the plugin.

## Methods

### Plugin to engine

| Method | Kind | Params | Description |
| --- | --- | --- | --- |
| `handshake` | Request | See above. | Must be the first message. |
| `log` | Notification | `level`, `message` | Writes a plugin message to the engine's log. Levels: `debug`, `info`, `warn`, `error`. |

### Engine to plugin

All notifications. Payloads other than `log_message` and `set_log_file_path` are
provisional until the panel shows them.

| Method | Params | Description |
| --- | --- | --- |
| `log_message` | `level`, `message` | A line for the panel's log. |
| `set_log_file_path` | `path` | The engine's log file, to point users to. |
| `context_about_to_change` | None | The context is about to change. |
| `set_context_display` | `html` | The context header's HTML. |
| `set_context_thumbnail` | Object | The context thumbnail. |
| `set_unknown_context` | None | The active document has no known context. |
| `set_commands` | Object | The engine's commands, favorites and context menu. |

Notifications the engine sends before the plugin connects are kept (up to 1,000)
and sent after the handshake. The engine also sends its current state on every
connection.
