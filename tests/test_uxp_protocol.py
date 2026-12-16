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
Tests for the UXP message format and handshake checks. No Qt needed.
"""

import json
import os
import secrets
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))

from tk_framework_adobe import uxp_protocol as protocol  # noqa: E402

# A new random token each run, as the launcher generates.
TOKEN = secrets.token_hex(16)


def handshake(token=TOKEN, versions=(1,), request_id=1, **overrides):
    params = {
        "token": token,
        "protocol_versions": list(versions),
        "host": {"app": "PHSP", "version": "27.1.0"},
        "plugin": {"id": "test", "version": "0.1.0"},
    }
    params.update(overrides)
    return protocol.make_request(request_id, protocol.HANDSHAKE_METHOD, params)


class TestDecode(unittest.TestCase):
    def test_kinds(self):
        self.assertEqual(
            protocol.decode('{"jsonrpc":"2.0","id":1,"method":"a"}')[0],
            protocol.REQUEST,
        )
        self.assertEqual(
            protocol.decode('{"jsonrpc":"2.0","method":"a","params":{}}')[0],
            protocol.NOTIFICATION,
        )
        self.assertEqual(
            protocol.decode('{"jsonrpc":"2.0","id":1,"result":null}')[0],
            protocol.RESPONSE,
        )
        self.assertEqual(
            protocol.decode(
                '{"jsonrpc":"2.0","id":1,"error":{"code":1,"message":"x"}}'
            )[0],
            protocol.RESPONSE,
        )

    def test_invalid(self):
        cases = {
            "not json": protocol.ErrorCode.PARSE_ERROR,
            "[]": protocol.ErrorCode.INVALID_REQUEST,
            '{"id":1,"method":"a"}': protocol.ErrorCode.INVALID_REQUEST,
            '{"jsonrpc":"2.0","id":1,"method":3}': protocol.ErrorCode.INVALID_REQUEST,
            '{"jsonrpc":"2.0","method":"a","params":3}': protocol.ErrorCode.INVALID_REQUEST,
            '{"jsonrpc":"2.0","id":1}': protocol.ErrorCode.INVALID_REQUEST,
        }
        for text, code in cases.items():
            with self.assertRaises(protocol.ProtocolError, msg=text) as context:
                protocol.decode(text)
            self.assertEqual(context.exception.code, code, text)

    def test_round_trip(self):
        message = protocol.make_notification("log_message", {"message": "é"})
        self.assertEqual(
            protocol.decode(protocol.encode(message)), ("notification", message)
        )


class TestErrors(unittest.TestCase):
    def test_error_shape(self):
        error = protocol.make_error(
            3, protocol.ErrorCode.INVALID_TOKEN, "Invalid token."
        )
        self.assertEqual(
            error,
            {
                "jsonrpc": "2.0",
                "id": 3,
                "error": {
                    "code": 1001,
                    "message": "Invalid token.",
                    "data": {"name": "invalid_token"},
                },
            },
        )

    def test_every_code_has_a_name(self):
        codes = [
            value for name, value in vars(protocol.ErrorCode).items() if name.isupper()
        ]
        self.assertEqual(sorted(codes), sorted(protocol.ERROR_NAMES))


class TestHandshake(unittest.TestCase):
    def test_valid(self):
        info = protocol.check_handshake(handshake(), TOKEN)
        self.assertEqual(info.protocol_version, 1)
        self.assertEqual(info.host_app, "PHSP")
        self.assertEqual(info.host_version, "27.1.0")
        self.assertEqual(info.plugin_version, "0.1.0")

    def test_unknown_fields_are_ignored(self):
        info = protocol.check_handshake(
            handshake(reconnect=True, future={"a": 1}), TOKEN
        )
        self.assertEqual(info.protocol_version, 1)

    def test_wrong_token(self):
        for token in ("wrong", "", None, 12, TOKEN[:-1], TOKEN + "0"):
            with self.assertRaises(protocol.ProtocolError) as context:
                protocol.check_handshake(handshake(token=token, request_id=7), TOKEN)
            self.assertEqual(context.exception.code, protocol.ErrorCode.INVALID_TOKEN)
            self.assertEqual(context.exception.request_id, 7)

    def test_missing_token(self):
        message = handshake()
        del message["params"]["token"]
        with self.assertRaises(protocol.ProtocolError) as context:
            protocol.check_handshake(message, TOKEN)
        self.assertEqual(context.exception.code, protocol.ErrorCode.INVALID_TOKEN)

    def test_not_a_handshake(self):
        for message in (
            protocol.make_request(1, "something_else", {"token": TOKEN}),
            protocol.make_notification(protocol.HANDSHAKE_METHOD, {"token": TOKEN}),
        ):
            with self.assertRaises(protocol.ProtocolError) as context:
                protocol.check_handshake(message, TOKEN)
            self.assertEqual(
                context.exception.code, protocol.ErrorCode.HANDSHAKE_REQUIRED
            )

    def test_bad_params(self):
        message = protocol.make_request(1, protocol.HANDSHAKE_METHOD, [TOKEN])
        with self.assertRaises(protocol.ProtocolError) as context:
            protocol.check_handshake(message, TOKEN)
        self.assertEqual(context.exception.code, protocol.ErrorCode.INVALID_PARAMS)

    def test_version_negotiation(self):
        self.assertEqual(protocol.negotiate_version([1]), 1)
        self.assertEqual(protocol.negotiate_version([5, 1, 0]), 1)
        for offered in ([], [2], None, "1"):
            with self.assertRaises(protocol.ProtocolError) as context:
                protocol.negotiate_version(offered)
            self.assertEqual(
                context.exception.code, protocol.ErrorCode.UNSUPPORTED_PROTOCOL
            )

    def test_unsupported_version_keeps_request_id(self):
        with self.assertRaises(protocol.ProtocolError) as context:
            protocol.check_handshake(handshake(versions=(99,), request_id=4), TOKEN)
        reply = context.exception.to_message()
        self.assertEqual(reply["id"], 4)
        self.assertEqual(reply["error"]["data"]["name"], "unsupported_protocol")
        json.dumps(reply)


if __name__ == "__main__":
    unittest.main()
