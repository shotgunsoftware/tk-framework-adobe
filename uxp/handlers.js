// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The Photoshop handlers the engine calls, and how they run. See PROTOCOL.md.
//
// Handlers that change Photoshop are "modal": they run one at a time, in the
// order the engine sent them, each in its own executeAsModal scope. Photoshop
// doesn't serialize modal scopes for us: one plugin's executeAsModal calls run
// at the same time, interleaving at each await. Read-only handlers run at once.

"use strict";

const { app } = require("photoshop");
const protocol = require("./protocol.js");
const photoshop = require("./photoshop.js");
const {
  MODAL_STATE_ERROR,
  PhotoshopBusyError,
  UserCancelledError,
  executeAsModalWithRetry,
  setEnvironment,
} = require("./extendscript.js");

// executeAsModal rejects with this error number when the user cancels from
// Photoshop's progress bar.
const USER_CANCELLED_ERROR = 2;

const COMMAND_NAME = "Flow Production Tracking";

// An error the plugin replies with. code is one of protocol.ErrorCode.
class HandlerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "HandlerError";
    this.code = code;
  }
}

// Runs functions one at a time, in the order they were added.
class SerialQueue {
  constructor() {
    this._tail = Promise.resolve();
  }

  run(fn) {
    const result = this._tail.then(() => fn());
    // Keep the queue going whatever the outcome.
    this._tail = result.catch(() => {});
    return result;
  }
}

function toHandlerError(error) {
  if (error instanceof HandlerError) {
    return error;
  }
  if (error instanceof PhotoshopBusyError || (error && error.number === MODAL_STATE_ERROR)) {
    return new HandlerError(protocol.ErrorCode.PHOTOSHOP_BUSY, new PhotoshopBusyError().message);
  }
  if (error instanceof UserCancelledError || (error && error.number === USER_CANCELLED_ERROR)) {
    return new HandlerError(protocol.ErrorCode.CANCELLED, "The operation was cancelled.");
  }
  return new HandlerError(
    protocol.ErrorCode.INTERNAL_ERROR,
    String((error && error.message) || error || "Unknown error.")
  );
}

function requireDocumentId(params) {
  const id = params && params.id;
  if (!Number.isInteger(id)) {
    throw new HandlerError(
      protocol.ErrorCode.INVALID_PARAMS,
      "A document id (an integer) is required."
    );
  }
  return id;
}

// The handler table. Each entry has run(params) and optionally modal: true.
//
// watcher: the DocumentWatcher, so a document change made here is reported,
// or not, the same way as one the user makes.
function createHandlers({ watcher }) {
  return {
    get_host_info: {
      run: () => photoshop.hostInfo(),
    },

    get_active_document: {
      run: () => photoshop.getActiveDocument(),
    },

    list_documents: {
      run: () => ({ documents: photoshop.listDocuments() }),
    },

    set_active_document: {
      modal: true,
      run: (params) => {
        const id = requireDocumentId(params);
        const doc = photoshop.findDocument(id);
        if (!doc) {
          throw new HandlerError(
            protocol.ErrorCode.DOCUMENT_NOT_FOUND,
            `No open document has the id ${id}. It might have been closed.`
          );
        }
        app.activeDocument = doc;
        // Photoshop might not send an event for a change made by a plugin.
        watcher.check("set_active_document");
        return photoshop.getActiveDocument();
      },
    },

    set_environment: {
      modal: true,
      run: async (params) => {
        const variables = params && params.variables;
        const valid =
          variables &&
          typeof variables === "object" &&
          !Array.isArray(variables) &&
          Object.keys(variables).every((name) => typeof variables[name] === "string");
        if (!valid) {
          throw new HandlerError(
            protocol.ErrorCode.INVALID_PARAMS,
            "variables must be an object of names and string values."
          );
        }
        await setEnvironment(variables, { inModalScope: true });
        return null;
      },
    },
  };
}

// Registers the handlers with the connection.
//
// options.queue: the SerialQueue for modal handlers.
// options.executeAsModal(fn, commandName): runs fn in a modal scope. Defaults
//   to executeAsModalWithRetry, which retries briefly while Photoshop is in a
//   modal state and then throws PhotoshopBusyError.
function registerHandlers(connection, handlers, options = {}) {
  const queue = options.queue || new SerialQueue();
  const executeAsModal = options.executeAsModal || executeAsModalWithRetry;

  for (const method of Object.keys(handlers)) {
    const handler = handlers[method];
    connection.setHandler(method, async (params) => {
      try {
        if (handler.modal) {
          return await queue.run(() =>
            executeAsModal(() => handler.run(params), COMMAND_NAME)
          );
        }
        return await handler.run(params);
      } catch (error) {
        throw toHandlerError(error);
      }
    });
  }
}

// Starts or stops suppressing document events in turn with the modal
// handlers. A handler the engine sent while suppressing still runs suppressed,
// even if the engine stopped waiting for it and ended suppression first.
//
// queue: the SerialQueue given to registerHandlers.
function queueSuppression(queue, watcher, suppressed) {
  return queue.run(() => watcher.setSuppressed(suppressed));
}

module.exports = {
  HandlerError,
  SerialQueue,
  USER_CANCELLED_ERROR,
  createHandlers,
  queueSuppression,
  registerHandlers,
  toHandlerError,
};
