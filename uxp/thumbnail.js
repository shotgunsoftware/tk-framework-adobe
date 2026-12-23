// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The context thumbnail's image source.
//
// The engine sends either a default thumbnail, as a path relative to the CEP
// panel's html folder ("../images/default_Shot_thumb_dark.png"), or the
// downloaded thumbnail's absolute path in Toolkit's cache. UXP can't show a
// bare absolute path (SG-45760): it needs a file: URL or a data URL.

"use strict";

const DEFAULT_THUMBNAIL = "images/default_Site_thumb_dark.png";

// The CEP panel's images folder, relative to its html folder.
const CEP_IMAGES = "../images/";

const MIME_TYPES = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

function isAbsolutePath(path) {
  return path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
}

// A file: URL for an absolute path, as B3 (SG-45760) checked it on Windows
// and macOS: forward slashes, and file:/// before a drive letter.
function fileUrl(path) {
  const slashes = path.replace(/\\/g, "/");
  return `file://${slashes.startsWith("/") ? "" : "/"}${slashes}`;
}

// The image source for the engine's thumb_path, or null if there's none.
function thumbnailSource(path) {
  if (!path) {
    return null;
  }
  const text = String(path);
  if (text.startsWith(CEP_IMAGES)) {
    return `images/${text.slice(CEP_IMAGES.length)}`;
  }
  return isAbsolutePath(text) ? fileUrl(text) : text;
}

function mimeType(path) {
  const extension = /\.([a-z0-9]+)$/i.exec(path);
  return (extension && MIME_TYPES[extension[1].toLowerCase()]) || "image/png";
}

function base64(bytes) {
  // In chunks: String.fromCharCode takes a limited number of arguments.
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}

// Reads a local image into a data URL, for when its file: URL doesn't load.
// Needs the localFileSystem "fullAccess" permission. "file:" followed by the
// bare path is what getEntryWithUrl accepts on both platforms (SG-45761).
async function readImageDataUrl(path) {
  // Required here, so the views can use this module without UXP.
  const storage = require("uxp").storage;
  const entry = await storage.localFileSystem.getEntryWithUrl(`file:${path}`);
  const data = await entry.read({ format: storage.formats.binary });
  return `data:${mimeType(path)};base64,${base64(new Uint8Array(data))}`;
}

module.exports = {
  DEFAULT_THUMBNAIL,
  fileUrl,
  readImageDataUrl,
  thumbnailSource,
};
