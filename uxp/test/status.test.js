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
const { describe, test } = require("node:test");

// Loaded first: it fakes the uxp module status.js requires.
const fakes = require("./fakes.js");
const { lastLines, parseStatus, readStatus, readTextFile } = require("../status.js");

describe("status file", () => {
  const status = { port: 4000, state: "error", message: "Failed", stack: "Traceback" };

  test("parseStatus accepts a status for this port", () => {
    assert.deepEqual(parseStatus(JSON.stringify(status), "4000"), status);
  });

  test("parseStatus ignores other ports, bad JSON and unknown states", () => {
    assert.equal(parseStatus(JSON.stringify(status), "4001"), null);
    assert.equal(parseStatus("{not json", "4000"), null);
    assert.equal(parseStatus("[]", "4000"), null);
    assert.equal(parseStatus(JSON.stringify({ port: 4000, state: "dancing" }), "4000"), null);
  });

  test("readStatus never rejects", async () => {
    const missing = async () => {
      throw new Error("Could not find an entry");
    };
    assert.equal(await readStatus("/logs/status.json", 4000, missing), null);
    assert.equal(await readStatus(null, 4000), null);
    const reader = async (path) => {
      assert.equal(path, "/logs/status.json");
      return JSON.stringify(status);
    };
    assert.deepEqual(await readStatus("/logs/status.json", 4000, reader), status);
  });

  test("readTextFile reads a file: URL", async () => {
    fakes.reset();
    fakes.files["C:\\logs\\process.log"] = "[INFO]: hello";
    assert.equal(await readTextFile("C:\\logs\\process.log"), "[INFO]: hello");
    assert.deepEqual(fakes.urlsRead, ["file:C:\\logs\\process.log"]);
  });

  test("lastLines", () => {
    assert.equal(lastLines("a\nb\nc", 2), "b\nc");
    assert.equal(lastLines("a\r\nb", 5), "a\nb");
    assert.equal(lastLines("", 2), "");
  });
});
