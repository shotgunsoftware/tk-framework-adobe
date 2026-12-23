// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The panel's logic: connects to the engine, follows its state and shows it.
//
// While the engine isn't listening yet, or after it has gone, the panel reads
// how it's doing from the status file the engine process writes: still
// starting, failed with an error, PySide unavailable, or stopped. Once
// connected, it asks the engine for its state after each handshake, and the
// engine pushes changes. See PROTOCOL.md.

"use strict";

const protocol = require("./protocol.js");
const { Source } = require("./logconsole.js");
const { lastLines } = require("./status.js");
const { View } = require("./views.js");

// How often to try to connect while the engine starts.
const RETRY_INTERVAL_MS = 1000;

// How long the engine can go without listening, and without reporting
// progress, before the panel says it didn't start. It keeps trying, less
// often, in case the engine is only slow.
const STARTUP_TIMEOUT_MS = 120000;
const SLOW_RETRY_INTERVAL_MS = 5000;

// Plugin log lines kept until the panel connects, then sent to the engine's
// log.
const MAX_PENDING_LOGS = 200;

// Lines of the engine process's output shown in the console.
const MAX_OUTPUT_LINES = 500;

const RELAUNCH = "quit Photoshop and launch it again from Flow Production Tracking";

// Ends text with exactly one full stop.
function sentence(text) {
  return `${String(text).trim().replace(/\.+$/, "")}.`;
}

function closeMessage(code, reason) {
  switch (code) {
    case protocol.CloseCode.INVALID_TOKEN:
      return `Flow Production Tracking rejected this panel's connection. To connect, ${RELAUNCH}.`;
    case protocol.CloseCode.UNSUPPORTED_PROTOCOL:
      return "This panel doesn't match the Flow Production Tracking version in use. Update the panel, then restart Photoshop.";
    case protocol.CloseCode.REPLACED:
      return "Another Flow Production Tracking panel connected instead of this one.";
    default:
      return `Disconnected from Flow Production Tracking${reason ? `: ${sentence(reason)}` : "."} To reconnect, ${RELAUNCH}.`;
  }
}

class PanelController {
  // deps:
  //   view: a PanelView.
  //   logConsole: a LogConsole.
  //   readEnvironment(): resolves with { port, token, statusFile }, each
  //     null if unset.
  //   createConnection(callbacks): an EngineConnection with the handlers
  //     registered. callbacks are { log, onBusy, onClose, onNotification }.
  //   hello: the handshake's host and plugin fields.
  //   readStatus(path, port), readTextFile(path): see status.js.
  //   documents: { start(), stop(), suppress(suppressed) }, the document
  //     watcher's controls.
  //   devConsole: where log lines are mirrored, like the UXP console.
  //   timers: { setTimeout, clearTimeout, now }.
  constructor(deps) {
    this._deps = deps;
    this._view = deps.view;
    this._console = deps.logConsole;
    this._timers = deps.timers;

    this._environment = null;
    this._connection = null;
    this._connecting = false;
    this.connected = false;
    this._everConnected = false;
    // Set once retrying can't help: the engine failed, stopped, or rejected
    // the panel.
    this._ended = false;
    this._retryTimer = null;
    this._waitingSince = null;
    this._lastStatusKey = null;
    this._timedOut = false;
    this._logFile = null;
    this._processLog = null;
    // How much of the engine's output the console shows, and from which file.
    this._outputPath = null;
    this._outputShown = 0;
    this._outputRead = Promise.resolve();
    this._pendingLogs = [];
    this._warnedHandlers = new Set();
  }

  // The log file to point users to: Toolkit's, or the engine process's
  // output before Toolkit logging started.
  get logFile() {
    return this._logFile || this._processLog;
  }

  start() {
    this._view.showLoading();
    return this.connect();
  }

