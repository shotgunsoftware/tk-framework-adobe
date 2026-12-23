// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The Flow Production Tracking panel: wires the panel's logic (controller.js)
// to Photoshop, the connection, the views and the log console.
//
// The plugin loads when its panel first opens. A panel left open when Photoshop
// quit reopens, and connects, at the next start-up.

"use strict";

const uxp = require("uxp");
const protocol = require("./protocol.js");
const { getEnvironment } = require("./extendscript.js");
const { EngineConnection } = require("./connection.js");
const { PanelController } = require("./controller.js");
const {
  SerialQueue,
  createHandlers,
  queueSuppression,
  registerHandlers,
} = require("./handlers.js");
const { LogConsole } = require("./logconsole.js");
const { DocumentWatcher, hostInfo } = require("./photoshop.js");
const { readStatus, readTextFile } = require("./status.js");
const { readImageDataUrl } = require("./thumbnail.js");
const { Action, PanelView } = require("./views.js");

const CONSOLE_MENU_ID = "console";

const view = new PanelView(document, { readImage: readImageDataUrl });
const logConsole = new LogConsole({
  element: document.getElementById("console-log"),
  doc: document,
});
const copyFeedback = document.getElementById("console-feedback");

// Modal handlers, and document event suppression, run in turn here.
const modalQueue = new SerialQueue();

// The connection the controller made last.
let connection = null;

function log(level, message) {
  controller.log(level, message);
}

const documentWatcher = new DocumentWatcher({
  log,
  onChange(doc, event) {
    if (controller.connected) {
      connection.notify("active_document_changed", { document: doc, event });
    }
  },
});

function pluginVersion() {
  return (uxp.versions && uxp.versions.plugin) || "unknown";
}

const controller = new PanelController({
  view,
  logConsole,
  async readEnvironment() {
    const environment = await getEnvironment([
      protocol.ENV_PORT,
      protocol.ENV_TOKEN,
      protocol.ENV_STATUS_FILE,
    ]);
    return {
      port: environment[protocol.ENV_PORT],
      token: environment[protocol.ENV_TOKEN],
      statusFile: environment[protocol.ENV_STATUS_FILE],
    };
  },
  createConnection(callbacks) {
    connection = new EngineConnection(callbacks);
    registerHandlers(connection, createHandlers({ watcher: documentWatcher }), {
      queue: modalQueue,
    });
    return connection;
  },
  hello: { host: hostInfo(), plugin: { version: pluginVersion() } },
  readStatus,
  readTextFile,
  documents: {
    start: () => documentWatcher.start(),
    stop() {
      documentWatcher.setSuppressed(false);
      documentWatcher.stop().catch((error) => console.error("[Flow Production Tracking]", error));
    },
    suppress: (suppressed) => queueSuppression(modalQueue, documentWatcher, suppressed),
  },
  devConsole: console,
  timers: {
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
    now: () => Date.now(),
  },
});

// ---- the log console

function showConsole(show) {
  logConsole.visible = show;
  view.showConsole(show);
  copyFeedback.textContent = "";
  if (show) {
    logConsole.scrollToBottom();
  }
}

async function copyToClipboard(text) {
  if (navigator.clipboard.writeText) {
    await navigator.clipboard.writeText(text);
  } else {
    await navigator.clipboard.setContent({ "text/plain": text });
  }
}

async function copyLog() {
  try {
    // UXP has no programmatic selection, so Copy copies the whole log.
    await copyToClipboard(logConsole.text());
    const count = logConsole.lines.length;
    copyFeedback.textContent = `Copied ${count} ${count === 1 ? "line" : "lines"}.`;
  } catch (error) {
    copyFeedback.textContent = "Couldn't copy the log.";
    log("error", `Couldn't copy the log to the clipboard: ${error.message || error}`);
  }
}

// ---- links

// shell.openExternal and openPath resolve with an error message, or an
// empty string when they work. Users are asked once to allow each.
async function openExternal(url) {
  try {
    const result = await uxp.shell.openExternal(url, "Opens a help page in your browser.");
    if (result) {
      log("warn", `Couldn't open ${url}: ${result}`);
    }
  } catch (error) {
    log("warn", `Couldn't open ${url}: ${error.message || error}`);
  }
}

// openPath fails when no app is registered to open the file: on Windows,
// "Open with" can register an app for .log files only to edit them. The
// user is then given the path instead.
async function openFile(path) {
  let failure;
  try {
    failure = await uxp.shell.openPath(path, "Opens the Flow Production Tracking log file.");
  } catch (error) {
    failure = error.message || String(error);
  }
  if (!failure) {
    return;
  }
  log("warn", `Couldn't open ${path}: ${failure}`);
  try {
    await copyToClipboard(path);
    view.showFileFeedback("Couldn't open the log file, so its path was copied to the clipboard.");
  } catch (error) {
    log("warn", `Couldn't copy the log file path to the clipboard: ${error.message || error}`);
    view.showFileFeedback("Couldn't open the log file. Open it from the path above.");
  }
}

view.onAction((action, element) => {
  switch (action) {
    case Action.OPEN_URL:
      openExternal(element.getAttribute("data-url"));
      break;
    case Action.OPEN_FILE:
      openFile(element.getAttribute("data-path"));
      break;
    case Action.SHOW_CONSOLE:
      showConsole(true);
      break;
    case Action.CLOSE_CONSOLE:
      showConsole(false);
      break;
    case Action.COPY_LOG:
      copyLog();
      break;
    case Action.RETRY:
      controller.retry();
      break;
    default:
      console.warn(`[Flow Production Tracking] Unknown action: ${action}`);
  }
});

uxp.entrypoints.setup({
  panels: {
    mainPanel: {
      show() {
        controller.connect();
      },
      menuItems: [{ id: CONSOLE_MENU_ID, label: "Log console" }],
      invokeMenu(id) {
        if (id === CONSOLE_MENU_ID) {
          showConsole(true);
        }
      },
    },
  },
});

controller.start();
