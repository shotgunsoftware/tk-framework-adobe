# Copyright (c) 2026 Autodesk.
#
# CONFIDENTIAL AND PROPRIETARY
#
# This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
# Source Code License included in this distribution package. See LICENSE.
# By accessing, using, copying or modifying this work you indicate your
# agreement to the Flow Production Tracking Toolkit Source Code License. All
# rights not expressly granted therein are reserved by Autodesk.

"""
Messages exchanged with the UXP plugin.

Plain Python with no Qt or Toolkit imports, so it can be tested on its own. The
protocol itself is described in ``uxp/PROTOCOL.md`` at the root of this
framework; keep the two in sync.
"""

import hmac
import json

#: Protocol versions this side understands, newest first.
SUPPORTED_PROTOCOL_VERSIONS = (1,)

#: The current protocol version.
PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

JSONRPC_VERSION = "2.0"

#: The plugin's first message must be a request for this method.
HANDSHAKE_METHOD = "handshake"

#: The plugin asks for the engine's state with this request, after each
#: handshake. The engine pushes changes with the SET_STATE_METHOD
#: notification.
GET_STATE_METHOD = "get_state"
SET_STATE_METHOD = "set_state"


class EngineState(object):
    """
    The engine's states, as reported by ``get_state`` and ``set_state``.
    """

    #: The engine is starting: ``progress`` and ``message`` say how far.
    STARTING = "starting"
    #: The engine has started.
    READY = "ready"


class ErrorCode(object):
    """
    Integer error codes carried in JSON-RPC error objects. Each error also
    carries its name in ``error.data.name``.
    """

    # Standard JSON-RPC 2.0 codes.
    PARSE_ERROR = -32700
    INVALID_REQUEST = -32600
    METHOD_NOT_FOUND = -32601
    INVALID_PARAMS = -32602
    INTERNAL_ERROR = -32603

    # Handshake.
    INVALID_TOKEN = 1001
    UNSUPPORTED_PROTOCOL = 1002
    HANDSHAKE_REQUIRED = 1003

    # Never sent: used inside the engine for requests that fail because the
    # plugin isn't connected or the connection closed.
    NOT_CONNECTED = 1004

    # Host.
    PHOTOSHOP_BUSY = 1100
    CANCELLED = 1101

    # Documents.
    DOCUMENT_NOT_FOUND = 1200


ERROR_NAMES = {
    ErrorCode.PARSE_ERROR: "parse_error",
    ErrorCode.INVALID_REQUEST: "invalid_request",
    ErrorCode.METHOD_NOT_FOUND: "method_not_found",
    ErrorCode.INVALID_PARAMS: "invalid_params",
    ErrorCode.INTERNAL_ERROR: "internal_error",
    ErrorCode.INVALID_TOKEN: "invalid_token",
    ErrorCode.UNSUPPORTED_PROTOCOL: "unsupported_protocol",
    ErrorCode.HANDSHAKE_REQUIRED: "handshake_required",
    ErrorCode.NOT_CONNECTED: "not_connected",
    ErrorCode.PHOTOSHOP_BUSY: "photoshop_busy",
    ErrorCode.CANCELLED: "cancelled",
    ErrorCode.DOCUMENT_NOT_FOUND: "document_not_found",
}


class CloseCode(object):
    """
    WebSocket close codes the engine uses. 4000 to 4999 is the range RFC 6455
    leaves to applications.
    """

    GOING_AWAY = 1001
    INVALID_TOKEN = 4001
    UNSUPPORTED_PROTOCOL = 4002
    HANDSHAKE_REQUIRED = 4003
    REPLACED = 4004


