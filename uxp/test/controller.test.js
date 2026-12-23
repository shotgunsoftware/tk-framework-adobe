// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Every state of the panel, reached the way it is in Photoshop.

"use strict";

const assert = require("node:assert/strict");
const { describe, test } = require("node:test");

require("./fakes.js");
const { panelDocument } = require("./dom.js");
const {
  PanelController,
  RETRY_INTERVAL_MS,
  SLOW_RETRY_INTERVAL_MS,
  STARTUP_TIMEOUT_MS,
} = require("../controller.js");
const { LogConsole } = require("../logconsole.js");
const { CloseCode } = require("../protocol.js");
const { PanelView, View } = require("../views.js");

const PORT = "4000";
const STATUS_FILE = "/logs/tk-photoshopcc-uxp-status.json";
const PROCESS_LOG = "/logs/tk-photoshopcc-uxp-process.log";
const TOOLKIT_LOG = "/logs/tk-photoshopcc.log";

// Lets pending promises settle.
const settle = () => new Promise((resolve) => setImmediate(resolve));

// Stands in for EngineConnection, with the engine at the other end.
class FakeConnection {
  constructor(harness, callbacks) {
    this.harness = harness;
    this.callbacks = callbacks;
    this.sent = [];
    this.requests = [];
  }

  async connect(port, token, hello) {
    assert.equal(port, PORT);
    assert.equal(hello.plugin.version, "0.2.0");
    if (this.harness.rejectWith) {
      const error = new Error("The token is wrong.");
      error.errorName = this.harness.rejectWith;
      throw error;
    }
    if (!this.harness.listening) {
      throw new Error(`Couldn't connect to the engine on port ${port}.`);
    }
    return { protocol_version: 1, engine: { name: "tk-photoshopcc", version: "v1.14.0" } };
  }

  async request(method) {
    this.requests.push(method);
    if (this.harness.whileRequesting) {
      this.harness.whileRequesting(this);
    }
    if (this.harness.getStateError) {
      const error = new Error(`Unknown method: ${method}`);
      error.errorName = this.harness.getStateError;
      throw error;
    }
    return this.harness.engineState;
  }

  notify(method, params) {
    this.sent.push([method, params]);
  }

  // The engine sends a notification.
  push(method, params) {
    this.callbacks.onNotification(method, params);
  }

  // The connection closes.
  close(code, reason = "") {
    this.callbacks.onClose(code, reason);
  }
}

function setUp({ environment } = {}) {
  const doc = panelDocument();
  const harness = {
    doc,
    view: new PanelView(doc),
    logConsole: null,
    listening: false,
    rejectWith: null,
    getStateError: null,
    engineState: { state: "starting", progress: 0.5, message: "Loading apps…", log_file: TOOLKIT_LOG },
    status: null,
    files: {},
    connections: [],
    documents: [],
    timers: [],
    time: 0,
  };
  harness.logConsole = new LogConsole({ element: doc.getElementById("console-log"), doc });
  harness.el = (id) => doc.getElementById(id);
  harness.connection = () => harness.connections[harness.connections.length - 1];
  harness.pendingTimers = () => harness.timers.filter((timer) => !timer.cleared && !timer.ran);
  // Runs the timers that are due, like the retry.
  harness.runTimers = async () => {
    for (const timer of harness.pendingTimers()) {
      timer.ran = true;
      timer.fn();
    }
    await settle();
  };
  harness.writeStatus = (fields) => {
    harness.status = Object.assign({ port: Number(PORT), process_log: PROCESS_LOG }, fields);
  };
  harness.consoleText = () => harness.logConsole.text();

  harness.controller = new PanelController({
    view: harness.view,
    logConsole: harness.logConsole,
    readEnvironment: async () =>
      environment || { port: PORT, token: "token", statusFile: STATUS_FILE },
    createConnection(callbacks) {
      const connection = new FakeConnection(harness, callbacks);
      harness.connections.push(connection);
      return connection;
    },
    hello: { host: { app: "PHSP" }, plugin: { version: "0.2.0" } },
    async readStatus(path, port) {
      assert.equal(path, STATUS_FILE);
      const status = harness.status;
      return status && String(status.port) === String(port) ? status : null;
    },
    async readTextFile(path) {
      if (!(path in harness.files)) {
        throw new Error(`Could not find an entry of file:${path}`);
      }
      return harness.files[path];
    },
    documents: {
      start: async () => harness.documents.push("start"),
      stop: () => harness.documents.push("stop"),
      suppress: async (suppressed) => harness.documents.push(`suppress ${suppressed}`),
    },
    devConsole: { log() {}, warn() {}, error() {} },
    timers: {
      setTimeout(fn, ms) {
        harness.timers.push({ fn, ms });
        return harness.timers.length;
      },
      clearTimeout(id) {
        harness.timers[id - 1].cleared = true;
      },
      now: () => harness.time,
    },
  });
  return harness;
}

