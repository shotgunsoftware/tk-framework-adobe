// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// The panel's states, ported from the CEP panel: loading, start-up progress,
// context loading, the context, unknown context, critical error, PySide
// unavailable, and messages about the connection.
//
// Everything is built with DOM methods and textContent. UXP never runs inline
// event handlers, so links and buttons carry a data-action attribute, handled
// by one delegated click listener (see PanelView.onAction).

"use strict";

const SUPPORT_URL = "https://www.autodesk.com/support";
const PYSIDE_URL = "https://doc.qt.io/qtforpython-6/";

const RELAUNCH = "quit Photoshop and launch it again from Flow Production Tracking";

const View = Object.freeze({
  LOADING: "loading",
  PROGRESS: "progress",
  CONTEXT_LOADING: "context-loading",
  CONTEXT: "context",
  UNKNOWN_CONTEXT: "unknown-context",
  ERROR: "error",
  PYSIDE_UNAVAILABLE: "pyside-unavailable",
  MESSAGE: "message",
});

// Actions that links and buttons trigger, in their data-action attribute.
const Action = Object.freeze({
  OPEN_URL: "open-url",
  OPEN_FILE: "open-file",
  SHOW_CONSOLE: "show-console",
  CLOSE_CONSOLE: "close-console",
  COPY_LOG: "copy-log",
  RETRY: "retry",
});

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

// The progress bar's width, in percent, or null for no bar.
function progressPercent(progress) {
  if (typeof progress !== "number" || !Number.isFinite(progress)) {
    return null;
  }
  return Math.round(Math.min(Math.max(progress, 0), 1) * 100);
}

class PanelView {
  // doc: the panel's document, with the elements in index.html.
  constructor(doc) {
    this._doc = doc;
    this._panel = doc.getElementById("panel");
    this._banner = doc.getElementById("banner");
    this._header = doc.getElementById("header");
    this._contents = doc.getElementById("contents");
    this._progress = doc.getElementById("progress");
    this._progressBar = doc.getElementById("progress-bar");
    this._info = doc.getElementById("info");
    this._console = doc.getElementById("console");
    this.view = null;
    this._busy = false;
    this._placeholder = null;
    this._fileFeedback = null;
  }

  // Calls handler(action, element) when a link or button with a
  // data-action attribute is clicked, in the panel or the console.
  onAction(handler) {
    this._doc.addEventListener("click", (event) => {
      let element = event.target;
      while (element && element !== this._doc.body) {
        const action = element.getAttribute && element.getAttribute("data-action");
        if (action) {
          event.preventDefault();
          handler(action, element);
          return;
        }
        element = element.parentNode;
      }
    });
  }

  // ---- states

  showLoading(message = "Loading Flow Production Tracking…") {
    this._reset(View.LOADING);
    this._contents.appendChild(this._logo("images/sg_logo_with_text.png", "logo-large"));
    this._setInfo(message);
  }

  // progress: from 0 to 1, or null for no bar.
  showProgress(progress, message) {
    if (this.view !== View.PROGRESS && this.view !== View.LOADING) {
      this._reset(View.PROGRESS);
      this._contents.appendChild(
        this._logo("images/sg_logo_with_text.png", "logo-large")
      );
    }
    this.view = View.PROGRESS;
    const percent = progressPercent(progress);
    this._show(this._progress, percent !== null);
    if (percent !== null) {
      this._progressBar.style.width = `${percent}%`;
    }
    this._setInfo(message || "Starting Flow Production Tracking…");
  }

  showContextLoading() {
    this._reset(View.CONTEXT_LOADING);
    this._setHeader("Loading context…");
    this._placeholder = this._text("p", "Loading commands…", "placeholder");
    this._contents.appendChild(this._placeholder);
  }

  // html: the context display from the engine's context_fields_display hook.
  showContext(html) {
    if (this.view !== View.CONTEXT_LOADING && this.view !== View.CONTEXT) {
      this._reset(View.CONTEXT);
    }
    this.view = View.CONTEXT;
    this._setHeader(htmlToText(html));
  }

  // The engine sent its commands. Showing them is S4 (SG-45872): for now,
  // only the placeholder goes.
  commandsReceived() {
    if (this._placeholder && this._placeholder.parentNode === this._contents) {
      this._contents.removeChild(this._placeholder);
    }
    this._placeholder = null;
  }

  showUnknownContext() {
    this._reset(View.UNKNOWN_CONTEXT);
    const box = this._element("div", "unknown-context");
    box.appendChild(this._logo("images/sg_logo.png", "logo-small"));
    const text = this._element("div");
    text.appendChild(this._text("p", "Integration disabled", "title"));
    text.appendChild(
      this._text(
        "p",
        "The active file can't be associated with a Flow Production Tracking " +
          "context. Try switching to another file, or restarting Photoshop."
      )
    );
    box.appendChild(text);
    this._contents.appendChild(box);
  }

  // A critical error: the engine failed to start, or stopped unexpectedly.
  // error: { message, stack, logFile, canRetry }.
  showError({ message, stack, logFile, canRetry = false }) {
    this._reset(View.ERROR);
    this._setBanner("Something went wrong.");
    const box = this._element("div", "container");
    box.appendChild(
      this._text("p", message || "Flow Production Tracking stopped unexpectedly.", "error-message")
    );
    box.appendChild(this._text("p", `To try again, ${RELAUNCH}.`));
    if (canRetry) {
      box.appendChild(this._button("Try again", Action.RETRY));
    }
    box.appendChild(
      this._paragraph([
        "If this keeps happening, contact Autodesk support at ",
        this._link(SUPPORT_URL, Action.OPEN_URL, { "data-url": SUPPORT_URL }),
        stack
          ? " with the error below and the steps that led to it."
          : " with the steps that led to it.",
      ])
    );
    if (stack) {
      box.appendChild(this._text("pre", stack, "stack"));
    }
    this._appendLogLinks(box, logFile);
    this._contents.appendChild(box);
  }

