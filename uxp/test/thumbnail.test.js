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

// Loaded first: it fakes the uxp module thumbnail.js requires.
const fakes = require("./fakes.js");
const { fileUrl, readImageDataUrl, thumbnailSource } = require("../thumbnail.js");

test("thumbnailSource maps the CEP panel's default thumbnails to the plugin's", () => {
  assert.equal(
    thumbnailSource("../images/default_Shot_thumb_dark.png"),
    "images/default_Shot_thumb_dark.png"
  );
  assert.equal(thumbnailSource(null), null);
  assert.equal(thumbnailSource(""), null);
});

test("thumbnailSource makes file: URLs for downloaded thumbnails", () => {
  assert.equal(
    thumbnailSource("/Users/artist/Library/Caches/Shotgun/thumbs/ab/cd.jpg"),
    "file:///Users/artist/Library/Caches/Shotgun/thumbs/ab/cd.jpg"
  );
  assert.equal(
    thumbnailSource("C:\\Users\\Jo Artist\\AppData\\Roaming\\Shotgun\\thumbs\\cd.jpg"),
    "file:///C:/Users/Jo Artist/AppData/Roaming/Shotgun/thumbs/cd.jpg"
  );
  assert.equal(fileUrl("\\\\server\\share\\cd.png"), "file:////server/share/cd.png");
});

test("readImageDataUrl reads the file into a data URL", async () => {
  fakes.reset();
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff]);
  fakes.files["C:\\cache\\thumb.JPG"] = bytes;
  assert.equal(
    await readImageDataUrl("C:\\cache\\thumb.JPG"),
    `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`
  );
  assert.deepEqual(fakes.urlsRead, ["file:C:\\cache\\thumb.JPG"]);
});

test("readImageDataUrl handles images larger than one chunk", async () => {
  fakes.reset();
  const bytes = new Uint8Array(100000).map((_, index) => index % 256);
  fakes.files["/cache/large.png"] = bytes;
  assert.equal(
    await readImageDataUrl("/cache/large.png"),
    `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`
  );
});

test("readImageDataUrl rejects when the file can't be read", async () => {
  fakes.reset();
  await assert.rejects(readImageDataUrl("/cache/missing.png"), /Could not find an entry/);
});
