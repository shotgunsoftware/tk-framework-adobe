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
const photoshop = require("../photoshop.js");

const SHOT_A = "/projects/demo/shots/a/a_v001.psd";
const SHOT_B = "/projects/demo/shots/b/b_v001.psd";

function openTwoShots() {
  fakes.reset([
    { id: 1, name: "a_v001.psd", path: SHOT_A },
    { id: 2, name: "b_v001.psd", path: SHOT_B },
  ]);
}

describe("host info", () => {
  test("names the host as CEP did", () => {
    assert.deepEqual(photoshop.hostInfo(), {
      app: "PHSP",
      name: "Photoshop",
      version: "27.1.0",
    });
  });
});

describe("documents", () => {
  beforeEach(() => {
    fakes.reset([
      { id: 1, name: "a_v001.psd", path: SHOT_A },
      { id: 2, name: "Untitled-1", path: "", saved: false },
      { id: 3, name: "cloud.psdc", path: "cloud-document-id", cloudDocument: true },
    ]);
  });

  test("lists every open document in one call", () => {
    assert.deepEqual(photoshop.listDocuments(), [
      { id: 1, name: "a_v001.psd", path: SHOT_A, saved: true, active: true },
      { id: 2, name: "Untitled-1", path: null, saved: false, active: false },
      { id: 3, name: "cloud.psdc", path: null, saved: true, active: false },
    ]);
  });

  test("unsaved and cloud documents have no path", () => {
    fakes.photoshop.app.activeDocument = fakes.photoshop.app.documents[1];
    assert.equal(photoshop.getActiveDocument().path, null);
    fakes.photoshop.app.activeDocument = fakes.photoshop.app.documents[2];
    assert.equal(photoshop.getActiveDocument().path, null);
  });

  test("the active document is null when none is open", () => {
    fakes.reset([]);
    assert.equal(photoshop.getActiveDocument(), null);
    assert.deepEqual(photoshop.listDocuments(), []);
    fakes.photoshop.app._throwOnActiveDocument = true;
    assert.equal(photoshop.getActiveDocument(), null);
  });

  test("finds a document by id", () => {
    assert.equal(photoshop.findDocument(2).name, "Untitled-1");
    assert.equal(photoshop.findDocument(99), null);
  });
});

describe("DocumentWatcher", () => {
  let changes;
  let watcher;

  beforeEach(async () => {
    openTwoShots();
    changes = [];
    watcher = new photoshop.DocumentWatcher({
      onChange: (doc, event) => changes.push([doc && doc.path, event]),
      log: () => {},
    });
    await watcher.start();
  });

  test("listens for the document events", () => {
    assert.deepEqual(fakes.listeners[0].events, ["select", "open", "close", "save"]);
  });

  test("doesn't report the document that's active at start", () => {
    fakes.emit("select", { _target: [{ _ref: "document", _id: 1 }] });
    assert.deepEqual(changes, []);
  });

  test("reports a switch to another document once", () => {
    fakes.userActivates(2);
    fakes.userActivates(2);
    assert.deepEqual(changes, [[SHOT_B, "select"]]);
  });

  test("ignores selections of things other than documents", () => {
    fakes.photoshop.app.activeDocument = fakes.photoshop.app.documents[1];
    fakes.emit("select", { _target: [{ _ref: "layer", _name: "Layer 1" }] });
    assert.deepEqual(changes, []);
  });

  test("reports a new path after save as", () => {
    fakes.photoshop.app.documents[0].path = "/projects/demo/shots/a/a_v002.psd";
    fakes.emit("save");
    assert.deepEqual(changes, [["/projects/demo/shots/a/a_v002.psd", "save"]]);
  });

  test("reports the document that becomes active after a close", () => {
    fakes.photoshop.app.documents.shift();
    fakes.photoshop.app.activeDocument = fakes.photoshop.app.documents[0];
    fakes.emit("close");
    fakes.photoshop.app.documents.shift();
    fakes.photoshop.app.activeDocument = null;
    fakes.emit("close");
    assert.deepEqual(changes, [
      [SHOT_B, "close"],
      [null, "close"],
    ]);
  });

  test("reports an opened document", () => {
    const doc = new fakes.FakeDocument({ id: 3, name: "c.psd", path: "/c.psd" });
    fakes.photoshop.app.documents.push(doc);
    fakes.photoshop.app.activeDocument = doc;
    fakes.emit("open");
    assert.deepEqual(changes, [["/c.psd", "open"]]);
  });

  test("doesn't report changes while suppressed, or when suppression ends", () => {
    watcher.setSuppressed(true);
    fakes.userActivates(2);
    watcher.setSuppressed(false);
    // An event that arrives late, after suppression ended.
    fakes.emit("select", { _target: [{ _ref: "document", _id: 2 }] });
    assert.deepEqual(changes, []);
    fakes.userActivates(1);
    assert.deepEqual(changes, [[SHOT_A, "select"]]);
  });

  test("a switch away and back while suppressed reports nothing", () => {
    watcher.setSuppressed(true);
    fakes.userActivates(2);
    fakes.userActivates(1);
    watcher.setSuppressed(false);
    assert.deepEqual(changes, []);
    assert.equal(watcher.suppressed, false);
  });

  test("stops listening", async () => {
    await watcher.stop();
    assert.equal(fakes.listeners.length, 0);
    fakes.userActivates(2);
    assert.deepEqual(changes, []);
  });
});