  // python: the interpreter the engine ran with.
  showPySideUnavailable({ python, logFile }) {
    this._reset(View.PYSIDE_UNAVAILABLE);
    this._setBanner("Couldn't find PySide.");
    const box = this._element("div", "container");
    box.appendChild(
      this._paragraph(
        [
          "Flow Production Tracking couldn't start because PySide isn't installed for ",
          python ? this._text("code", python) : "its Python",
          ".",
        ],
        "error-message"
      )
    );
    box.appendChild(
      this._paragraph([
        "Install PySide for that Python, then ",
        RELAUNCH,
        ". ",
        this._link("About PySide", Action.OPEN_URL, { "data-url": PYSIDE_URL }),
      ])
    );
    box.appendChild(
      this._paragraph([
        "If you think this is wrong, contact Autodesk support at ",
        this._link(SUPPORT_URL, Action.OPEN_URL, { "data-url": SUPPORT_URL }),
        ".",
      ])
    );
    this._appendLogLinks(box, logFile);
    this._contents.appendChild(box);
  }

  // A message about the connection, for example Photoshop not started from
  // Flow Production Tracking. options: { logFile, canRetry, isError }.
  showMessage(text, { logFile = null, canRetry = false, isError = false } = {}) {
    this._reset(View.MESSAGE);
    const box = this._element("div", "container");
    box.appendChild(this._text("p", text, isError ? "error-message" : "message"));
    if (canRetry) {
      box.appendChild(this._button("Try again", Action.RETRY));
    }
    this._appendLogLinks(box, logFile);
    this._contents.appendChild(box);
  }

  // Shows text under the log file link, for example when it couldn't open.
  // Does nothing if the current view has no log file link.
  showFileFeedback(text) {
    if (!this._fileFeedback) {
      return;
    }
    this._fileFeedback.textContent = text;
    this._show(this._fileFeedback, true);
  }

  // Shows or hides that the engine is taking long to reply.
  setBusy(busy) {
    this._busy = busy;
    if (this._isStartup()) {
      return;
    }
    this._setInfo(busy ? "Flow Production Tracking is busy…" : "");
  }

  // ---- the console

  showConsole(show) {
    this._show(this._console, show);
    this._show(this._panel, !show);
  }

  // ---- helpers

  _isStartup() {
    return this.view === View.LOADING || this.view === View.PROGRESS;
  }

  _reset(view) {
    this.view = view;
    this._fileFeedback = null;
    this._clear(this._banner);
    this._clear(this._header);
    this._clear(this._contents);
    this._show(this._banner, false);
    this._show(this._header, false);
    this._show(this._progress, false);
    this._setInfo(this._busy && !this._isStartup() ? "Flow Production Tracking is busy…" : "");
  }

  _setBanner(text) {
    this._banner.textContent = text;
    this._show(this._banner, true);
  }

  _setHeader(text) {
    this._header.textContent = text;
    this._show(this._header, true);
  }

  _setInfo(text) {
    this._info.textContent = text || "";
    this._show(this._info, Boolean(text));
  }

  _appendLogLinks(box, logFile) {
    if (logFile) {
      box.appendChild(this._text("p", "Attach this log file when you contact support:"));
      box.appendChild(
        this._paragraph(
          [this._link(logFile, Action.OPEN_FILE, { "data-path": logFile })],
          "log-file"
        )
      );
      this._fileFeedback = this._text("p", "", "link-feedback");
      this._show(this._fileFeedback, false);
      box.appendChild(this._fileFeedback);
    }
    box.appendChild(
      this._paragraph([this._link("Show the log console", Action.SHOW_CONSOLE)])
    );
  }

  _element(tag, className) {
    const element = this._doc.createElement(tag);
    if (className) {
      element.className = className;
    }
    return element;
  }

  _text(tag, text, className) {
    const element = this._element(tag, className);
    element.textContent = text;
    return element;
  }

  // A paragraph of strings and elements.
  _paragraph(parts, className) {
    const element = this._element("p", className);
    for (const part of parts) {
      element.appendChild(
        typeof part === "string" ? this._doc.createTextNode(part) : part
      );
    }
    return element;
  }

  _link(text, action, attributes = {}) {
    const link = this._text("a", text);
    link.setAttribute("href", "#");
    link.setAttribute("data-action", action);
    for (const name of Object.keys(attributes)) {
      link.setAttribute(name, attributes[name]);
    }
    return link;
  }

  _button(text, action) {
    const button = this._text("button", text);
    button.setAttribute("data-action", action);
    return button;
  }

  _logo(src, className) {
    const image = this._element("img", className);
    image.setAttribute("src", src);
    image.setAttribute("alt", "Flow Production Tracking");
    return image;
  }

  _clear(element) {
    while (element.firstChild) {
      element.removeChild(element.firstChild);
    }
  }

  // UXP's support for the hidden attribute varies, so use display.
  _show(element, show) {
    element.style.display = show ? "" : "none";
  }
}

module.exports = {
  Action,
  PYSIDE_URL,
  PanelView,
  SUPPORT_URL,
  View,
  htmlToText,
  progressPercent,
};
