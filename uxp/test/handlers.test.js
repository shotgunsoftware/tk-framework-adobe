// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

"use strict";

const assert = require("node:assert/strict");
const { beforeEach, describe, test } = require("node:test");

const fakes = require("./fakes.js");
const { EngineConnection } = require("../connection.js");
const { PhotoshopBusyError } = require("../extendscript.js");
const handlers = require("../handlers.js");
const { DocumentWatcher } = require("../photoshop.js");
const { ErrorCode } = require("../protocol.js");

const SHOT_A = "/projects/demo/shots/a/a_v001.psd";
const SHOT_B = "/projects/demo/shots/b/b_v001.psd";

// Stands in for EngineConnection: keeps the registered handlers.
class FakeConnection {
  constructor() {
    this.handlers = new Map();
  }

  setHandler(method, handler) {
    this.handlers.set(method, handler);
  }

  call(method, params) {
    return this.handlers.get(method)(params);
  }
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

let changes;
let watcher;
let connection;

async function setUp(options) {
  fakes.reset([
    { id: 1, name: "a_v001.psd", path: SHOT_A },
    { id: 2, name: "b_v001.psd", path: SHOT_B },
  ]);
  changes = [];
  watcher = new DocumentWatcher({
    onChange: (doc, event) => changes.push([doc && doc.path, event]),
    log: () => {},
  });
  await watcher.start();
  connection = new FakeConnection();
  handlers.registerHandlers(connection, handlers.createHandlers({ watcher }), options);
}

describe("SerialQueue", () => {
  test("runs one function at a time, in order, whatever their outcome", async () => {
    const queue = new handlers.SerialQueue();
    const order = [];
    const gate = deferred();
    const first = queue.run(async () => {
      order.push("first starts");
      await gate.promise;
      order.push("first ends");
      throw new Error("first failed");
    });
    const second = queue.run(() => {
      order.push("second");
      return 2;
    });
    await Promise.resolve();
    gate.resolve();
    await assert.rejects(first, /first failed/);
    assert.equal(await second, 2);
    assert.deepEqual(order, ["first starts", "first ends", "second"]);
  });
});

describe("read-only handlers", () => {
  beforeEach(() => setUp());

  test("get_host_info", async () => {
    assert.deepEqual(await connection.call("get_host_info"), {
      app: "PHSP",
      name: "Photoshop",
      version: "27.1.0",
    });
  });

  test("get_active_document", async () => {
    assert.deepEqual(await connection.call("get_active_document"), {
      id: 1,
      name: "a_v001.psd",
      path: SHOT_A,
      saved: true,
      active: true,
    });
  });

  test("list_documents", async () => {
    const result = await connection.call("list_documents");
    assert.deepEqual(
      result.documents.map((doc) => [doc.id, doc.path, doc.active]),
      [
        [1, SHOT_A, true],
        [2, SHOT_B, false],
      ]
    );
  });

  test("don't open a modal scope", async () => {
    await connection.call("get_host_info");
    await connection.call("get_active_document");
    await connection.call("list_documents");
    assert.equal(fakes.photoshop.core.modalCalls, 0);
  });
});

describe("set_active_document", () => {
  beforeEach(() => setUp());

  test("activates the document in a modal scope and returns it", async () => {
    const result = await connection.call("set_active_document", { id: 2 });
    assert.equal(result.path, SHOT_B);
    assert.equal(fakes.photoshop.app.activeDocument.id, 2);
    assert.equal(fakes.photoshop.core.modalCalls, 1);
  });

  test("reports the switch like a user's when not suppressed", async () => {
    await connection.call("set_active_document", { id: 2 });
    // Photoshop's own event for the same switch isn't reported again.
    fakes.emit("select", { _target: [{ _ref: "document", _id: 2 }] });
    assert.deepEqual(changes, [[SHOT_B, "set_active_document"]]);
  });

  test("doesn't report Toolkit's own switches while suppressed", async () => {
    watcher.setSuppressed(true);
    await connection.call("set_active_document", { id: 2 });
    await connection.call("set_active_document", { id: 1 });
    await connection.call("set_active_document", { id: 2 });
    watcher.setSuppressed(false);
    fakes.emit("select", { _target: [{ _ref: "document", _id: 2 }] });
    assert.deepEqual(changes, []);
  });

  test("a switch queued while suppressed stays suppressed after suppression ends", async () => {
    // The engine suppresses, asks for a switch that waits for a modal scope,
    // stops waiting for it (a timeout), then ends suppression.
    const queue = new handlers.SerialQueue();
    const gate = deferred();
    await setUp({
      queue,
      executeAsModal: async (fn) => {
        await gate.promise;
        return fn();
      },
    });
    await handlers.queueSuppression(queue, watcher, true);
    const switching = connection.call("set_active_document", { id: 2 });
    const resuming = handlers.queueSuppression(queue, watcher, false);
    // Suppression ends after the switch, not when the engine asked.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(watcher.suppressed, true);
    gate.resolve();
    await Promise.all([switching, resuming]);
    assert.equal(fakes.photoshop.app.activeDocument.id, 2);
    assert.equal(watcher.suppressed, false);
    fakes.emit("select", { _target: [{ _ref: "document", _id: 2 }] });
    assert.deepEqual(changes, []);
  });

  test("fails for a document that isn't open", async () => {
    await assert.rejects(connection.call("set_active_document", { id: 99 }), {
      code: ErrorCode.DOCUMENT_NOT_FOUND,
      message: "No open document has the id 99. It might have been closed.",
    });
  });

  test("needs an integer id", async () => {
    for (const params of [undefined, {}, { id: "2" }, { id: 1.5 }]) {
      await assert.rejects(connection.call("set_active_document", params), {
        code: ErrorCode.INVALID_PARAMS,
      });
    }
  });
});

describe("set_environment", () => {
  beforeEach(() => setUp());

  test("runs $.setenv in the handler's modal scope", async () => {
    await connection.call("set_environment", {
      variables: { TANK_CONTEXT: 'say "hi"\u2028there' },
    });
    // One scope, the handler's: running the script doesn't open another.
    assert.equal(fakes.photoshop.core.modalCalls, 1);
    assert.equal(fakes.photoshop.action.batchPlayCalls.length, 1);
    assert.equal(
      fakes.files["fptr-extendscript.jsx"],
      '$.setenv("TANK_CONTEXT", "say \\"hi\\"\\u2028there");\n"ok";'
    );
  });

  test("needs an object of strings", async () => {
    for (const variables of [undefined, "x", ["x"], { A: 1 }]) {
      await assert.rejects(connection.call("set_environment", { variables }), {
        code: ErrorCode.INVALID_PARAMS,
      });
    }
  });
});

describe("modal handlers", () => {
  test("run one at a time, in order", async () => {
    const order = [];
    const gate = deferred();
    await setUp({
      executeAsModal: async (fn) => {
        order.push("scope opens");
        if (order.length === 1) {
          await gate.promise;
        }
        const result = await fn();
        order.push("scope closes");
        return result;
      },
    });
    const first = connection.call("set_active_document", { id: 2 });
    const second = connection.call("set_active_document", { id: 1 });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(order, ["scope opens"]);
    gate.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(order, ["scope opens", "scope closes", "scope opens", "scope closes"]);
    assert.equal(fakes.photoshop.app.activeDocument.id, 1);
  });

  test("retry while Photoshop is briefly in a modal state", async () => {
    await setUp();
    fakes.photoshop.core.modalErrors = [Object.assign(new Error("modal"), { number: 9 })];
    const result = await connection.call("set_active_document", { id: 2 });
    assert.equal(result.id, 2);
    assert.equal(fakes.photoshop.core.modalCalls, 2);
  });

  test("a failure doesn't block the next request", async () => {
    await setUp();
    await assert.rejects(connection.call("set_active_document", { id: 99 }));
    assert.equal((await connection.call("set_active_document", { id: 2 })).id, 2);
  });
});

describe("errors", () => {
  test("a busy Photoshop replies photoshop_busy", async () => {
    await setUp({
      executeAsModal: async () => {
        throw new PhotoshopBusyError();
      },
    });
    await assert.rejects(connection.call("set_active_document", { id: 2 }), {
      code: ErrorCode.PHOTOSHOP_BUSY,
      message: "Photoshop is busy. Close any open dialog or finish editing text, then try again.",
    });
  });

  test("a cancel replies cancelled", async () => {
    await setUp();
    fakes.photoshop.core.modalErrors = [Object.assign(new Error("user cancelled"), { number: 2 })];
    await assert.rejects(connection.call("set_active_document", { id: 2 }), {
      code: ErrorCode.CANCELLED,
    });
  });

  test("a cancelled script replies cancelled", async () => {
    await setUp();
    fakes.photoshop.action.batchPlayResult = [
      { _obj: "error", result: -128, message: "User cancelled the operation" },
    ];
    await assert.rejects(
      connection.call("set_environment", { variables: { TANK_CONTEXT: "x" } }),
      { code: ErrorCode.CANCELLED, message: "The operation was cancelled." }
    );
  });

  test("a failed script replies internal_error with its message", async () => {
    await setUp();
    fakes.photoshop.action.batchPlayResult = [
      { _obj: "error", result: -1, message: "Something broke." },
    ];
    await assert.rejects(
      connection.call("set_environment", { variables: { TANK_CONTEXT: "x" } }),
      { code: ErrorCode.INTERNAL_ERROR, message: "ExtendScript failed: Something broke." }
    );
  });

  test("anything else replies internal_error with its message", () => {
    const error = handlers.toHandlerError(new TypeError("Something broke."));
    assert.equal(error.code, ErrorCode.INTERNAL_ERROR);
    assert.equal(error.message, "Something broke.");
  });
});

describe("over the connection", () => {
  let socket;

  beforeEach(async () => {
    await setUp();
    global.WebSocket = fakes.FakeWebSocket;
    connection = new EngineConnection({
      log: () => {},
      onBusy: () => {},
      onClose: () => {},
      onNotification: () => {},
    });
    handlers.registerHandlers(connection, handlers.createHandlers({ watcher }));
    const connected = connection.connect(1234, "token", {});
    socket = fakes.FakeWebSocket.last;
    socket.open();
    socket.receive({ jsonrpc: "2.0", id: 1, result: { protocol_version: 1 } });
    await connected;
    socket.sent = [];
  });

  async function engineCalls(id, method, params) {
    socket.receive({ jsonrpc: "2.0", id, method, params });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return socket.sent.find((message) => message.id === id);
  }

  test("a handler's result is the reply", async () => {
    const reply = await engineCalls(7, "set_active_document", { id: 2 });
    assert.equal(reply.result.id, 2);
  });

  test("a handler's error keeps its code and name", async () => {
    const reply = await engineCalls(8, "set_active_document", { id: 99 });
    assert.equal(reply.error.code, ErrorCode.DOCUMENT_NOT_FOUND);
    assert.equal(reply.error.data.name, "document_not_found");
  });
});
