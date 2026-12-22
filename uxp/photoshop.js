// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Photoshop's host information and documents, and the watcher that tells the
// engine when the active document changes.
//
// Documents are identified by Photoshop's document id. The engine gets plain
// descriptions of them (see describeDocument), never live objects.

"use strict";

const { action, app } = require("photoshop");
const uxp = require("uxp");

// Host application codes, as CEP named them.
const HOST_APP_CODES = { photoshop: "PHSP" };

// Photoshop events after which the active document, or its path, may have
// changed. "select" also fires for layers, tools and so on: only document
// selections count.
const DOCUMENT_EVENTS = ["select", "open", "close", "save"];

function hostInfo() {
  const name = String(uxp.host.name || "");
  return {
    app: HOST_APP_CODES[name.toLowerCase()] || name,
    name,
    version: String(app.version || uxp.host.version || ""),
  };
}

// A document's file path, or null if it has never been saved. Unsaved
// documents have an empty path in UXP, and cloud documents have an identifier
// that isn't a file path.
function documentPath(doc) {
  try {
    if (doc.cloudDocument) {
      return null;
    }
    return doc.path ? String(doc.path) : null;
  } catch {
    return null;
  }
}

function documentSaved(doc) {
  try {
    return Boolean(doc.saved);
  } catch {
    return false;
  }
}

function activeDocument() {
  try {
    return app.activeDocument || null;
  } catch {
    // Some Photoshop versions throw when no document is open.
    return null;
  }
}

function describeDocument(doc, activeId) {
  return {
    id: doc.id,
    name: String(doc.name),
    path: documentPath(doc),
    saved: documentSaved(doc),
    active: doc.id === activeId,
  };
}

function getActiveDocument() {
  const doc = activeDocument();
  return doc ? describeDocument(doc, doc.id) : null;
}

function listDocuments() {
  const active = activeDocument();
  const activeId = active ? active.id : null;
  // app.documents is array-like, not an array.
  return Array.from(app.documents, (doc) => describeDocument(doc, activeId));
}

function findDocument(id) {
  return Array.from(app.documents).find((doc) => doc.id === id) || null;
}

// Watches for changes to the active document, or to its path, and reports each
// change once. Changes are ignored while suppressed: the engine suppresses
// them while it changes documents itself.
class DocumentWatcher {
  // onChange(document, event): document is a description, or null when no
  // document is open; event is the Photoshop event that revealed the change.
  constructor({ onChange, log }) {
    this._onChange = onChange;
    this._log = log;
    this._listener = (event, descriptor) => this._onEvent(event, descriptor);
    this._lastKey = undefined;
    this._suppressed = false;
    this._started = false;
  }

  get suppressed() {
    return this._suppressed;
  }

  // Starts listening. The current active document is the starting point: it
  // isn't reported.
  async start() {
    if (this._started) {
      return;
    }
    this._started = true;
    this._lastKey = this._key(getActiveDocument());
    await action.addNotificationListener(DOCUMENT_EVENTS, this._listener);
  }

  async stop() {
    if (!this._started) {
      return;
    }
    this._started = false;
    await action.removeNotificationListener(DOCUMENT_EVENTS, this._listener);
  }

  // While suppressed, the watcher keeps track of the active document without
  // reporting it. Ending suppression takes the current active document as the
  // new starting point, so events that arrive late don't report the engine's
  // own changes.
  setSuppressed(suppressed) {
    if (!suppressed) {
      this.check("resume");
    }
    this._suppressed = Boolean(suppressed);
  }

  // Reports the active document if it changed since the last check.
  check(event) {
    let doc;
    try {
      doc = getActiveDocument();
    } catch (error) {
      this._log("warn", `Couldn't read the active document: ${error.message}`);
      return;
    }
    const key = this._key(doc);
    if (key === this._lastKey) {
      return;
    }
    this._lastKey = key;
    if (!this._suppressed) {
      this._onChange(doc, event);
    }
  }

  _onEvent(event, descriptor) {
    if (event === "select" && !isDocumentTarget(descriptor)) {
      return;
    }
    this.check(event);
  }

  _key(doc) {
    return doc ? `${doc.id}:${doc.path || ""}` : "";
  }
}

function isDocumentTarget(descriptor) {
  const target = descriptor && descriptor._target;
  const first = Array.isArray(target) ? target[0] : target;
  return Boolean(first) && first._ref === "document";
}

module.exports = {
  DOCUMENT_EVENTS,
  DocumentWatcher,
  describeDocument,
  findDocument,
  getActiveDocument,
  hostInfo,
  listDocuments,
};
