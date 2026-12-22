// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Reads the engine process's status file, which says how the engine is doing
// while the plugin can't reach it: still starting, failed, or stopped. The
// launcher names the file in SHOTGUN_ADOBE_UXP_STATUS_FILE. See PROTOCOL.md.

"use strict";

const uxp = require("uxp");
const { StatusState } = require("./protocol.js");

// Reads a local text file. Needs the localFileSystem "fullAccess" permission.
// "file:" followed by the path works on Windows and macOS; encoding the path
// doesn't, because UXP encodes it again.
async function readTextFile(path) {
  const storage = uxp.storage;
  const entry = await storage.localFileSystem.getEntryWithUrl(`file:${path}`);
  return entry.read({ format: storage.formats.utf8 });
}

// The status in the file's text, or null if it isn't valid or was written
// for another port, for example by an earlier launch.
function parseStatus(text, port) {
  let status;
  try {
    status = JSON.parse(text);
  } catch {
    return null;
  }
  if (!status || typeof status !== "object" || Array.isArray(status)) {
    return null;
  }
  if (String(status.port) !== String(port)) {
    return null;
  }
  if (!Object.values(StatusState).includes(status.state)) {
    return null;
  }
  return status;
}

// Reads the status file. Resolves with the status, or null if there's no
// file, it can't be read, or it isn't for this port. Never rejects.
async function readStatus(path, port, readFile = readTextFile) {
  if (!path) {
    return null;
  }
  let text;
  try {
    text = await readFile(path);
  } catch {
    // Not written yet, or being replaced.
    return null;
  }
  return parseStatus(text, port);
}

// The last count lines of text.
function lastLines(text, count) {
  const lines = String(text || "").split(/\r?\n/);
  return lines.slice(Math.max(lines.length - count, 0)).join("\n");
}

module.exports = { lastLines, parseStatus, readStatus, readTextFile };
