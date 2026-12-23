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
const { test } = require("node:test");

const { FakeDocument } = require("./dom.js");
const { linkUrl, prepareLinks, webUrl } = require("../html.js");

const SITE = "https://example.shotgrid.autodesk.com";

// A link as the engine's get_panel_link makes it.
function panelLink(url, text) {
  return `
    <a
      href='#'
      class='sg_value_link'
      onclick='sg_panel.Panel.open_external_url("${url}")'
    >${text}</a>`;
}

// What tk-photoshopcc's default context_fields_display hook returns for a
// Shot in a Sequence.
const SHOT_HTML = `
  <table>
    <tr>
      <td class='sg_label_td'>Shot:</td>
      <td class='sg_value_td'>
        ${panelLink(`${SITE}/detail/Shot/1`, "sh010")}&nbsp;<span class='sg_label'>(${panelLink(`${SITE}/detail/Sequence/2`, "seq01")})</span>
      </td>
    </tr>
    <tr>
      <td class='sg_label_td'>Status:</td>
      <td class='sg_value_td'>In Progress</td>
    </tr>
  </table>`;

function parse(html) {
  const root = new FakeDocument().createElement("div");
  root.innerHTML = html;
  return root;
}

const ACTION = "open-url";

test("webUrl accepts http and https URLs only", () => {
  assert.equal(webUrl(` ${SITE}/detail/Shot/1 `), `${SITE}/detail/Shot/1`);
  assert.equal(webUrl("http://localhost:8000"), "http://localhost:8000");
  assert.equal(webUrl("javascript:alert(1)"), null);
  assert.equal(webUrl("file:///etc/hosts"), null);
  assert.equal(webUrl("#"), null);
  assert.equal(webUrl(`${SITE}/a b`), null);
  assert.equal(webUrl(null), null);
});

test("linkUrl reads the CEP panel's handler, or an <a>'s href", () => {
  const [link] = parse(panelLink(`${SITE}/detail/Shot/1`, "sh010")).byTag("a");
  assert.equal(linkUrl(link), `${SITE}/detail/Shot/1`);

  const [single] = parse(
    `<span onclick="sg_panel.Panel.open_external_url('${SITE}')">Site</span>`
  ).byTag("span");
  assert.equal(linkUrl(single), SITE);

  const [plain] = parse(`<a href="${SITE}/detail/Asset/3">Bunny</a>`).byTag("a");
  assert.equal(linkUrl(plain), `${SITE}/detail/Asset/3`);

  const [spaced] = parse(
    `<span onclick=" sg_panel.Panel.open_external_url( '${SITE}' ); ">Site</span>`
  ).byTag("span");
  assert.equal(linkUrl(spaced), SITE);

  // Only the whole call: custom code around it isn't a link.
  for (const handler of [
    `if (false) sg_panel.Panel.open_external_url('${SITE}')`,
    `sg_panel.Panel.open_external_url('${SITE}'); track()`,
    `other.open_external_url('${SITE}')`,
  ]) {
    const [span] = parse(`<span onclick="${handler}">x</span>`).byTag("span");
    assert.equal(linkUrl(span), null, handler);
    assert.deepEqual(prepareLinks(span.parentNode, ACTION), [handler]);
  }

  const [custom] = parse(`<a href="${SITE}" onclick="doSomething()">x</a>`).byTag("a");
  // The handler wins: it's what the link did in the CEP panel.
  assert.equal(linkUrl(custom), null);
  assert.equal(linkUrl(parse("<a href='#'>x</a>").byTag("a")[0]), null);
});

test("prepareLinks turns the hook's links into data-action links", () => {
  const root = parse(SHOT_HTML);
  assert.deepEqual(prepareLinks(root, ACTION), []);

  const links = root.byTag("a");
  assert.equal(links.length, 2);
  assert.deepEqual(
    links.map((link) => [link.textContent, link.getAttribute("data-url")]),
    [
      ["sh010", `${SITE}/detail/Shot/1`],
      ["seq01", `${SITE}/detail/Sequence/2`],
    ]
  );
  for (const link of links) {
    assert.equal(link.getAttribute("data-action"), ACTION);
    assert.equal(link.getAttribute("href"), "#");
    assert.equal(link.getAttribute("onclick"), null);
    assert.equal(link.getAttribute("class"), "sg_value_link");
  }
  assert.match(root.textContent, /sh010\u00a0\(\s*seq01\)/);
});

test("prepareLinks reports handlers that aren't links, and removes them", () => {
  const root = parse(`
    <a href="${SITE}">Site</a>
    <span onclick="customAction(42)">Custom</span>
    <a href="javascript:void(0)">Script</a>`);
  assert.deepEqual(prepareLinks(root, ACTION), ["customAction(42)"]);

  const [site, script] = root.byTag("a");
  assert.equal(site.getAttribute("data-url"), SITE);
  assert.equal(site.getAttribute("href"), "#");
  assert.equal(script.getAttribute("data-action"), null);
  const [custom] = root.byTag("span");
  assert.equal(custom.getAttribute("onclick"), null);
  assert.equal(custom.getAttribute("data-action"), null);
});

test("prepareLinks leaves text without links alone", () => {
  const root = parse(
    "There was an error retrieving fields for this context. Please see the logs."
  );
  assert.deepEqual(prepareLinks(root, ACTION), []);
  assert.equal(
    root.textContent,
    "There was an error retrieving fields for this context. Please see the logs."
  );
});
