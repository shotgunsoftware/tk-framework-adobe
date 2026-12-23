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
// Everything is built with DOM methods and textContent, except the context
// display, which is HTML from the engine's context_fields_display hook. UXP
// never runs inline event handlers, so links and buttons carry a data-action
// attribute, handled by one delegated click listener (see PanelView.onAction).

"use strict";

const { prepareLinks, webUrl } = require("./html.js");
const { DEFAULT_THUMBNAIL, thumbnailSource } = require("./thumbnail.js");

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

// The progress bar's width, in percent, or null for no bar.
function progressPercent(progress) {
  if (typeof progress !== "number" || !Number.isFinite(progress)) {
    return null;
  }
  return Math.round(Math.min(Math.max(progress, 0), 1) * 100);
}

class PanelView {
  // doc: the panel's document, with the elements in index.html.
  // readImage(path): resolves with a data URL for a local image, for
  // thumbnails whose file: URL doesn't load. Without it, they show the
  // default thumbnail.
  constructor(doc, { readImage = null } = {}) {
    this._doc = doc;
    this._readImage = readImage;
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
    // The context thumbnail: { path, url } from the engine, kept across
    // set_context_display, which can come before or after it.
    this._thumbnail = null;
    this._thumbnailBox = null;
    this._fields = null;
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
    // A new connection: the engine sends the context's thumbnail again.
    this._thumbnail = null;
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

  // keepThumbnail: keep a thumbnail that arrived first, as it can while the
  // panel starts up. A context change clears it.
  showContextLoading({ keepThumbnail = false } = {}) {
    this._reset(View.CONTEXT_LOADING);
    if (!keepThumbnail) {
      this._thumbnail = null;
    }
    this._buildHeader();
    this._fields.textContent = "Loading context…";
    this._placeholder = this._text("p", "Loading commands…", "placeholder");
    this._contents.appendChild(this._placeholder);
  }

  // html: the context display from the engine's context_fields_display hook,
  // or the error text when the engine couldn't query the context's fields.
  // Returns the inline handlers that aren't links, which never run in UXP.
  showContext(html) {
    if (!this._hasHeader()) {
      this._reset(View.CONTEXT);
      this._buildHeader();
    }
    this.view = View.CONTEXT;
    // The engine's HTML, from the local engine the panel authenticated with.
    // UXP runs neither scripts nor inline handlers in it.
    this._fields.innerHTML = String(html ?? "");
    return prepareLinks(this._fields, Action.OPEN_URL);
  }

  // thumbnail: { thumb_path, url } from the engine. thumb_path is a default
  // thumbnail or the downloaded one; url opens the context's entity.
  setThumbnail(thumbnail) {
    this._thumbnail = {
      path: (thumbnail && thumbnail.thumb_path) || null,
      url: webUrl(thumbnail && thumbnail.url),
    };
    if (this._hasHeader()) {
      this._renderThumbnail();
    }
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
    this._thumbnailBox = null;
    this._fields = null;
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

  _hasHeader() {
    return (
      (this.view === View.CONTEXT_LOADING || this.view === View.CONTEXT) &&
      this._fields !== null
    );
  }

  // The context header: the thumbnail, and the context's fields beside it.
  _buildHeader() {
    this._thumbnailBox = this._element("div", "context-thumbnail");
    this._fields = this._element("div", "context-fields");
    this._header.appendChild(this._thumbnailBox);
    this._header.appendChild(this._fields);
    this._show(this._header, true);
    this._renderThumbnail();
  }

  _renderThumbnail() {
    const thumbnail = this._thumbnail || { path: null, url: null };
    const image = this._element("img", "context-thumbnail-image");
    image.setAttribute("alt", "");
    const source = thumbnailSource(thumbnail.path) || DEFAULT_THUMBNAIL;
    image.setAttribute("src", source);
    if (source.startsWith("file:")) {
      // B3 (SG-45760) showed file: URLs load, but didn't try paths with
      // spaces or other special characters. If one doesn't load, read the
      // file into a data URL instead, or show the default thumbnail. A
      // corrupt file fails as a data URL too: then show the default, and
      // stop there if even the default fails.
      let failed = false;
      image.addEventListener("error", () => {
        if (!failed) {
          failed = true;
          this._onThumbnailError(image, thumbnail.path);
        } else if (image.getAttribute("src") !== DEFAULT_THUMBNAIL) {
          image.setAttribute("src", DEFAULT_THUMBNAIL);
        }
      });
    }

    let content = image;
    if (thumbnail.url) {
      content = this._element("a");
      content.setAttribute("href", "#");
      content.setAttribute("data-action", Action.OPEN_URL);
      content.setAttribute("data-url", thumbnail.url);
      content.setAttribute("title", "Open in Flow Production Tracking");
      content.appendChild(image);
    }
    this._clear(this._thumbnailBox);
    this._thumbnailBox.appendChild(content);
  }

  _onThumbnailError(image, path) {
    const fallback = () => image.setAttribute("src", DEFAULT_THUMBNAIL);
    if (!this._readImage) {
      fallback();
      return;
    }
    this._readImage(path).then(
      (dataUrl) => image.setAttribute("src", dataUrl),
      fallback
    );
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
  progressPercent,
};
