// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// Constants shared with the Python bridge (tk_framework_adobe/uxp/protocol.py).
// The protocol is described in PROTOCOL.md; keep the three in sync.

"use strict";

// Protocol versions this plugin supports, newest first. The plugin supports the
// current and the previous version, because it's installed once per user while
// frameworks are per configuration.
const PROTOCOL_VERSIONS = [1];

const HANDSHAKE_METHOD = "handshake";

// The plugin asks for the engine's state after each handshake; the engine
// pushes changes with a set_state notification.
const GET_STATE_METHOD = "get_state";
const SET_STATE_METHOD = "set_state";

// Environment variables set by the launcher, read with ExtendScript $.getenv.
const ENV_PORT = "SHOTGUN_ADOBE_UXP_PORT";
const ENV_TOKEN = "SHOTGUN_ADOBE_UXP_TOKEN";
const ENV_STATUS_FILE = "SHOTGUN_ADOBE_UXP_STATUS_FILE";

// The engine's states, from get_state and set_state.
const EngineState = Object.freeze({
  STARTING: "starting",
  READY: "ready",
});

// The engine process's states, from the status file, read while the plugin
// can't reach the engine.
const StatusState = Object.freeze({
  STARTING: "starting",
  ERROR: "error",
  PYSIDE_UNAVAILABLE: "pyside_unavailable",
  STOPPED: "stopped",
});

const ErrorCode = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  INVALID_TOKEN: 1001,
  UNSUPPORTED_PROTOCOL: 1002,
  HANDSHAKE_REQUIRED: 1003,
  PHOTOSHOP_BUSY: 1100,
  CANCELLED: 1101,
  DOCUMENT_NOT_FOUND: 1200,
});

const ERROR_NAMES = Object.freeze({
  [ErrorCode.PARSE_ERROR]: "parse_error",
  [ErrorCode.INVALID_REQUEST]: "invalid_request",
  [ErrorCode.METHOD_NOT_FOUND]: "method_not_found",
  [ErrorCode.INVALID_PARAMS]: "invalid_params",
  [ErrorCode.INTERNAL_ERROR]: "internal_error",
  [ErrorCode.INVALID_TOKEN]: "invalid_token",
  [ErrorCode.UNSUPPORTED_PROTOCOL]: "unsupported_protocol",
  [ErrorCode.HANDSHAKE_REQUIRED]: "handshake_required",
  [ErrorCode.PHOTOSHOP_BUSY]: "photoshop_busy",
  [ErrorCode.CANCELLED]: "cancelled",
  [ErrorCode.DOCUMENT_NOT_FOUND]: "document_not_found",
});

// WebSocket close codes the engine uses.
const CloseCode = Object.freeze({
  GOING_AWAY: 1001,
  INVALID_TOKEN: 4001,
  UNSUPPORTED_PROTOCOL: 4002,
  HANDSHAKE_REQUIRED: 4003,
  REPLACED: 4004,
});

function makeRequest(id, method, params) {
  const message = { jsonrpc: "2.0", id, method };
  if (params !== undefined) {
    message.params = params;
  }
  return message;
}

function makeNotification(method, params) {
  const message = { jsonrpc: "2.0", method };
  if (params !== undefined) {
    message.params = params;
  }
  return message;
}

function makeResult(id, result) {
  return { jsonrpc: "2.0", id, result: result === undefined ? null : result };
}

function makeError(id, code, message) {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, data: { name: ERROR_NAMES[code] || "error" } },
  };
}

module.exports = {
  CloseCode,
  ENV_PORT,
  ENV_STATUS_FILE,
  ENV_TOKEN,
  ERROR_NAMES,
  EngineState,
  ErrorCode,
  GET_STATE_METHOD,
  HANDSHAKE_METHOD,
  PROTOCOL_VERSIONS,
  SET_STATE_METHOD,
  StatusState,
  makeError,
  makeNotification,
  makeRequest,
  makeResult,
};