  // Logs to the developer console and the panel's console, and to the
  // engine's log: at once if connected, otherwise once the panel connects.
  log(level, message) {
    const devConsole = this._deps.devConsole;
    const method = { warn: "warn", error: "error" }[level] || "log";
    devConsole[method](`[Flow Production Tracking] ${message}`);
    this._console.add(Source.PLUGIN, level, message);
    if (this.connected) {
      this._connection.notify("log", { level, message });
    } else {
      this._pendingLogs.push({ level, message });
      if (this._pendingLogs.length > MAX_PENDING_LOGS) {
        this._pendingLogs.shift();
      }
    }
  }

  // Tries again after the panel gave up waiting for the engine.
  retry() {
    if (this.connected || this._connecting) {
      return Promise.resolve();
    }
    this._ended = false;
    this._waitingSince = null;
    this._lastStatusKey = null;
    this._timedOut = false;
    this._view.showLoading();
    return this.connect();
  }

  async connect() {
    if (this._connecting || this.connected || this._ended) {
      return;
    }
    this._clearRetry();
    this._connecting = true;
    try {
      await this._connect();
    } finally {
      this._connecting = false;
    }
  }

  async _connect() {
    if (!this._environment) {
      let environment;
      try {
        environment = await this._deps.readEnvironment();
      } catch (error) {
        this.log("error", `Couldn't read Photoshop's environment: ${error.message}`);
        this._view.showMessage(
          `Couldn't connect to Flow Production Tracking: ${sentence(error.message)}`,
          { canRetry: true, isError: true }
        );
        return;
      }
      if (!environment.port || !environment.token) {
        this._ended = true;
        this._view.showMessage(
          `Photoshop wasn't started from Flow Production Tracking. To connect, quit Photoshop and launch it from Flow Production Tracking.`
        );
        return;
      }
      this._environment = environment;
    }

    const { port, token } = this._environment;
    this._connection = this._deps.createConnection({
      log: (level, message) => this.log(level, message),
      onBusy: (busy) => this._view.setBusy(busy),
      onClose: (code, reason) => this._onClose(code, reason),
      onNotification: (method, params) => this._onNotification(method, params),
    });
    let reply;
    try {
      reply = await this._connection.connect(port, token, this._deps.hello);
    } catch (error) {
      await this._onConnectFailed(error);
      return;
    }
    this.connected = true;
    this._everConnected = true;
    this._waitingSince = null;
    this._timedOut = false;
    if (this._view.view === View.ERROR || this._view.view === View.MESSAGE) {
      // Connected after trying again: the engine's state replaces the error.
      this._view.showLoading();
    }
    this._flushPendingLogs();
    const engine = reply.engine || {};
    this.log(
      "debug",
      `Connected to ${engine.name} ${engine.version} with protocol version ${reply.protocol_version}.`
    );
    // The engine reads the active document when the panel connects, so the
    // watcher only reports changes from now on.
    try {
      await this._deps.documents.start();
    } catch (error) {
      this.log(
        "error",
        `Couldn't watch for document changes, so the context won't follow the active document: ${error.message}`
      );
    }
    await this._refreshState();
  }

  // Asks the engine for its state, on each connection.
  async _refreshState() {
    try {
      const state = await this._connection.request(protocol.GET_STATE_METHOD);
      this._applyEngineState(state);
    } catch (error) {
      if (!this.connected) {
        return;
      }
      if (error.errorName === "method_not_found") {
        // An engine from before get_state is ready once it listens.
        this._applyEngineState({ state: protocol.EngineState.READY });
      } else {
        this.log("warn", `Couldn't get the engine's state: ${error.message}`);
      }
    }
  }

  _applyEngineState(state) {
    if (!state || typeof state !== "object") {
      return;
    }
    if (state.log_file) {
      this._logFile = state.log_file;
    }
    const startingUp = this._view.view === View.LOADING || this._view.view === View.PROGRESS;
    if (!startingUp) {
      // The context, or an error, is showing already.
      return;
    }
    if (state.state === protocol.EngineState.STARTING) {
      this._view.showProgress(state.progress, state.message);
    } else if (state.state === protocol.EngineState.READY) {
      // The engine can send the context's thumbnail before it says it's
      // ready, so keep it.
      this._view.showContextLoading({ keepThumbnail: true });
    }
  }

