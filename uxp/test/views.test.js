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

const fakes = require("./fakes.js");
const { panelDocument } = require("./dom.js");
const { lastLines, parseStatus, readStatus, readTextFile } = require("../status.js");
const {
  Action,
  PanelView,
  SUPPORT_URL,
  View,
  htmlToText,
  progressPercent,
} = require("../views.js");

const SHOT_HTML = `
  <table>
    <tr>
      <td class='sg_label_td'>Shot:</td>
      <td class='sg_value_td'><a href='#' onclick='x()'>sh010</a></td>
    </tr>
    <tr>
      <td class='sg_label_td'>Sequence:</td>
      <td class='sg_value_td'>Tom &amp; Jerry&#39;s &lt;seq&gt;</td>
    </tr>
  </table>`;

function newView() {
  const doc = panelDocument();
  return { doc, view: new PanelView(doc), el: (id) => doc.getElementById(id) };
}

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

test("htmlToText keeps the context's text, a line per row", () => {
  assert.equal(htmlToText(SHOT_HTML), "Shot: sh010\nSequence: Tom & Jerry's <seq>");
  assert.equal(htmlToText("Site:<br>demo"), "Site:\ndemo");
  assert.equal(htmlToText("unclosed <b"), "unclosed");
  assert.equal(htmlToText(null), "");
});

test("progressPercent", () => {
  assert.equal(progressPercent(0.25), 25);
  assert.equal(progressPercent(2), 100);
  assert.equal(progressPercent(-1), 0);
  assert.equal(progressPercent(null), null);
  assert.equal(progressPercent(Number.NaN), null);
});