// Starts the panel with the engine listening, and waits for the state.
async function startConnected(harness) {
  harness.listening = true;
  await harness.controller.start();
  await settle();
}

describe("before the engine listens", () => {
  test("Photoshop not started from Flow Production Tracking", async () => {
    const harness = setUp({ environment: { port: null, token: null, statusFile: null } });
    await harness.controller.start();
    assert.equal(harness.view.view, View.MESSAGE);
    assert.match(harness.el("contents").textContent, /wasn't started from Flow Production Tracking/);
    assert.equal(harness.pendingTimers().length, 0);
    assert.equal(harness.connections.length, 0);
  });

  test("loading, then start-up progress from the status file", async () => {
    const harness = setUp();
    await harness.controller.start();
    // No status file yet: loading, and trying again.
    assert.equal(harness.view.view, View.LOADING);
    assert.deepEqual(harness.pendingTimers().map((timer) => timer.ms), [RETRY_INTERVAL_MS]);

    harness.writeStatus({ state: "starting", progress: 0.25, message: "Starting the engine…" });
    await harness.runTimers();
    assert.equal(harness.view.view, View.PROGRESS);
    assert.equal(harness.el("progress-bar").style.width, "25%");
    assert.equal(harness.el("info").textContent, "Starting the engine…");
    assert.equal(harness.pendingTimers().length, 1);
  });

  test("a status file from another launch is ignored", async () => {
    const harness = setUp();
    harness.status = { port: 1234, state: "error", message: "Old failure" };
    await harness.controller.start();
    assert.equal(harness.view.view, View.LOADING);
    assert.equal(harness.pendingTimers().length, 1);
  });

  test("critical error with a stack trace, and the engine's output in the console", async () => {
    const harness = setUp();
    harness.writeStatus({
      state: "error",
      message: "Flow Production Tracking couldn't start: Bad config",
      stack: "Traceback (most recent call last):\nTankError: Bad config",
      log_file: TOOLKIT_LOG,
    });
    harness.files[PROCESS_LOG] =
      "[INFO]: Starting\n[CRITICAL]: Engine failed\n[ERROR]: Traceback (most recent call last):\n  File \"x.py\"\n";
    await harness.controller.start();
    await settle();

    assert.equal(harness.view.view, View.ERROR);
    const contents = harness.el("contents");
    assert.equal(contents.byClass("error-message")[0].textContent, "Flow Production Tracking couldn't start: Bad config");
    assert.match(contents.byClass("stack")[0].textContent, /TankError: Bad config/);
    assert.equal(contents.byClass("log-file")[0].textContent, TOOLKIT_LOG);
    // The engine won't come back: no more attempts, and no Try again.
    assert.equal(harness.pendingTimers().length, 0);
    assert.equal(contents.byTag("button").length, 0);

    const text = harness.consoleText();
    assert.match(text, /js \[ERROR\] Flow Production Tracking couldn't start: Bad config/);
    assert.match(text, /js \[INFO\] The engine's output, from \/logs\/tk-photoshopcc-uxp-process\.log:/);
    assert.match(text, /py \[ERROR\] Engine failed\n/);
    assert.ok(!text.includes("[CRITICAL]"));
    assert.match(text, /py \[ERROR\] {3}File "x\.py"/);
  });

  test("the process log is the log file until Toolkit logging starts", async () => {
    const harness = setUp();
    harness.writeStatus({ state: "error", message: "No sgtk", stack: "ImportError" });
    await harness.controller.start();
    assert.equal(harness.el("contents").byClass("log-file")[0].textContent, PROCESS_LOG);
  });

  test("PySide unavailable", async () => {
    const harness = setUp();
    harness.writeStatus({ state: "pyside_unavailable", python: "/opt/python3" });
    await harness.controller.start();
    assert.equal(harness.view.view, View.PYSIDE_UNAVAILABLE);
    assert.match(harness.el("contents").textContent, /PySide isn't installed for \/opt\/python3/);
    assert.equal(harness.pendingTimers().length, 0);
  });

  test("the engine has stopped", async () => {
    const harness = setUp();
    harness.writeStatus({ state: "stopped", log_file: TOOLKIT_LOG });
    await harness.controller.start();
    assert.equal(harness.view.view, View.MESSAGE);
    assert.match(harness.el("contents").textContent, /Flow Production Tracking has stopped/);
    assert.equal(harness.pendingTimers().length, 0);
  });

  test("the engine doesn't start in time, then Try again", async () => {
    const harness = setUp();
    harness.writeStatus({ state: "starting", progress: 0.25, message: "Starting the engine…" });
    await harness.controller.start();
    harness.time = STARTUP_TIMEOUT_MS - 1;
    await harness.runTimers();
    assert.equal(harness.view.view, View.PROGRESS);

    // Progress resets the wait.
    harness.writeStatus({ state: "starting", progress: 0.3, message: "Still going…" });
    await harness.runTimers();
    harness.time += STARTUP_TIMEOUT_MS;
    await harness.runTimers();
    assert.equal(harness.view.view, View.ERROR);
    assert.match(harness.el("contents").textContent, /didn't start in time/);
    assert.equal(harness.el("contents").byClass("log-file")[0].textContent, PROCESS_LOG);
    // It keeps trying, less often, without showing the error again.
    assert.deepEqual(harness.pendingTimers().map((timer) => timer.ms), [SLOW_RETRY_INTERVAL_MS]);
    const errorContents = harness.el("contents").firstChild;
    await harness.runTimers();
    assert.equal(harness.el("contents").firstChild, errorContents);
    assert.equal(harness.consoleText().match(/\[ERROR\] Couldn't connect to the engine: /g).length, 1);

    // Try again, with the engine listening by now.
    harness.listening = true;
    assert.equal(harness.el("contents").byTag("button")[0].getAttribute("data-action"), "retry");
    await harness.controller.retry();
    await settle();
    assert.equal(harness.view.view, View.PROGRESS);
    assert.equal(harness.el("info").textContent, "Loading apps…");
  });

  test("output the engine writes after the timeout shows when it fails", async () => {
    const harness = setUp();
    // The first read fails: a later one still shows the output.
    harness.writeStatus({ state: "starting", progress: 0.25, message: "Starting the engine…" });
    await harness.controller.start();
    harness.time = STARTUP_TIMEOUT_MS;
    await harness.runTimers();
    assert.equal(harness.view.view, View.ERROR);
    assert.match(harness.consoleText(), /js \[WARN\] Couldn't read the engine's output/);

    harness.files[PROCESS_LOG] = "[INFO]: Starting\n";
    await harness.controller.retry();
    await settle();
    harness.time += STARTUP_TIMEOUT_MS;
    await harness.runTimers();
    assert.equal(harness.view.view, View.ERROR);

    // The engine carries on, then fails.
    harness.files[PROCESS_LOG] += "[ERROR]: Engine failed\n";
    harness.writeStatus({ state: "error", message: "Couldn't start", log_file: TOOLKIT_LOG });
    await harness.runTimers();
    await settle();
    const text = harness.consoleText();
    assert.equal(text.match(/py \[INFO\] Starting/g).length, 1);
    assert.match(text, /js \[INFO\] More of the engine's output, from \/logs\/tk-photoshopcc-uxp-process\.log:\npy \[ERROR\] Engine failed/);
  });

  test("an engine that was only slow connects after the timeout", async () => {
    const harness = setUp();
    await harness.controller.start();
    harness.time = STARTUP_TIMEOUT_MS;
    await harness.runTimers();
    assert.equal(harness.view.view, View.ERROR);
    harness.listening = true;
    await harness.runTimers();
    assert.ok(harness.controller.connected);
    assert.equal(harness.view.view, View.PROGRESS);
    assert.equal(harness.pendingTimers().length, 0);
  });

  test("progress after the timeout replaces the error", async () => {
    const harness = setUp();
    await harness.controller.start();
    harness.time = STARTUP_TIMEOUT_MS;
    await harness.runTimers();
    assert.equal(harness.view.view, View.ERROR);
    harness.writeStatus({ state: "starting", progress: 0.25, message: "Starting the engine…" });
    await harness.runTimers();
    assert.equal(harness.view.view, View.PROGRESS);
    assert.deepEqual(harness.pendingTimers().map((timer) => timer.ms), [RETRY_INTERVAL_MS]);
  });

  test("a rejected token isn't tried again", async () => {
    const harness = setUp();
    harness.listening = true;
    harness.rejectWith = "invalid_token";
    await harness.controller.start();
    assert.equal(harness.view.view, View.MESSAGE);
    assert.match(harness.el("contents").textContent, /rejected this panel's connection/);
    assert.equal(harness.pendingTimers().length, 0);
  });
});

describe("connected", () => {
  test("asks for the state: progress, then the context", async () => {
    const harness = setUp();
    await startConnected(harness);
    const connection = harness.connection();
    assert.deepEqual(connection.requests, ["get_state"]);
    assert.deepEqual(harness.documents, ["start"]);
    assert.equal(harness.view.view, View.PROGRESS);
    assert.equal(harness.el("progress-bar").style.width, "50%");
    assert.equal(harness.el("info").textContent, "Loading apps…");
    assert.equal(harness.controller.logFile, TOOLKIT_LOG);

    connection.push("set_state", { state: "starting", progress: 0.75, message: "Nearly" });
    assert.equal(harness.el("progress-bar").style.width, "75%");
    connection.push("context_about_to_change");
    assert.equal(harness.view.view, View.CONTEXT_LOADING);
    connection.push("set_context_display", { html: "<b>Shot:</b> sh010" });
    assert.equal(harness.view.view, View.CONTEXT);
    assert.equal(harness.el("header").textContent, "Shot: sh010");
    // A late "ready" doesn't replace the context.
    connection.push("set_state", { state: "ready" });
    assert.equal(harness.view.view, View.CONTEXT);
    connection.push("set_unknown_context");
    assert.equal(harness.view.view, View.UNKNOWN_CONTEXT);
  });

  test("shows the context's thumbnail, and warns once about inline handlers", async () => {
    const harness = setUp();
    harness.engineState = { state: "ready", log_file: TOOLKIT_LOG };
    await startConnected(harness);
    const connection = harness.connection();
    connection.push("set_context_thumbnail", {
      thumb_path: "../images/default_Asset_thumb_dark.png",
      url: "https://example.shotgrid.autodesk.com/detail/Asset/3",
    });
    const html = "<span onclick='custom()'>Bunny</span>";
    connection.push("set_context_display", { html });
    const [image] = harness.el("header").byClass("context-thumbnail-image");
    assert.equal(image.getAttribute("src"), "images/default_Asset_thumb_dark.png");
    assert.equal(
      image.parentNode.getAttribute("data-url"),
      "https://example.shotgrid.autodesk.com/detail/Asset/3"
    );

    connection.push("context_about_to_change");
    connection.push("set_context_display", { html });
    const warnings = harness.logConsole.lines.filter((line) => line.level === "warn");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].message, /inline handler, which doesn't run in the UXP panel: custom\(\)/);
    assert.match(warnings[0].message, /get_panel_link/);
  });

  test("a thumbnail sent before the engine is ready is kept for the context", async () => {
    const harness = setUp();
    harness.engineState = { state: "ready", log_file: TOOLKIT_LOG };
    const url = "https://example.shotgrid.autodesk.com/detail/Shot/7";
    harness.whileRequesting = (connection) =>
      connection.push("set_context_thumbnail", {
        thumb_path: "../images/default_Shot_thumb_dark.png",
        url,
      });
    await startConnected(harness);
    assert.equal(harness.view.view, View.CONTEXT_LOADING);
    harness.connection().push("set_context_display", { html: "Shot: sh010" });
    const [image] = harness.el("header").byClass("context-thumbnail-image");
    assert.equal(image.getAttribute("src"), "images/default_Shot_thumb_dark.png");
    assert.equal(image.parentNode.getAttribute("data-url"), url);

    // A context change clears it.
    harness.connection().push("context_about_to_change");
    const [loading] = harness.el("header").byClass("context-thumbnail-image");
    assert.equal(loading.getAttribute("src"), "images/default_Site_thumb_dark.png");
  });

  test("an engine that has started shows the context loading", async () => {
    const harness = setUp();
    harness.engineState = { state: "ready", log_file: TOOLKIT_LOG };
    await startConnected(harness);
    assert.equal(harness.view.view, View.CONTEXT_LOADING);
  });

  test("an engine without get_state is taken as started", async () => {
    const harness = setUp();
    harness.getStateError = "method_not_found";
    await startConnected(harness);
    assert.equal(harness.view.view, View.CONTEXT_LOADING);
  });

  test("log lines from the engine, and the plugin's sent to the engine's log", async () => {
    const harness = setUp();
    harness.controller.log("warn", "Before connecting");
    await startConnected(harness);
    const connection = harness.connection();
    assert.deepEqual(connection.sent[0], ["log", { level: "warn", message: "Before connecting" }]);
    assert.equal(connection.sent[1][0], "log");
    assert.match(connection.sent[1][1].message, /^Connected to tk-photoshopcc v1\.14\.0/);

    connection.push("log_message", { level: "error", message: "Boom\n  detail" });
    harness.controller.log("info", "After connecting");
    assert.deepEqual(connection.sent[2], ["log", { level: "info", message: "After connecting" }]);
    assert.match(
      harness.consoleText(),
      /js \[WARN\] Before connecting\n.*\npy \[ERROR\] Boom\npy \[ERROR\] {3}detail\njs \[INFO\] After connecting$/
    );
  });

  test("the commands replace the placeholder", async () => {
    const harness = setUp();
    await startConnected(harness);
    harness.connection().push("context_about_to_change");
    harness.connection().push("set_commands", { commands: [] });
    assert.equal(harness.el("contents").textContent, "");
  });

  test("document event suppression goes to the watcher", async () => {
    const harness = setUp();
    await startConnected(harness);
    harness.connection().push("suppress_document_events", { suppressed: true });
    assert.deepEqual(harness.documents, ["start", "suppress true"]);
  });

  test("the engine stops unexpectedly", async () => {
    const harness = setUp();
    harness.writeStatus({ state: "starting", progress: 0.25 });
    await startConnected(harness);
    harness.connection().close(1006);
    await settle();
    assert.equal(harness.view.view, View.ERROR);
    assert.equal(harness.el("contents").byClass("error-message")[0].textContent, "Flow Production Tracking stopped unexpectedly.");
    assert.equal(harness.el("contents").byClass("log-file")[0].textContent, TOOLKIT_LOG);
    assert.deepEqual(harness.documents, ["start", "stop"]);
    assert.match(harness.consoleText(), /js \[ERROR\] The connection to the engine closed unexpectedly \(close code 1006\)/);
    assert.equal(harness.pendingTimers().length, 0);
  });

  test("the engine fails to start after the panel connected", async () => {
    const harness = setUp();
    harness.files[PROCESS_LOG] = "[ERROR]: not shown";
    await startConnected(harness);
    harness.writeStatus({ state: "error", message: "An app failed", stack: "Traceback" });
    harness.connection().close(1006);
    await settle();
    assert.equal(harness.view.view, View.ERROR);
    assert.equal(harness.el("contents").byClass("stack")[0].textContent, "Traceback");
    // The engine's log lines came over the connection: its output isn't
    // added again.
    assert.ok(!harness.consoleText().includes("not shown"));
  });

  test("another panel replaces this one", async () => {
    const harness = setUp();
    await startConnected(harness);
    harness.connection().close(CloseCode.REPLACED, "Replaced by a new connection.");
    assert.equal(harness.view.view, View.MESSAGE);
    assert.match(harness.el("contents").textContent, /Another Flow Production Tracking panel connected/);
  });

  test("the engine shuts down", async () => {
    const harness = setUp();
    await startConnected(harness);
    harness.connection().close(CloseCode.GOING_AWAY, "The engine is shutting down.");
    await settle();
    assert.equal(harness.view.view, View.MESSAGE);
    assert.match(harness.el("contents").textContent, /Disconnected from Flow Production Tracking: The engine is shutting down\./);
  });

  test("busy shows in the footer", async () => {
    const harness = setUp();
    harness.engineState = { state: "ready" };
    await startConnected(harness);
    harness.connection().callbacks.onBusy(true);
    assert.equal(harness.el("info").textContent, "Flow Production Tracking is busy…");
    harness.connection().close(1006);
    assert.ok(!harness.el("info").visible);
  });
});