  async _onConnectFailed(error) {
    const rejectedWith = {
      invalid_token: protocol.CloseCode.INVALID_TOKEN,
      unsupported_protocol: protocol.CloseCode.UNSUPPORTED_PROTOCOL,
    }[error.errorName];
    if (rejectedWith) {
      // A rejected token or protocol won't change: don't try again.
      this._ended = true;
      this.log("error", error.message);
      this._view.showMessage(closeMessage(rejectedWith), { isError: true });
      return;
    }

    // The engine isn't listening: it's still starting, or it has failed.
    const status = await this._readStatus();
    if (this._showFinalStatus(status)) {
      return;
    }

    const now = this._timers.now();
    const key = status ? `${status.progress}|${status.message}` : "";
    if (this._waitingSince === null || key !== this._lastStatusKey) {
      this._waitingSince = now;
      this._lastStatusKey = key;
    }
    if (now - this._waitingSince >= STARTUP_TIMEOUT_MS) {
      if (!this._timedOut) {
        this._timedOut = true;
        this.log("error", `Couldn't connect to the engine: ${error.message}`);
        this._view.showError({
          message: "Flow Production Tracking didn't start in time.",
          logFile: this.logFile,
          canRetry: true,
        });
        await this._showEngineOutput();
      }
      this._scheduleRetry(SLOW_RETRY_INTERVAL_MS);
      return;
    }
    this._timedOut = false;
    if (status) {
      this._view.showProgress(status.progress, status.message);
    }
    this._scheduleRetry(RETRY_INTERVAL_MS);
  }

  _scheduleRetry(delay) {
    this._retryTimer = this._timers.setTimeout(() => {
      this._retryTimer = null;
      this.connect();
    }, delay);
  }

  async _readStatus() {
    const { statusFile, port } = this._environment;
    const status = await this._deps.readStatus(statusFile, port);
    if (status) {
      this._processLog = status.process_log || this._processLog;
      this._logFile = status.log_file || this._logFile;
    }
    return status;
  }

  // Shows a status the engine won't come back from. Returns true if it did.
  _showFinalStatus(status) {
    if (!status) {
      return false;
    }
    switch (status.state) {
      case protocol.StatusState.ERROR:
        this.log("error", status.message || "Flow Production Tracking couldn't start.");
        this._view.showError({
          message: status.message,
          stack: status.stack,
          logFile: this.logFile,
        });
        break;
      case protocol.StatusState.PYSIDE_UNAVAILABLE:
        this.log("error", `PySide isn't available for ${status.python || "the engine's Python"}.`);
        this._view.showPySideUnavailable({ python: status.python, logFile: this.logFile });
        break;
      case protocol.StatusState.STOPPED:
        this.log("info", "The engine has stopped.");
        this._view.showMessage(
          `Flow Production Tracking has stopped. To use it again, ${RELAUNCH}.`,
          { logFile: this.logFile }
        );
        break;
      default:
        return false;
    }
    this._ended = true;
    this._showEngineOutput();
    return true;
  }

  // Shows the engine process's output in the console, if the panel never
  // connected: it's then the only place the engine's messages are. The
  // engine can still be running after a timeout, so a later call, such as
  // for its final status, adds the output written since. Reads run one at a
  // time.
  _showEngineOutput() {
    this._outputRead = this._outputRead
      .then(() => this._readEngineOutput())
      .catch((error) => this.log("warn", `Couldn't show the engine's output: ${error.message || error}`));
    return this._outputRead;
  }

