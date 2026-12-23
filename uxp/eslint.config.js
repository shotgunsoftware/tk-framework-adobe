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

const js = require("@eslint/js");

// Globals UXP provides to plugin code.
const uxpGlobals = {
  WebSocket: "readonly",
  btoa: "readonly",
  clearTimeout: "readonly",
  console: "readonly",
  document: "readonly",
  module: "writable",
  navigator: "readonly",
  require: "readonly",
  setTimeout: "readonly",
};

module.exports = [
  { ignores: ["node_modules/**", "dist/**"] },
  js.configs.recommended,
  {
    files: ["**/*.js"],
    languageOptions: {
      ecmaVersion: 2020,
      sourceType: "commonjs",
      globals: uxpGlobals,
    },
    rules: {
      eqeqeq: "error",
      "no-unused-vars": ["error", { args: "none" }],
      "no-var": "error",
      "prefer-const": "error",
      strict: ["error", "global"],
    },
  },
  {
    // Unit tests run in Node.js with fakes for the UXP modules.
    files: ["test/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { Buffer: "readonly", global: "writable", setImmediate: "readonly" },
    },
  },
];
