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

const { htmlToText } = require("../html.js");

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

test("htmlToText keeps the context's text, a line per row", () => {
  assert.equal(htmlToText(SHOT_HTML), "Shot: sh010\nSequence: Tom & Jerry's <seq>");
  assert.equal(htmlToText("Site:<br>demo"), "Site:\ndemo");
  assert.equal(htmlToText("unclosed <b"), "unclosed");
  assert.equal(htmlToText(null), "");
});
