// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Runs ExtendScript in Photoshop from UXP.
//
// The script is written to a file in the plugin's data folder and run with the
// "AdobeScriptAutomation Scripts" event. The value of its last statement comes
// back in batchPlay's result as javaScriptMessage. Each run starts from a clean
// ExtendScript state and costs about 50 ms.

"use strict";

const { action, core } = require("photoshop");
const uxp = require("uxp");

const fs = uxp.storage.localFileSystem;
const formats = uxp.storage.formats;

const SCRIPT_NAME = "fptr-extendscript.jsx";

// Photoshop throws this error number from executeAsModal while a dialog is open
// or text is being edited.
const MODAL_STATE_ERROR = 9;
const MODAL_RETRY_INTERVAL_MS = 500;
const MODAL_RETRY_MAX_MS = 2000;

// batchPlay doesn't throw when a command fails: it returns an error descriptor
// instead, with this result when the user cancelled.
const USER_CANCELLED_RESULT = -128;

class PhotoshopBusyError extends Error {
  constructor() {
    super(
      "Photoshop is busy. Close any open dialog or finish editing text, then try again."
    );
    this.name = "PhotoshopBusyError";
  }
}

class UserCancelledError extends Error {
  constructor() {
    super("The operation was cancelled.");
    this.name = "UserCancelledError";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Runs fn in a modal scope, retrying for a short while if Photoshop is in a
// modal state.
async function executeAsModalWithRetry(fn, commandName) {
  const deadline = Date.now() + MODAL_RETRY_MAX_MS;
  for (;;) {
    try {
      return await core.executeAsModal(fn, { commandName });
    } catch (error) {
      if (error && error.number === MODAL_STATE_ERROR) {
        if (Date.now() >= deadline) {
          throw new PhotoshopBusyError();
        }
        await sleep(MODAL_RETRY_INTERVAL_MS);
        continue;
      }
      throw error;
    }
  }
}

// Runs ExtendScript source code and returns the value of its last statement as
// a string.
//
// options.inModalScope: the caller is already in a modal scope, for example a
// handler (see handlers.js). By default the script runs in its own scope.
async function runExtendScript(source, options = {}) {
  const dataFolder = await fs.getDataFolder();
  const scriptFile = await dataFolder.createFile(SCRIPT_NAME, { overwrite: true });
  await scriptFile.write(source, { format: formats.utf8 });
  const token = fs.createSessionToken(scriptFile);

  const run = () =>
    action.batchPlay(
      [
        {
          _obj: "AdobeScriptAutomation Scripts",
          javaScript: { _kind: "local", _path: token },
          javaScriptMessage: "undefined",
          _options: { dialogOptions: "dontDisplay" },
        },
      ],
      {}
    );
  const result = options.inModalScope
    ? await run()
    : await executeAsModalWithRetry(run, "Flow Production Tracking");

  const descriptor = Array.isArray(result) ? result[0] : undefined;
  if (descriptor && descriptor._obj === "error") {
    if (descriptor.result === USER_CANCELLED_RESULT) {
      throw new UserCancelledError();
    }
    throw new Error(
      `ExtendScript failed: ${descriptor.message || JSON.stringify(descriptor)}`
    );
  }
  if (!descriptor || typeof descriptor.javaScriptMessage !== "string") {
    throw new Error(`ExtendScript returned no result: ${JSON.stringify(result)}`);
  }
  return descriptor.javaScriptMessage;
}

// Reads environment variables from Photoshop's process. UXP can't see them
// directly, but ExtendScript's $.getenv can. Unset variables come back as null.
async function getEnvironment(names) {
  const source = `[${names
    .map((name) => `$.getenv(${JSON.stringify(name)})`)
    .join(", ")}].join("\\n");`;
  const output = await runExtendScript(source);
  // ExtendScript ends lines with \r on macOS.
  const values = output.split(/\r\n|\r|\n/);
  const environment = {};
  names.forEach((name, index) => {
    const value = values[index];
    environment[name] = value === undefined || value === "" ? null : value;
  });
  return environment;
}

// A string literal for ExtendScript source. JSON is close, but ExtendScript
// (ES3) reads U+2028 and U+2029 as line breaks inside a string.
function scriptString(value) {
  return JSON.stringify(String(value))
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

// Sets environment variables in Photoshop's process with ExtendScript's
// $.setenv. Processes Photoshop starts afterwards inherit them.
//
// variables: an object of names and string values.
async function setEnvironment(variables, options = {}) {
  const statements = Object.keys(variables).map(
    (name) => `$.setenv(${scriptString(name)}, ${scriptString(variables[name])});`
  );
  if (statements.length) {
    await runExtendScript(`${statements.join("\n")}\n"ok";`, options);
  }
}

module.exports = {
  MODAL_STATE_ERROR,
  PhotoshopBusyError,
  UserCancelledError,
  executeAsModalWithRetry,
  getEnvironment,
  runExtendScript,
  scriptString,
  setEnvironment,
};
