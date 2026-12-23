// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Converts the engine's HTML to text for the panel.

"use strict";

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decodeEntity(match, name) {
  if (name[0] === "#") {
    const code =
      name[1] === "x" || name[1] === "X"
        ? parseInt(name.slice(2), 16)
        : parseInt(name.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : match;
  }
  return ENTITIES[name.toLowerCase()] || match;
}

// The text of the context display's HTML: tags are left out, with a line per
// row or line break and a space between cells. Until S3 (SG-45871) renders
// the HTML itself, the header shows this text.
function htmlToText(html) {
  const source = String(html || "");
  let text = "";
  let index = 0;
  while (index < source.length) {
    if (source[index] !== "<") {
      // As in HTML, line breaks in the source are spaces.
      text += /\s/.test(source[index]) ? " " : source[index];
      index += 1;
      continue;
    }
    const end = source.indexOf(">", index);
    if (end < 0) {
      break;
    }
    const tag = source.slice(index + 1, end).trim().toLowerCase();
    if (/^(br|\/p|\/div|\/tr|\/li|\/h\d)\b/.test(tag)) {
      text += "\n";
    } else if (/^\/t[dh]\b/.test(tag)) {
      text += " ";
    }
    index = end + 1;
  }
  return text
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, decodeEntity)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

module.exports = { htmlToText };
