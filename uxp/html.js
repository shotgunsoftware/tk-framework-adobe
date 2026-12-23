// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Prepares the engine's HTML, from the context_fields_display hook, for the
// panel.
//
// UXP never runs inline event handlers (SG-45760), so links can't open with
// onclick. The engine's get_panel_link makes links for the CEP panel with
// onclick='sg_panel.Panel.open_external_url("<url>")'. Here, they and plain
// <a href="https://..."> links get a data-action attribute and their URL in
// data-url instead, for the panel's delegated click listener.

"use strict";

// The CEP panel's link handler, with the URL in quotes: the whole handler,
// so a custom handler that also calls it is reported, not made a link.
const OPEN_EXTERNAL_URL = /^\s*sg_panel\.Panel\.open_external_url\(\s*(["'])(.*?)\1\s*\)\s*;?\s*$/;

const ELEMENT_NODE = 1;

// The URL if text is an http or https URL, or null.
function webUrl(text) {
  const url = String(text || "").trim();
  return /^https?:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
}

// The URL an element links to: from the CEP panel's onclick handler, or from
// an <a>'s href. Null if there's none.
function linkUrl(element) {
  const onclick = element.getAttribute("onclick");
  if (onclick) {
    const match = OPEN_EXTERNAL_URL.exec(onclick);
    return match ? webUrl(match[2]) : null;
  }
  if (element.tagName === "A") {
    return webUrl(element.getAttribute("href"));
  }
  return null;
}

function* elements(node) {
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === ELEMENT_NODE) {
      yield child;
      yield* elements(child);
    }
  }
}

// Turns the links under root into elements with data-action set to action
// and their URL in data-url. Inline onclick handlers are removed: they would
// never run. Returns the handlers that weren't links, for a warning.
function prepareLinks(root, action) {
  const unsupported = [];
  for (const element of elements(root)) {
    const url = linkUrl(element);
    const onclick = element.getAttribute("onclick");
    if (onclick !== null) {
      element.removeAttribute("onclick");
      if (!url) {
        unsupported.push(onclick);
      }
    }
    if (url) {
      element.setAttribute("data-action", action);
      element.setAttribute("data-url", url);
      if (element.tagName === "A") {
        element.setAttribute("href", "#");
      }
    }
  }
  return unsupported;
}

module.exports = { linkUrl, prepareLinks, webUrl };
