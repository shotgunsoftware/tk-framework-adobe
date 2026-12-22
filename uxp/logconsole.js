// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The panel's log console: the engine's and the plugin's log lines, tagged
// with where they came from and colored by level.
//
// UXP has no programmatic text selection, so there's no Select All: Copy
// copies the whole log.

"use strict";

// Where a line came from, as the CEP panel tagged them.
const Source = Object.freeze({
  ENGINE: "py",
  PLUGIN: "js",
});

const LEVELS = ["debug", "info", "warn", "error"];

// Lines kept; older ones are dropped.
const MAX_LINES = 2000;

// How close to the bottom, in pixels, counts as scrolled to the bottom.
const BOTTOM_SLACK = 8;

// The prefixes the engine process writes on its output, before its log lines
// can reach the panel. The CEP panel removed "[ERROR]: " from "[CRITICAL]: "
// lines, so they kept their prefix; each prefix here is removed whole.
const OUTPUT_PREFIXES = [
  ["[DEBUG]: ", "debug"],
  ["[INFO]: ", "info"],
  ["[WARNING]: ", "warn"],
  ["[ERROR]: ", "error"],
  ["[CRITICAL]: ", "error"],
];

// Splits at line breaks, and before a prefix in the middle of a line: some
// output is written without a line break.
const OUTPUT_SPLIT = /\r?\n|(?=\[(?:DEBUG|INFO|WARNING|ERROR|CRITICAL)\]: )/;

// One of LEVELS for a level name from either side, for example "WARNING" or
// "critical". Unknown levels are "info".
function normalizeLevel(level) {
  const name = String(level || "").toLowerCase();
  if (name === "warning") {
    return "warn";
  }
  if (name === "critical") {
    return "error";
  }
  return LEVELS.includes(name) ? name : "info";
}

// Splits the engine process's output into log lines. A line without a
// prefix, like a traceback's, continues the previous message and keeps its
// level.
//
// Returns { lines: [{ level, message }], level }, where level is the last
// line's, to carry on with.
function parseLogOutput(text, previousLevel = "info") {
  let level = normalizeLevel(previousLevel);
  const lines = [];
  for (let line of String(text || "").split(OUTPUT_SPLIT)) {
    const prefix = OUTPUT_PREFIXES.find(([marker]) => line.startsWith(marker));
    if (prefix) {
      line = line.slice(prefix[0].length);
      level = prefix[1];
    }
    if (line.trim()) {
      lines.push({ level, message: line });
    }
  }
  return { lines, level };
}

// A line as Copy puts it on the clipboard.
function formatLine(line) {
  return `${line.source} [${line.level.toUpperCase()}] ${line.message}`;
}

class LogConsole {
  // element: where the lines are shown.
  // doc: the document to create elements with.
  // maxLines: lines kept; older ones are dropped.
  constructor({ element, doc, maxLines = MAX_LINES }) {
    this._element = element;
    this._doc = doc;
    this._maxLines = maxLines;
    this._lines = [];
    this.visible = false;
  }

  get lines() {
    return this._lines.slice();
  }

  // Adds a message, a line per line of text. Scrolls to the bottom on an
  // error, or if the console was already showing the bottom.
  add(source, level, message) {
    level = normalizeLevel(level);
    const follow = level === "error" || this._atBottom();
    for (const text of String(message).split(/\r?\n/)) {
      if (text.trim()) {
        this._append({ source, level, message: text });
      }
    }
    while (this._lines.length > this._maxLines) {
      this._lines.shift();
      this._element.removeChild(this._element.firstChild);
    }
    if (follow) {
      this.scrollToBottom();
    }
  }

  // Adds the engine process's output, read from its log file.
  addOutput(text) {
    for (const line of parseLogOutput(text).lines) {
      this.add(Source.ENGINE, line.level, line.message);
    }
  }

  // The whole log as text, for the clipboard.
  text() {
    return this._lines.map(formatLine).join("\n");
  }

  scrollToBottom() {
    this._element.scrollTop = this._element.scrollHeight;
  }

  _atBottom() {
    const element = this._element;
    if (!this.visible) {
      // Scrolled to the bottom when the console opens.
      return false;
    }
    return element.scrollTop + element.clientHeight >= element.scrollHeight - BOTTOM_SLACK;
  }

  _append(line) {
    this._lines.push(line);
    const row = this._doc.createElement("div");
    row.className = `log-line log-${line.level}`;
    const tag = this._doc.createElement("span");
    tag.className = "log-source";
    tag.textContent = line.source;
    const text = this._doc.createElement("span");
    text.className = "log-message";
    text.textContent = line.message;
    row.appendChild(tag);
    row.appendChild(text);
    this._element.appendChild(row);
  }
}

module.exports = {
  LogConsole,
  MAX_LINES,
  Source,
  formatLine,
  normalizeLevel,
  parseLogOutput,
};
