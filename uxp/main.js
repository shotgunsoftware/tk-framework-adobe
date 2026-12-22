// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The Flow Production Tracking panel: connects to the engine the launcher
// started, shows the connection status and the engine's log messages, answers
// the engine's requests and tells it when the active document changes.
//
// The plugin loads when its panel first opens. A panel left open when Photoshop
// quit reopens, and connects, at the next start-up.

"use strict";

const uxp = require("uxp");
const protocol = require("./protocol.js");
const { getEnvironment } = require("./extendscript.js");
const { EngineConnection } = require("./connection.js");
const {
  SerialQueue,
  createHandlers,
  queueSuppression,
  registerHandlers,
} = require("./handlers.js");
const { DocumentWatcher, hostInfo } = require("./photoshop.js");

const MAX_LOG_LINES = 500;

const statusElement = document.getElementById("status");
const connectButton = document.getElementById("connect");
const logElement = document.getElementById("log");
const logFileElement = document.getElementById("log-file");

let connection = null;
let connecting = false;
let connected = false;
// Set once a connection that worked has closed. The engine quits when the
// panel disconnects, so connecting again can't work until Photoshop is
// launched again.
let ended = false;

const documentWatcher = new DocumentWatcher({
  log,
  onChange(doc, event) {
    if (connection && connected) {
      connection.notify("active_document_changed", { document: doc, event });
    }
  },
});

// Modal handlers, and document event suppression, run in turn here.
const modalQueue = new SerialQueue();

// The Connect button only shows when trying again could work.
function setStatus(state, text, canRetry = false) {
  statusElement.textContent = text;
  statusElement.setAttribute("data-state", state);
  connectButton.hidden = !canRetry;
}

function addLogLine(level, message) {
  const line = document.createElement("div");
  line.className = `log-line log-${level}`;
  line.textContent = message;
  logElement.appendChild(line);
  while (logElement.childNodes.length > MAX_LOG_LINES) {
    logElement.removeChild(logElement.firstChild);
  }
  logElement.scrollTop = logElement.scrollHeight;
}

// Logs to the UXP developer console, and to the engine's log when connected.
function log(level, message) {
  const method = { debug: "log", info: "log", warn: "warn", error: "error" }[level] || "log";
  console[method](`[Flow Production Tracking] ${message}`);
  if (connection && connected) {
    connection.notify("log", { level, message });
  }
}

function pluginVersion() {
  return (uxp.versions && uxp.versions.plugin) || "unknown";
}

// Ends text with exactly one full stop.
function sentence(text) {
  return `${String(text).trim().replace(/\.+$/, "")}.`;
}

function closeMessage(code, reason) {
  switch (code) {
    case protocol.CloseCode.INVALID_TOKEN:
      return "Flow Production Tracking rejected this panel's connection. Quit Photoshop and launch it again from Flow Production Tracking.";
    case protocol.CloseCode.UNSUPPORTED_PROTOCOL:
      return "This panel doesn't match the Flow Production Tracking version in use. Update the panel, then restart Photoshop.";
    case protocol.CloseCode.REPLACED:
      return "Another Flow Production Tracking panel connected instead of this one.";
    default:
      return `Disconnected from Flow Production Tracking${reason ? `: ${sentence(reason)}` : "."} To reconnect, quit Photoshop and launch it again from Flow Production Tracking.`;
  }
}

function onNotification(method, params) {
  params = params || {};
  switch (method) {
    case "log_message":
      addLogLine(params.level || "info", String(params.message));
      break;
    case "set_log_file_path":
      logFileElement.textContent = params.path ? `Log file: ${params.path}` : "";
      break;
    case "suppress_document_events":
      queueSuppression(modalQueue, documentWatcher, Boolean(params.suppressed)).catch(
        (error) => log("error", `Couldn't change document event suppression: ${error.message}`)
      );
      break;
    default:
      // Context, commands and the rest are shown by later versions of the panel.
      console.log(`[Flow Production Tracking] Not handled yet: ${method}`);
  }
}

function onClose(code, reason) {
  if (!connected) {
    // A failed connection attempt: connect() reports it.
    return;
  }
  connected = false;
  ended = true;
  stopDocumentWatcher();
  setStatus("closed", closeMessage(code, reason));
}

function stopDocumentWatcher() {
  documentWatcher.setSuppressed(false);
  documentWatcher.stop().catch((error) => console.error("[Flow Production Tracking]", error));
}

function onBusy(busy) {
  if (connected) {
    setStatus("connected", busy ? "Connected. Flow Production Tracking is busy…" : "Connected");
  }
}

async function connect() {
  if (connecting || connected || ended) {
    return;
  }
  connecting = true;
  setStatus("connecting", "Connecting to Flow Production Tracking…");
  try {
    const environment = await getEnvironment([protocol.ENV_PORT, protocol.ENV_TOKEN]);
    const port = environment[protocol.ENV_PORT];
    const token = environment[protocol.ENV_TOKEN];
    if (!port || !token) {
      setStatus(
        "not-launched",
        "Photoshop wasn't started from Flow Production Tracking. To connect, quit Photoshop and launch it from Flow Production Tracking."
      );
      return;
    }

    connection = new EngineConnection({ log, onBusy, onClose, onNotification });
    registerHandlers(connection, createHandlers({ watcher: documentWatcher }), {
      queue: modalQueue,
    });
    const reply = await connection.connect(port, token, {
      host: hostInfo(),
      plugin: { version: pluginVersion() },
    });
    connected = true;
    setStatus("connected", "Connected");
    // The engine reads the active document when the panel connects, so the
    // watcher only reports changes from now on.
    try {
      await documentWatcher.start();
    } catch (error) {
      log(
        "error",
        `Couldn't watch for document changes, so the context won't follow the active document: ${error.message}`
      );
    }
    const engine = reply.engine || {};
    log(
      "debug",
      `Connected to ${engine.name} ${engine.version} with protocol version ${reply.protocol_version}.`
    );
  } catch (error) {
    const rejectedWith = {
      invalid_token: protocol.CloseCode.INVALID_TOKEN,
      unsupported_protocol: protocol.CloseCode.UNSUPPORTED_PROTOCOL,
    }[error.errorName];
    // A rejected token or protocol won't change, so only other failures,
    // like an engine that isn't listening yet, offer Connect.
    setStatus(
      "failed",
      rejectedWith
        ? closeMessage(rejectedWith)
        : `Couldn't connect to Flow Production Tracking: ${sentence(error.message)} If this keeps happening, quit Photoshop and launch it again from Flow Production Tracking.`,
      !rejectedWith
    );
    console.error("[Flow Production Tracking]", error);
  } finally {
    connecting = false;
  }
}

connectButton.addEventListener("click", () => connect());

uxp.entrypoints.setup({
  panels: {
    mainPanel: {
      show() {
        connect();
      },
    },
  },
});

connect();
