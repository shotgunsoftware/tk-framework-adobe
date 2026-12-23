// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Fake "photoshop" and "uxp" modules for the unit tests, and a fake WebSocket.
//
// Require this file before any plugin module. The plugin modules keep the
// objects they require, so reset() changes the fakes in place.

"use strict";

const assert = require("node:assert/strict");
const Module = require("module");

class FakeDocument {
  constructor({ id, name, path = "", saved = true, cloudDocument = false }) {
    this.id = id;
    this.name = name;
    this.path = path;
    this.saved = saved;
    this.cloudDocument = cloudDocument;
  }
}

const listeners = [];

const photoshop = {
  app: {
    version: "27.1.0",
    documents: [],
    _activeDocument: null,
    _throwOnActiveDocument: false,
    get activeDocument() {
      if (this._throwOnActiveDocument) {
        throw new Error("No document.");
      }
      return this._activeDocument;
    },
    set activeDocument(doc) {
      this._activeDocument = doc;
    },
  },
  action: {
    batchPlayCalls: [],
    // Set to change what batchPlay returns.
    batchPlayResult: null,
    async addNotificationListener(events, callback) {
      listeners.push({ events, callback });
    },
    async removeNotificationListener(events, callback) {
      const index = listeners.findIndex((listener) => listener.callback === callback);
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    },
    async batchPlay(descriptors) {
      this.batchPlayCalls.push(descriptors);
      return this.batchPlayResult || [{ javaScriptMessage: "ok" }];
    },
  },
  core: {
    modalCalls: 0,
    // Set to make executeAsModal fail: an array of errors, thrown in turn.
    modalErrors: [],
    async executeAsModal(fn, options) {
      this.modalCalls += 1;
      if (this.modalErrors.length) {
        throw this.modalErrors.shift();
      }
      return fn({}, {});
    },
  },
};

const files = {};
// The URLs getEntryWithUrl was given.
const urlsRead = [];

const uxp = {
  host: { name: "Photoshop", version: "27.1.0" },
  versions: { plugin: "0.2.0" },
  entrypoints: { setup() {} },
  storage: {
    formats: { utf8: "utf8", binary: "binary" },
    localFileSystem: {
      async getDataFolder() {
        return {
          async createFile(name) {
            return {
              name,
              async write(text) {
                files[name] = text;
              },
            };
          },
        };
      },
      createSessionToken(file) {
        return `token-for-${file.name}`;
      },
      // Reads files from `files`, keyed by path, for "file:" URLs: text as
      // utf8, and bytes (a Uint8Array) as binary, which UXP returns as an
      // ArrayBuffer.
      async getEntryWithUrl(url) {
        urlsRead.push(url);
        const path = url.replace(/^file:/, "");
        if (!(path in files)) {
          throw new Error(`Could not find an entry of ${url}`);
        }
        const content = files[path];
        return {
          async read(options) {
            if (content instanceof Uint8Array) {
              assert.equal(options.format, "binary");
              return content.buffer.slice(
                content.byteOffset,
                content.byteOffset + content.byteLength
              );
            }
            assert.equal(options.format, "utf8");
            return content;
          },
        };
      },
    },
  },
};

const originalLoad = Module._load;
Module._load = function load(request, ...rest) {
  if (request === "photoshop") {
    return photoshop;
  }
  if (request === "uxp") {
    return uxp;
  }
  return originalLoad.call(this, request, ...rest);
};

// Resets the fakes, then opens the given documents. The first one is active.
function reset(documents = []) {
  photoshop.app.documents = documents.map((options) => new FakeDocument(options));
  photoshop.app._activeDocument = photoshop.app.documents[0] || null;
  photoshop.app._throwOnActiveDocument = false;
  photoshop.action.batchPlayCalls = [];
  photoshop.action.batchPlayResult = null;
  photoshop.core.modalCalls = 0;
  photoshop.core.modalErrors = [];
  listeners.length = 0;
  for (const name of Object.keys(files)) {
    delete files[name];
  }
  urlsRead.length = 0;
}

// Activates a document as the user would, and sends Photoshop's event.
function userActivates(id) {
  photoshop.app._activeDocument = photoshop.app.documents.find((doc) => doc.id === id);
  emit("select", { _target: [{ _ref: "document", _id: id }] });
}

function emit(event, descriptor = {}) {
  for (const listener of listeners.slice()) {
    if (listener.events.includes(event)) {
      listener.callback(event, descriptor);
    }
  }
}

// A WebSocket that records what the plugin sends. Tests call receive() to
// deliver a message from the engine.
class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    FakeWebSocket.last = this;
  }

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen();
  }

  send(text) {
    this.sent.push(JSON.parse(text));
  }

  receive(message) {
    this.onmessage({ data: JSON.stringify(message) });
  }

  close(code, reason) {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose({ code, reason });
  }
}
FakeWebSocket.CONNECTING = 0;
FakeWebSocket.OPEN = 1;
FakeWebSocket.CLOSED = 3;

module.exports = {
  FakeDocument,
  FakeWebSocket,
  emit,
  files,
  listeners,
  photoshop,
  reset,
  urlsRead,
  userActivates,
  uxp,
};