  async _readEngineOutput() {
    const path = this._processLog;
    if (this._everConnected || !path) {
      return;
    }
    let text;
    try {
      text = await this._deps.readTextFile(path);
    } catch (error) {
      this.log("warn", `Couldn't read the engine's output from ${path}: ${error.message}`);
      return;
    }
    // The engine only appends to its output: a different or shorter file
    // starts again.
    const more = path === this._outputPath && text.length >= this._outputShown;
    const added = more ? text.slice(this._outputShown) : text;
    this._outputPath = path;
    this._outputShown = text.length;
    if (!added.trim()) {
      return;
    }
    const heading = more ? "More of the engine's output" : "The engine's output";
    this._console.add(Source.PLUGIN, "info", `${heading}, from ${path}:`);
    this._console.addOutput(lastLines(added, MAX_OUTPUT_LINES));
  }

  _onClose(code, reason) {
    if (!this.connected) {
      // A failed connection attempt: _connect() handles it.
      return;
    }
    this.connected = false;
    this._ended = true;
    this._view.setBusy(false);
    this._deps.documents.stop();
    if (code === protocol.CloseCode.REPLACED) {
      this._view.showMessage(closeMessage(code, reason));
      return;
    }
    this._onEngineLost(code, reason);
  }

  async _onEngineLost(code, reason) {
    const status = await this._readStatus();
    if (this._showFinalStatus(status)) {
      return;
    }
    if (code === protocol.CloseCode.GOING_AWAY) {
      this.log("info", "The engine closed the connection.");
      this._view.showMessage(closeMessage(code, reason), { logFile: this.logFile });
      return;
    }
    this.log(
      "error",
      `The connection to the engine closed unexpectedly (close code ${code}${reason ? `: ${reason}` : ""}).`
    );
    this._view.showError({
      message: "Flow Production Tracking stopped unexpectedly.",
      logFile: this.logFile,
    });
  }

  _onNotification(method, params) {
    params = params || {};
    switch (method) {
      case "log_message":
        this._console.add(Source.ENGINE, params.level, String(params.message ?? ""));
        break;
      case "set_log_file_path":
        if (params.path) {
          this._logFile = params.path;
        }
        break;
      case protocol.SET_STATE_METHOD:
        this._applyEngineState(params);
        break;
      case "context_about_to_change":
        this._view.showContextLoading();
        break;
      case "set_context_display":
        this._warnUnsupportedHandlers(this._view.showContext(params.html));
        break;
      case "set_context_thumbnail":
        this._view.setThumbnail(params);
        break;
      case "set_unknown_context":
        this._view.showUnknownContext();
        break;
      case "set_commands":
        this._view.commandsReceived();
        break;
      case "suppress_document_events":
        this._deps.documents.suppress(Boolean(params.suppressed)).catch((error) =>
          this.log("error", `Couldn't change document event suppression: ${error.message}`)
        );
        break;
      default:
        this._deps.devConsole.log(`[Flow Production Tracking] Not handled yet: ${method}`);
    }
  }

  // A customized context_fields_display hook can return inline handlers that
  // ran in the CEP panel. Warns once about each.
  _warnUnsupportedHandlers(handlers) {
    for (const handler of handlers || []) {
      if (this._warnedHandlers.has(handler)) {
        continue;
      }
      this._warnedHandlers.add(handler);
      this.log(
        "warn",
        `The context display has an inline handler, which doesn't run in the UXP panel: ${handler}. ` +
          "Make links with the engine's get_panel_link instead."
      );
    }
  }

  _flushPendingLogs() {
    const pending = this._pendingLogs.splice(0);
    for (const { level, message } of pending) {
      this._connection.notify("log", { level, message });
    }
  }

  _clearRetry() {
    if (this._retryTimer !== null) {
      this._timers.clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }
}

module.exports = {
  MAX_PENDING_LOGS,
  PanelController,
  RETRY_INTERVAL_MS,
  SLOW_RETRY_INTERVAL_MS,
  STARTUP_TIMEOUT_MS,
  closeMessage,
};