describe("PanelView", () => {
  test("loading", () => {
    const { view, el } = newView();
    view.showLoading();
    assert.equal(view.view, View.LOADING);
    assert.equal(el("contents").byTag("img")[0].getAttribute("src"), "images/sg_logo_with_text.png");
    assert.equal(el("info").textContent, "Loading Flow Production Tracking…");
    assert.ok(el("info").visible);
    assert.ok(!el("progress").visible);
  });

  test("start-up progress", () => {
    const { view, el } = newView();
    view.showLoading();
    view.showProgress(0.5, "Loading apps…");
    assert.equal(view.view, View.PROGRESS);
    assert.ok(el("progress").visible);
    assert.equal(el("progress-bar").style.width, "50%");
    assert.equal(el("info").textContent, "Loading apps…");
    // The logo isn't added again.
    assert.equal(el("contents").byTag("img").length, 1);
    view.showProgress(null, null);
    assert.ok(!el("progress").visible);
    assert.equal(el("info").textContent, "Starting Flow Production Tracking…");
  });

  test("context loading, then the context", () => {
    const { view, el } = newView();
    view.showProgress(0.9, "Almost");
    view.showContextLoading();
    assert.equal(view.view, View.CONTEXT_LOADING);
    assert.equal(el("header").textContent, "Loading context…");
    assert.equal(el("contents").textContent, "Loading commands…");
    assert.ok(!el("progress").visible);
    assert.ok(!el("info").visible);

    view.showContext(SHOT_HTML);
    assert.equal(view.view, View.CONTEXT);
    assert.equal(el("header").textContent, "Shot: sh010\nSequence: Tom & Jerry's <seq>");
    assert.equal(el("contents").textContent, "Loading commands…");
    view.commandsReceived();
    assert.equal(el("contents").textContent, "");
  });

  test("unknown context", () => {
    const { view, el } = newView();
    view.showUnknownContext();
    assert.equal(view.view, View.UNKNOWN_CONTEXT);
    assert.match(el("contents").textContent, /^Integration disabled/);
    assert.match(el("contents").textContent, /can't be associated with a Flow Production Tracking context/);
    assert.ok(!el("header").visible);
  });

  test("critical error with a stack trace and the log file", () => {
    const { view, el } = newView();
    view.showError({
      message: "Flow Production Tracking couldn't start: bad config",
      stack: "Traceback (most recent call last):\n  ...",
      logFile: "/logs/tk-photoshopcc.log",
    });
    assert.equal(view.view, View.ERROR);
    assert.equal(el("banner").textContent, "Something went wrong.");
    assert.ok(el("banner").visible);
    const contents = el("contents");
    assert.equal(contents.byClass("error-message")[0].textContent, "Flow Production Tracking couldn't start: bad config");
    assert.equal(contents.byClass("stack")[0].textContent, "Traceback (most recent call last):\n  ...");
    assert.match(contents.textContent, /with the error below and the steps that led to it/);

    const links = contents.byTag("a");
    const support = links.find((link) => link.getAttribute("data-action") === Action.OPEN_URL);
    assert.equal(support.getAttribute("data-url"), SUPPORT_URL);
    const logLink = links.find((link) => link.getAttribute("data-action") === Action.OPEN_FILE);
    assert.equal(logLink.getAttribute("data-path"), "/logs/tk-photoshopcc.log");
    assert.equal(logLink.textContent, "/logs/tk-photoshopcc.log");
    assert.ok(links.some((link) => link.getAttribute("data-action") === Action.SHOW_CONSOLE));
    assert.equal(contents.byTag("button").length, 0);
  });

  test("feedback under the log file link", () => {
    const { view, el } = newView();
    // Nothing to show it under yet.
    view.showLoading();
    view.showFileFeedback("Ignored");
    assert.equal(el("contents").byClass("link-feedback").length, 0);

    view.showError({ message: "Failed", logFile: "/logs/tk-photoshopcc.log" });
    const feedback = el("contents").byClass("link-feedback")[0];
    assert.ok(!feedback.visible);
    view.showFileFeedback("Couldn't open the log file.");
    assert.ok(feedback.visible);
    assert.equal(feedback.textContent, "Couldn't open the log file.");

    // A view without a log file link ignores it.
    view.showMessage("Stopped.");
    view.showFileFeedback("Ignored");
    assert.doesNotMatch(el("contents").textContent, /Ignored/);
  });

  test("critical error without a stack trace", () => {
    const { view, el } = newView();
    view.showError({ canRetry: true });
    const contents = el("contents");
    assert.equal(contents.byClass("error-message")[0].textContent, "Flow Production Tracking stopped unexpectedly.");
    assert.equal(contents.byClass("stack").length, 0);
    assert.match(contents.textContent, /with the steps that led to it\./);
    assert.equal(contents.byTag("button")[0].getAttribute("data-action"), Action.RETRY);
    // No log file known yet: only the console link.
    assert.ok(!contents.byTag("a").some((link) => link.getAttribute("data-action") === Action.OPEN_FILE));
  });

  test("PySide unavailable", () => {
    const { view, el } = newView();
    view.showPySideUnavailable({ python: "/usr/bin/python3", logFile: "/logs/process.log" });
    assert.equal(view.view, View.PYSIDE_UNAVAILABLE);
    assert.equal(el("banner").textContent, "Couldn't find PySide.");
    const contents = el("contents");
    assert.match(contents.textContent, /PySide isn't installed for \/usr\/bin\/python3\./);
    assert.equal(contents.byTag("code")[0].textContent, "/usr/bin/python3");
    const urls = contents.byTag("a").map((link) => link.getAttribute("data-url")).filter(Boolean);
    assert.ok(urls.includes(SUPPORT_URL));
    assert.equal(urls.length, 2);
  });

  test("a new state clears the previous one", () => {
    const { view, el } = newView();
    view.showError({ message: "Failed" });
    view.showMessage("Another Flow Production Tracking panel connected instead of this one.");
    assert.equal(view.view, View.MESSAGE);
    assert.ok(!el("banner").visible);
    assert.equal(el("contents").byClass("message")[0].textContent, "Another Flow Production Tracking panel connected instead of this one.");
  });

  test("busy shows in the footer once started", () => {
    const { view, el } = newView();
    view.showLoading();
    view.setBusy(true);
    assert.equal(el("info").textContent, "Loading Flow Production Tracking…");
    view.showContextLoading();
    assert.equal(el("info").textContent, "Flow Production Tracking is busy…");
    view.setBusy(false);
    assert.ok(!el("info").visible);
  });

  test("the console replaces the panel while it's open", () => {
    const { view, el } = newView();
    view.showConsole(true);
    assert.ok(el("console").visible);
    assert.ok(!el("panel").visible);
    view.showConsole(false);
    assert.ok(!el("console").visible);
    assert.ok(el("panel").visible);
  });

  test("clicks on links and buttons run their action", () => {
    const { doc, view, el } = newView();
    const actions = [];
    view.onAction((action, element) => actions.push([action, element.getAttribute("data-path")]));
    view.showError({ message: "Failed", logFile: "/logs/a.log" });
    const logLink = el("contents").byTag("a").find((link) => link.getAttribute("data-path"));
    const event = logLink.click();
    assert.deepEqual(actions, [[Action.OPEN_FILE, "/logs/a.log"]]);
    assert.ok(event.defaultPrevented);
    // A click on text inside an action element counts too, and other clicks
    // do nothing.
    el("contents").byClass("error-message")[0].click();
    doc.body.click();
    assert.equal(actions.length, 1);
  });
});