class ProtocolError(Exception):
    """
    A message broke the protocol. Carries what's needed to build the JSON-RPC
    error reply.
    """

    def __init__(self, code, message, request_id=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.request_id = request_id

    def to_message(self):
        """
        :returns: The JSON-RPC error response for this error, as a dict.
        """
        return make_error(self.request_id, self.code, self.message)


class HandshakeInfo(object):
    """
    What the plugin told us in its handshake.
    """

    def __init__(self, protocol_version, host_app, host_version, plugin_version):
        self.protocol_version = protocol_version
        self.host_app = host_app
        self.host_version = host_version
        self.plugin_version = plugin_version

    def __repr__(self):
        return "<HandshakeInfo protocol %s, host %s %s, plugin %s>" % (
            self.protocol_version,
            self.host_app,
            self.host_version,
            self.plugin_version,
        )


##########################################################################################
# building messages


def make_request(request_id, method, params=None):
    message = {"jsonrpc": JSONRPC_VERSION, "id": request_id, "method": method}
    if params is not None:
        message["params"] = params
    return message


def make_notification(method, params=None):
    message = {"jsonrpc": JSONRPC_VERSION, "method": method}
    if params is not None:
        message["params"] = params
    return message


def make_result(request_id, result):
    return {"jsonrpc": JSONRPC_VERSION, "id": request_id, "result": result}


def make_error(request_id, code, message):
    return {
        "jsonrpc": JSONRPC_VERSION,
        "id": request_id,
        "error": {
            "code": code,
            "message": message,
            "data": {"name": ERROR_NAMES.get(code, "error")},
        },
    }


def encode(message):
    """
    :param dict message: A JSON-RPC message.
    :returns: The text for one WebSocket text frame.
    """
    return json.dumps(message, separators=(",", ":"))


##########################################################################################
# reading messages

REQUEST = "request"
NOTIFICATION = "notification"
RESPONSE = "response"


def decode(text):
    """
    Parses one WebSocket text frame.

    :param str text: The frame's text.
    :returns: A ``(kind, message)`` tuple, where kind is :data:`REQUEST`,
        :data:`NOTIFICATION` or :data:`RESPONSE`.
    :raises ProtocolError: If the text isn't a valid JSON-RPC 2.0 message.
        Batches aren't supported.
    """
    try:
        message = json.loads(text)
    except ValueError as error:
        raise ProtocolError(ErrorCode.PARSE_ERROR, "Invalid JSON: %s" % error)

    if not isinstance(message, dict) or message.get("jsonrpc") != JSONRPC_VERSION:
        raise ProtocolError(
            ErrorCode.INVALID_REQUEST, "Not a JSON-RPC 2.0 message object."
        )

    request_id = message.get("id")
    if "method" in message:
        if not isinstance(message["method"], str):
            raise ProtocolError(
                ErrorCode.INVALID_REQUEST, "The method must be a string.", request_id
            )
        params = message.get("params")
        if params is not None and not isinstance(params, (dict, list)):
            raise ProtocolError(
                ErrorCode.INVALID_REQUEST,
                "The params must be an object or an array.",
                request_id,
            )
        return (REQUEST if "id" in message else NOTIFICATION), message

    if "id" in message and ("result" in message or "error" in message):
        return RESPONSE, message

    raise ProtocolError(
        ErrorCode.INVALID_REQUEST,
        "Neither a request, a notification nor a response.",
        request_id,
    )


##########################################################################################
# handshake


def negotiate_version(offered):
    """
    Picks the newest protocol version both sides support.

    :param offered: The versions the plugin supports.
    :returns: The agreed version.
    :raises ProtocolError: If there isn't one.
    """
    if not isinstance(offered, (list, tuple)):
        offered = []
    common = [version for version in SUPPORTED_PROTOCOL_VERSIONS if version in offered]
    if not common:
        raise ProtocolError(
            ErrorCode.UNSUPPORTED_PROTOCOL,
            "No common protocol version: the plugin supports %s, the engine "
            "supports %s." % (list(offered), list(SUPPORTED_PROTOCOL_VERSIONS)),
        )
    return max(common)


def check_handshake(message, expected_token):
    """
    Validates the plugin's handshake request.

    :param dict message: The decoded request.
    :param str expected_token: The token the launcher gave Photoshop.
    :returns: A :class:`HandshakeInfo`.
    :raises ProtocolError: If the message isn't a valid handshake, the token is
        wrong, or no protocol version is shared.
    """
    request_id = message.get("id")
    if message.get("method") != HANDSHAKE_METHOD or "id" not in message:
        raise ProtocolError(
            ErrorCode.HANDSHAKE_REQUIRED,
            "The first message must be a handshake request.",
            request_id,
        )

    params = message.get("params")
    if not isinstance(params, dict):
        raise ProtocolError(
            ErrorCode.INVALID_PARAMS,
            "The handshake params must be an object.",
            request_id,
        )

    token = params.get("token")
    if not isinstance(token, str) or not hmac.compare_digest(
        token.encode("utf-8"), expected_token.encode("utf-8")
    ):
        raise ProtocolError(ErrorCode.INVALID_TOKEN, "Invalid token.", request_id)

    try:
        version = negotiate_version(params.get("protocol_versions"))
    except ProtocolError as error:
        error.request_id = request_id
        raise

    host = params.get("host") if isinstance(params.get("host"), dict) else {}
    plugin = params.get("plugin") if isinstance(params.get("plugin"), dict) else {}
    return HandshakeInfo(
        protocol_version=version,
        host_app=host.get("app"),
        host_version=host.get("version"),
        plugin_version=plugin.get("version"),
    )
