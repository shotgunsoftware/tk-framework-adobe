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
  Action,
  PanelView,
  SUPPORT_URL,
  View,
  progressPercent,
} = require("../views.js");

const SITE = "https://example.shotgrid.autodesk.com";
const SHOT_URL = `${SITE}/detail/Shot/1`;

// As tk-photoshopcc's default context_fields_display hook returns it, with a
// customized cell whose inline handler can't run in UXP.
const SHOT_HTML = `
  <table>
    <tr>
      <td class='sg_label_td'>Shot:</td>
      <td class='sg_value_td'>
        <a href='#' class='sg_value_link'
           onclick='sg_panel.Panel.open_external_url("${SHOT_URL}")'>sh010</a>
      </td>
    </tr>
    <tr>
      <td class='sg_label_td'>Sequence:</td>
      <td class='sg_value_td' onclick='x()'>Tom &amp; Jerry&#39;s &lt;seq&gt;</td>
    </tr>
  </table>`;

function newView(options) {
  const doc = panelDocument();
  return { doc, view: new PanelView(doc, options), el: (id) => doc.getElementById(id) };
}

// The header's thumbnail image, and the link around it if there's one.
function thumbnail(el) {
  const [image] = el("header").byClass("context-thumbnail-image");
  const link = image.parentNode.tagName === "A" ? image.parentNode : null;
  return { image, src: image.getAttribute("src"), url: link && link.getAttribute("data-url") };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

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
    assert.ok(el("header").visible);
    assert.equal(el("header").byClass("context-fields")[0].textContent, "Loading context…");
    assert.deepEqual(thumbnail(el), {
      image: thumbnail(el).image,
      src: "images/default_Site_thumb_dark.png",
      url: null,
    });
    assert.equal(el("contents").textContent, "Loading commands…");
    assert.ok(!el("progress").visible);
    assert.ok(!el("info").visible);

    assert.deepEqual(view.showContext(SHOT_HTML), ["x()"]);
    assert.equal(view.view, View.CONTEXT);
    const fields = el("header").byClass("context-fields")[0];
    assert.equal(fields.byClass("sg_label_td").length, 2);
    assert.match(fields.textContent, /Tom & Jerry's <seq>/);
    const [link] = fields.byTag("a");
    assert.equal(link.textContent, "sh010");
    assert.equal(link.getAttribute("data-action"), Action.OPEN_URL);
    assert.equal(link.getAttribute("data-url"), SHOT_URL);
    assert.equal(fields.byClass("sg_value_td")[1].getAttribute("onclick"), null);
    assert.equal(el("contents").textContent, "Loading commands…");
    view.commandsReceived();
    assert.equal(el("contents").textContent, "");
  });

  test("the context's thumbnail, before or after its fields", () => {
    const { view, el } = newView();
    view.showContextLoading();
    // The engine sends default thumbnails before the fields.
    view.setThumbnail({ thumb_path: "../images/default_Shot_thumb_dark.png", url: SHOT_URL });
    assert.equal(thumbnail(el).src, "images/default_Shot_thumb_dark.png");
    view.showContext(SHOT_HTML);
    assert.equal(thumbnail(el).src, "images/default_Shot_thumb_dark.png");
    assert.equal(thumbnail(el).url, SHOT_URL);

    // And a downloaded thumbnail after them.
    view.setThumbnail({ thumb_path: "/cache/thumbs/sh010.jpg", url: SHOT_URL, image: null });
    assert.equal(thumbnail(el).src, "file:///cache/thumbs/sh010.jpg");
    assert.equal(thumbnail(el).url, SHOT_URL);
    assert.equal(el("header").byClass("context-thumbnail-image").length, 1);

    // A new context starts from the default again.
    view.showContextLoading();
    assert.deepEqual(
      [thumbnail(el).src, thumbnail(el).url],
      ["images/default_Site_thumb_dark.png", null]
    );
  });

  test("a thumbnail without a web URL isn't a link", () => {
    const { view, el } = newView();
    view.showContextLoading();
    view.setThumbnail({ thumb_path: "../images/default_Site_thumb_dark.png", url: "javascript:x()" });
    assert.equal(thumbnail(el).url, null);
  });

  test("a thumbnail set outside the context shows with it", () => {
    const { view, el } = newView();
    view.showLoading();
    view.setThumbnail({ thumb_path: "../images/default_Task_thumb_dark.png", url: SITE });
    assert.equal(el("header").byClass("context-thumbnail-image").length, 0);
    view.showContext("<p>Task</p>");
    assert.deepEqual([thumbnail(el).src, thumbnail(el).url], ["images/default_Task_thumb_dark.png", SITE]);
  });

  test("a file: thumbnail that doesn't load is read into a data URL", async () => {
    const read = [];
    const { view, el } = newView({
      readImage: async (path) => {
        read.push(path);
        return "data:image/jpeg;base64,AAAA";
      },
    });
    view.showContextLoading();
    view.setThumbnail({ thumb_path: "C:\\Users\\Jo Artist\\sh010.jpg", url: SHOT_URL });
    const { image } = thumbnail(el);
    image.dispatch("error");
    await settle();
    assert.deepEqual(read, ["C:\\Users\\Jo Artist\\sh010.jpg"]);
    assert.equal(image.getAttribute("src"), "data:image/jpeg;base64,AAAA");
    // A corrupt file fails as a data URL too: the default, without reading
    // the file again.
    image.dispatch("error");
    await settle();
    assert.equal(read.length, 1);
    assert.equal(image.getAttribute("src"), "images/default_Site_thumb_dark.png");
    // And no loop if the default fails.
    image.dispatch("error");
    await settle();
    assert.equal(read.length, 1);
    assert.equal(image.getAttribute("src"), "images/default_Site_thumb_dark.png");
  });

  test("a file: thumbnail that can't be read shows the default", async () => {
    const { view, el } = newView({
      readImage: async () => {
        throw new Error("Could not find an entry");
      },
    });
    view.showContextLoading();
    view.setThumbnail({ thumb_path: "/cache/missing.jpg", url: SHOT_URL });
    thumbnail(el).image.dispatch("error");
    await settle();
    assert.equal(thumbnail(el).src, "images/default_Site_thumb_dark.png");

    const plain = newView();
    plain.view.showContextLoading();
    plain.view.setThumbnail({ thumb_path: "/cache/missing.jpg" });
    thumbnail(plain.el).image.dispatch("error");
    assert.equal(thumbnail(plain.el).src, "images/default_Site_thumb_dark.png");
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

  test("the context's links and thumbnail open their URL", () => {
    const { view, el } = newView();
    const urls = [];
    view.onAction((action, element) => urls.push([action, element.getAttribute("data-url")]));
    view.showContextLoading();
    view.showContext(SHOT_HTML);
    view.setThumbnail({ thumb_path: "../images/default_Shot_thumb_dark.png", url: SHOT_URL });
    el("header").byTag("a").find((link) => link.textContent === "sh010").click();
    thumbnail(el).image.click();
    assert.deepEqual(urls, [
      [Action.OPEN_URL, SHOT_URL],
      [Action.OPEN_URL, SHOT_URL],
    ]);
  });
});
