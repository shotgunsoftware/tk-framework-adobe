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

const { panelDocument } = require("./dom.js");
const {
  LogConsole,
  Source,
  formatLine,
  normalizeLevel,
  parseLogOutput,
} = require("../logconsole.js");

function newConsole(options = {}) {
  const doc = panelDocument();
  const element = doc.getElementById("console-log");
  const logConsole = new LogConsole(Object.assign({ element, doc }, options));
  return { doc, element, logConsole };
}

describe("parseLogOutput", () => {
  test("reads each prefix as its level and removes it", () => {
    const { lines } = parseLogOutput(
      [
        "[DEBUG]: one",
        "[INFO]: two",
        "[WARNING]: three",
        "[ERROR]: four",
        "[CRITICAL]: five",
      ].join("\n")
    );
    assert.deepEqual(lines, [
      { level: "debug", message: "one" },
      { level: "info", message: "two" },
      { level: "warn", message: "three" },
      { level: "error", message: "four" },
      { level: "error", message: "five" },
    ]);
  });

  test("removes the [CRITICAL] prefix, which the CEP panel kept", () => {
    const { lines } = parseLogOutput("[CRITICAL]: The engine couldn't start.");
    assert.equal(lines[0].message, "The engine couldn't start.");
    assert.ok(!lines[0].message.includes("[CRITICAL]"));
  });

  test("lines without a prefix continue the previous level", () => {
    const { lines, level } = parseLogOutput(
      "[ERROR]: Traceback (most recent call last):\r\n  File \"x.py\", line 1\nValueError: bad\n"
    );
    assert.deepEqual(
      lines.map((line) => line.level),
      ["error", "error", "error"]
    );
    assert.equal(lines[1].message, '  File "x.py", line 1');
    assert.equal(level, "error");
    assert.equal(parseLogOutput("more", level).lines[0].level, "error");
  });

  test("splits messages written without a line break", () => {
    const { lines } = parseLogOutput("[DEBUG]: one[INFO]: two");
    assert.deepEqual(lines, [
      { level: "debug", message: "one" },
      { level: "info", message: "two" },
    ]);
  });

  test("skips empty lines", () => {
    assert.deepEqual(parseLogOutput("\n\n  \n").lines, []);
    assert.deepEqual(parseLogOutput(null).lines, []);
  });
});

test("normalizeLevel", () => {
  assert.equal(normalizeLevel("WARNING"), "warn");
  assert.equal(normalizeLevel("critical"), "error");
  assert.equal(normalizeLevel("debug"), "debug");
  assert.equal(normalizeLevel("verbose"), "info");
  assert.equal(normalizeLevel(undefined), "info");
});

describe("LogConsole", () => {
  test("shows each line with its source tag and level", () => {
    const { element, logConsole } = newConsole();
    logConsole.add(Source.ENGINE, "warn", "first\nsecond");
    logConsole.add(Source.PLUGIN, "debug", "third");
    const rows = element.byClass("log-line");
    assert.deepEqual(
      rows.map((row) => [row.className, row.byClass("log-source")[0].textContent, row.byClass("log-message")[0].textContent]),
      [
        ["log-line log-warn", "py", "first"],
        ["log-line log-warn", "py", "second"],
        ["log-line log-debug", "js", "third"],
      ]
    );
  });

  test("copies the whole log as text", () => {
    const { logConsole } = newConsole();
    logConsole.add(Source.ENGINE, "info", "Starting");
    logConsole.add(Source.PLUGIN, "error", "Failed");
    assert.equal(logConsole.text(), "py [INFO] Starting\njs [ERROR] Failed");
    assert.equal(formatLine({ source: "py", level: "warn", message: "x" }), "py [WARN] x");
  });

  test("keeps at most maxLines lines", () => {
    const { element, logConsole } = newConsole({ maxLines: 3 });
    for (let index = 1; index <= 5; index += 1) {
      logConsole.add(Source.ENGINE, "info", `line ${index}`);
    }
    assert.deepEqual(
      logConsole.lines.map((line) => line.message),
      ["line 3", "line 4", "line 5"]
    );
    assert.equal(element.byClass("log-line").length, 3);
    assert.equal(element.firstChild.byClass("log-message")[0].textContent, "line 3");
  });

  test("scrolls to the bottom on an error", () => {
    const { element, logConsole } = newConsole();
    logConsole.visible = true;
    for (let index = 0; index < 30; index += 1) {
      logConsole.add(Source.ENGINE, "info", `line ${index}`);
    }
    // The user scrolled up to read.
    element.scrollTop = 0;
    logConsole.add(Source.ENGINE, "info", "more");
    assert.equal(element.scrollTop, 0);
    logConsole.add(Source.ENGINE, "error", "failed");
    assert.equal(element.scrollTop, element.scrollHeight);
  });

  test("follows new lines while scrolled to the bottom", () => {
    const { element, logConsole } = newConsole();
    logConsole.visible = true;
    for (let index = 0; index < 30; index += 1) {
      logConsole.add(Source.ENGINE, "info", `line ${index}`);
    }
    assert.equal(element.scrollTop, element.scrollHeight);
  });

  test("addOutput parses the engine process's output", () => {
    const { logConsole } = newConsole();
    logConsole.addOutput("[INFO]: Loading\n[CRITICAL]: Failed\n  detail");
    assert.deepEqual(logConsole.lines, [
      { source: "py", level: "info", message: "Loading" },
      { source: "py", level: "error", message: "Failed" },
      { source: "py", level: "error", message: "  detail" },
    ]);
  });
});
