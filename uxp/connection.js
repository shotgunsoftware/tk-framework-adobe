// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The plugin's connection to the Python engine: a WebSocket client speaking
// JSON-RPC 2.0, one message per text frame. See PROTOCOL.md.
//
// Keepalive is left to the engine's WebSocket ping frames, which UXP answers
// outside plugin JS. The plugin never drops the connection for a slow engine:
// after BUSY_AFTER_MS without a reply it reports the engine as busy.

"use strict";

const protocol = require("./protocol.js");

const BUSY_AFTER_MS = 10000;

class EngineError extends Error {
  constructor(error) {
    super((error && error.message) || "Unknown error.");
    this.name = "EngineError";
    this.code = error && error.code;
    this.errorName = error && error.data && error.data.name;
  }
}

class EngineConnection {
  // callbacks:
  //   onNotification(method, params): a notification from the engine.
  //   onClose(code, reason): the connection closed.
  //   onBusy(busy): true when a request has waited BUSY_AFTER_MS, false when
  //     no request is waiting that long any more.
  //   log(level, message): plugin-side logging.
  constructor(callbacks) {
    this._callbacks = callbacks;
    this._socket = null;
    this._nextId = 1;
    this._pending = new Map();
    this._handlers = new Map();
    this.handshake = null;
  }

  // Registers the handler for requests from the engine. The handler receives
  // the params and returns a result or a promise of one.
  setHandler(method, handler) {
    this._handlers.set(method, handler);
  }

  get isOpen() {
    return Boolean(this._socket) && this._socket.readyState === WebSocket.OPEN;
  }

  // Connects and sends the handshake. Resolves with the engine's reply, rejects
  // if the connection fails or the engine rejects the handshake.
  connect(port, token, hello) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const fail = (error) => {
        if (!settled) {
          settled = true;
          reject(error);
        }
      };

      let socket;
      try {
        socket = new WebSocket(`ws://localhost:${port}`);
      } catch (error) {
        fail(error);
        return;
      }
      this._socket = socket;

      socket.onopen = () => {
        const params = Object.assign({}, hello, {
          protocol_versions: protocol.PROTOCOL_VERSIONS,
          token,
        });
        this.request(protocol.HANDSHAKE_METHOD, params).then(
          (result) => {
            this.handshake = result;
            settled = true;
            resolve(result);
          },
          (error) => fail(error)
        );
      };

      socket.onmessage = (event) => this._onMessage(event.data);

      socket.onerror = () => {
        fail(new Error(`Couldn't connect to the engine on port ${port}.`));
      };

      socket.onclose = (event) => {
        const reason = event.reason || "";
        this._failPending(
          new Error(`The connection to the engine closed (${event.code}). ${reason}`)
        );
        this._socket = null;
        fail(new Error(reason || `The connection closed (${event.code}).`));
        this._callbacks.onClose(event.code, reason);
      };
    });
  }

  // Calls a method in the engine. Resolves with its result, rejects with an
  // EngineError if the engine replies with an error.
  request(method, params) {
    if (!this.isOpen) {
      return Promise.reject(new Error("Not connected to the engine."));
    }
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const pending = { reject, resolve, busy: false };
      pending.timer = setTimeout(() => {
        pending.busy = true;
        this._updateBusy();
      }, BUSY_AFTER_MS);
      this._pending.set(id, pending);
      this._send(protocol.makeRequest(id, method, params));
    });
  }

  notify(method, params) {
    if (this.isOpen) {
      this._send(protocol.makeNotification(method, params));
    }
  }

  close() {
    if (this._socket) {
      this._socket.close(1000, "The plugin closed the connection.");
    }
  }

  _send(message) {
    this._socket.send(JSON.stringify(message));
  }

  _onMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch (error) {
      this._callbacks.log("error", `Invalid message from the engine: ${error.message}`);
      return;
    }
    if (!message || typeof message !== "object") {
      return;
    }

    if (typeof message.method === "string") {
      if (message.id === undefined) {
        this._callbacks.onNotification(message.method, message.params);
      } else {
        this._handleRequest(message);
      }
      return;
    }

    const pending = this._pending.get(message.id);
    if (!pending) {
      return;
    }
    this._settle(message.id, pending);
    if (message.error) {
      pending.reject(new EngineError(message.error));
    } else {
      pending.resolve(message.result);
    }
  }

  async _handleRequest(message) {
    const handler = this._handlers.get(message.method);
    if (!handler) {
      this._send(
        protocol.makeError(
          message.id,
          protocol.ErrorCode.METHOD_NOT_FOUND,
          `Unknown method: ${message.method}`
        )
      );
      return;
    }
    try {
      const result = await handler(message.params);
      if (this.isOpen) {
        this._send(protocol.makeResult(message.id, result));
      }
    } catch (error) {
      if (this.isOpen) {
        const code =
          error && typeof error.code === "number"
            ? error.code
            : protocol.ErrorCode.INTERNAL_ERROR;
        this._send(protocol.makeError(message.id, code, String(error.message || error)));
      }
    }
  }

  _settle(id, pending) {
    clearTimeout(pending.timer);
    this._pending.delete(id);
    if (pending.busy) {
      this._updateBusy();
    }
  }

  _failPending(error) {
    for (const [id, pending] of this._pending) {
      this._settle(id, pending);
      pending.reject(error);
    }
  }

  _updateBusy() {
    const busy = [...this._pending.values()].some((pending) => pending.busy);
    this._callbacks.onBusy(busy);
  }
}

module.exports = { EngineConnection, EngineError };
