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
Tests for the UXP bridge's transport: handshake, token check, notifications,
requests, timeouts and keepalive. A small WebSocket client stands in for the
plugin.
"""

import base64
import json
import os
import secrets
import shutil
import socket
import struct
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "python"))

from tk_framework_adobe.uxp import bridge as uxp_bridge  # noqa: E402
from tk_framework_adobe.uxp import protocol  # noqa: E402
from tk_framework_adobe.uxp.server import QtCore  # noqa: E402

# A new random token each run, as the launcher generates.
TOKEN = secrets.token_hex(16)


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def wait_for(predicate, timeout=5.0):
    """
    Runs the main thread's event loop until predicate() is true.
    """
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        QtCore.QCoreApplication.processEvents()
        if predicate():
            return True
        time.sleep(0.01)
    return predicate()


class Client(object):
    """
    A minimal WebSocket client, standing in for the plugin.
    """

    def __init__(self, port, answer_pings=True):
        self.answer_pings = answer_pings
        self.pings = 0
        self.sock = socket.create_connection(("127.0.0.1", port), timeout=5)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(
            (
                "GET / HTTP/1.1\r\n"
                "Host: localhost:%s\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                "Sec-WebSocket-Key: %s\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n" % (port, key)
            ).encode()
        )
        data = b""
        while b"\r\n\r\n" not in data:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("Closed during the HTTP upgrade.")
            data += chunk
        headers, self.buffer = data.split(b"\r\n\r\n", 1)
        if b" 101 " not in headers.split(b"\r\n")[0]:
            raise ConnectionError(headers.decode())

    def _read(self, size):
        while len(self.buffer) < size:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ConnectionError("Connection closed.")
            self.buffer += chunk
        data, self.buffer = self.buffer[:size], self.buffer[size:]
        return data

    def _send_frame(self, opcode, payload):
        mask = os.urandom(4)
        header = bytes([0x80 | opcode])
        if len(payload) < 126:
            header += bytes([0x80 | len(payload)])
        elif len(payload) < 65536:
            header += bytes([0x80 | 126]) + struct.pack("!H", len(payload))
        else:
            header += bytes([0x80 | 127]) + struct.pack("!Q", len(payload))
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(header + mask + masked)

    def send(self, message):
        self._send_frame(0x1, json.dumps(message).encode())

    def recv(self, timeout=5.0):
        """
        :returns: A decoded JSON message, or ``("close", code, reason)``.
        """
        self.sock.settimeout(timeout)
        while True:
            first, second = self._read(2)
            opcode = first & 0x0F
            length = second & 0x7F
            if length == 126:
                length = struct.unpack("!H", self._read(2))[0]
            elif length == 127:
                length = struct.unpack("!Q", self._read(8))[0]
            payload = self._read(length)
            if opcode == 0x1:
                return json.loads(payload.decode())
            if opcode == 0x8:
                code = struct.unpack("!H", payload[:2])[0] if payload else None
                return ("close", code, payload[2:].decode())
            if opcode == 0x9:
                self.pings += 1
                if self.answer_pings:
                    self._send_frame(0xA, payload)

    def handshake(self, token=TOKEN, versions=(1,)):
        self.send(
            protocol.make_request(
                1,
                "handshake",
                {
                    "token": token,
                    "protocol_versions": list(versions),
                    "host": {"app": "PHSP", "version": "27.1.0"},
                    "plugin": {"id": "test", "version": "0.1.0"},
                },
            )
        )
        return self.recv()

    def close(self):
        try:
            self._send_frame(0x8, struct.pack("!H", 1000))
        except OSError:
            pass
        self.sock.close()


class BridgeTestCase(unittest.TestCase):
    """
    Creates a bridge on a free port for each test.
    """

    ENV = {}

    @classmethod
    def setUpClass(cls):
        cls.app = QtCore.QCoreApplication.instance() or QtCore.QCoreApplication([])

    def setUp(self):
        self._saved_env = {}
        for name, value in self.ENV.items():
            self._saved_env[name] = os.environ.get(name)
            os.environ[name] = value
        self.port = free_port()
        self.bridge = uxp_bridge.UXPBridge(
            port=self.port,
            token=TOKEN,
            engine_name="tk-test",
            engine_version="v1.0.0",
            framework_version="v1.3.0",
        )
        self.events = []
        self.bridge.connected.connect(lambda: self.events.append("connected"))
        self.bridge.disconnected.connect(lambda: self.events.append("disconnected"))
        self.clients = []

    def tearDown(self):
        for client in self.clients:
            client.close()
        self.bridge.disconnect()
        for name, value in self._saved_env.items():
            if value is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value

    def connect(self, **kwargs):
        deadline = time.monotonic() + 5
        while True:
            try:
                client = Client(self.port, **kwargs)
                break
            except (ConnectionError, OSError):
                # The server thread may not be listening yet.
                if time.monotonic() > deadline:
                    raise
                time.sleep(0.05)
        self.clients.append(client)
        return client

    def connected_client(self, **kwargs):
        client = self.connect(**kwargs)
        reply = client.handshake()
        self.assertIn("result", reply, reply)
        self.assertTrue(wait_for(lambda: "connected" in self.events))
        return client


class TestUXPBridge(BridgeTestCase):
    def test_handshake(self):
        client = self.connect()
        reply = client.handshake()
        self.assertEqual(
            reply["result"],
            {
                "protocol_version": 1,
                "engine": {"name": "tk-test", "version": "v1.0.0"},
                "framework": {"version": "v1.3.0"},
            },
        )
        self.assertTrue(self.bridge.is_connected)
        self.assertTrue(wait_for(lambda: self.events == ["connected"]))
        self.assertEqual(
            self.bridge.host_info,
            {
                "app": "PHSP",
                "version": "27.1.0",
                "plugin_version": "0.1.0",
                "protocol_version": 1,
            },
        )
        self.bridge.ping()

    def test_wrong_token_is_rejected(self):
        client = self.connect()
        reply = client.handshake(token="wrong")
        self.assertEqual(reply["error"]["data"]["name"], "invalid_token")
        self.assertEqual(client.recv()[:2], ("close", protocol.CloseCode.INVALID_TOKEN))
        self.assertFalse(self.bridge.is_connected)
        self.assertFalse(wait_for(lambda: self.events, timeout=0.3))
        with self.assertRaises(uxp_bridge.UXPConnectionError):
            self.bridge.ping()

    def test_unsupported_protocol_is_rejected(self):
        client = self.connect()
        reply = client.handshake(versions=(99,))
        self.assertEqual(reply["error"]["data"]["name"], "unsupported_protocol")
        self.assertEqual(
            client.recv()[:2], ("close", protocol.CloseCode.UNSUPPORTED_PROTOCOL)
        )
        self.assertFalse(self.bridge.is_connected)

    def test_first_message_must_be_handshake(self):
        client = self.connect()
        client.send(protocol.make_notification("log", {"message": "hi"}))
        reply = client.recv()
        self.assertEqual(reply["error"]["data"]["name"], "handshake_required")
        self.assertEqual(
            client.recv()[:2], ("close", protocol.CloseCode.HANDSHAKE_REQUIRED)
        )

    def test_notifications_before_connect_are_buffered(self):
        self.bridge.log_message("info", "before connect")
        self.bridge.send_log_file_path("/tmp/tk-photoshopcc.log")
        client = self.connected_client()
        first = client.recv()
        second = client.recv()
        self.assertEqual(first["method"], "log_message")
        self.assertEqual(
            first["params"], {"level": "info", "message": "before connect"}
        )
        self.assertNotIn("id", first)
        self.assertEqual(second["method"], "set_log_file_path")
        self.assertEqual(second["params"], {"path": "/tmp/tk-photoshopcc.log"})

    def test_notification_after_connect(self):
        client = self.connected_client()
        self.bridge.log_message("warn", "after connect")
        self.assertEqual(client.recv()["params"]["message"], "after connect")

    def test_plugin_log_notification(self):
        received = []
        self.bridge.logging_received.connect(lambda *args: received.append(args))
        client = self.connected_client()
        client.send(
            protocol.make_notification("log", {"level": "error", "message": "x"})
        )
        self.assertTrue(wait_for(lambda: received == [("error", "x")]))

    def test_call(self):
        client = self.connected_client()

        def plugin():
            request = client.recv()
            client.send(
                protocol.make_result(request["id"], {"echo": request["params"]})
            )

        thread = threading.Thread(target=plugin)
        thread.start()
        result = self.bridge.call("echo", {"a": 1})
        thread.join()
        self.assertEqual(result, {"echo": {"a": 1}})

    def test_call_error(self):
        client = self.connected_client()

        def plugin():
            request = client.recv()
            client.send(
                protocol.make_error(
                    request["id"],
                    protocol.ErrorCode.PHOTOSHOP_BUSY,
                    "Photoshop is busy.",
                )
            )

        thread = threading.Thread(target=plugin)
        thread.start()
        with self.assertRaises(uxp_bridge.UXPRequestError) as context:
            self.bridge.call("save")
        thread.join()
        self.assertEqual(str(context.exception), "Photoshop is busy.")
        self.assertEqual(context.exception.name, "photoshop_busy")

    def test_call_timeout(self):
        self.connected_client()
        start = time.monotonic()
        with self.assertRaises(uxp_bridge.UXPTimeoutError):
            self.bridge.call("slow", timeout=0.3)
        self.assertLess(time.monotonic() - start, 2.0)

    def test_call_when_not_connected(self):
        with self.assertRaises(uxp_bridge.UXPConnectionError):
            self.bridge.call("anything")

    def test_close_fails_pending_calls(self):
        client = self.connected_client()

        def plugin():
            client.recv()
            client.close()

        thread = threading.Thread(target=plugin)
        thread.start()
        start = time.monotonic()
        with self.assertRaises(uxp_bridge.UXPConnectionError):
            self.bridge.call("never_answered", timeout=10)
        thread.join()
        self.assertLess(time.monotonic() - start, 5.0)

    def test_disconnect_signal(self):
        client = self.connected_client()
        client.close()
        self.assertTrue(wait_for(lambda: self.events == ["connected", "disconnected"]))
        self.assertFalse(self.bridge.is_connected)

    def test_unknown_request_from_plugin(self):
        client = self.connected_client()
        client.send(protocol.make_request(5, "not_a_method"))
        reply = client.recv()
        self.assertEqual(reply["id"], 5)
        self.assertEqual(reply["error"]["data"]["name"], "method_not_found")

    def test_get_state(self):
        client = self.connected_client()
        client.send(protocol.make_request(6, "get_state"))
        self.assertEqual(
            client.recv(),
            protocol.make_result(
                6,
                {
                    "state": "starting",
                    "progress": None,
                    "message": None,
                    "log_file": None,
                },
            ),
        )

    def test_startup_progress_and_ready(self):
        self.bridge.set_startup_progress(0.5, "Loading apps…")
        self.bridge.send_log_file_path("/tmp/tk-photoshopcc.log")
        client = self.connected_client()
        # Buffered notifications come first, then the answer to get_state.
        self.assertEqual(
            client.recv(),
            protocol.make_notification(
                "set_state",
                {
                    "state": "starting",
                    "progress": 0.5,
                    "message": "Loading apps…",
                    "log_file": None,
                },
            ),
        )
        self.assertEqual(client.recv()["method"], "set_log_file_path")
        client.send(protocol.make_request(7, "get_state"))
        self.assertEqual(
            client.recv()["result"],
            {
                "state": "starting",
                "progress": 0.5,
                "message": "Loading apps…",
                "log_file": "/tmp/tk-photoshopcc.log",
            },
        )

        self.bridge.set_startup_progress(2, "Clamped")
        self.assertEqual(client.recv()["params"]["progress"], 1.0)
        self.bridge.set_ready()
        ready = {
            "state": "ready",
            "progress": None,
            "message": None,
            "log_file": "/tmp/tk-photoshopcc.log",
        }
        self.assertEqual(client.recv()["params"], ready)
        self.assertEqual(self.bridge.state, ready)

    def test_get_state_while_main_thread_is_busy(self):
        # The server thread answers: no Qt events are processed here.
        client = self.connected_client()
        self.bridge.set_ready()
        self.assertEqual(client.recv()["method"], "set_state")
        client.send(protocol.make_request(8, "get_state"))
        self.assertEqual(client.recv()["result"]["state"], "ready")

    def test_new_connection_replaces_old(self):
        first = self.connected_client()
        second = self.connect()
        self.assertIn("result", second.handshake())
        self.assertEqual(first.recv()[:2], ("close", protocol.CloseCode.REPLACED))
        self.assertTrue(self.bridge.is_connected)
        self.assertFalse(wait_for(lambda: "disconnected" in self.events, timeout=0.3))
        self.bridge.log_message("info", "to the new one")
        self.assertEqual(second.recv()["params"]["message"], "to the new one")

    def test_get_or_create(self):
        self.bridge.disconnect()
        first = uxp_bridge.UXPBridge.get_or_create(
            "test", port=free_port(), token=TOKEN
        )
        try:
            self.assertIs(
                uxp_bridge.UXPBridge.get_or_create("test", port=1, token=TOKEN), first
            )
        finally:
            first.disconnect()
        self.assertNotIn("test", uxp_bridge.UXPBridge._REGISTRY)


class TestKeepalive(BridgeTestCase):
    ENV = {
        uxp_bridge.ENV_PING_INTERVAL: "0.1",
        uxp_bridge.ENV_PING_TIMEOUT: "0.5",
    }

    def test_pings_keep_the_connection(self):
        client = self.connected_client()
        deadline = time.monotonic() + 1.5
        while time.monotonic() < deadline:
            # recv() answers pings while it waits.
            try:
                client.recv(timeout=0.1)
            except socket.timeout:
                pass
        self.assertGreater(client.pings, 3)
        self.assertTrue(self.bridge.is_connected)

    def test_no_pong_drops_the_plugin(self):
        self.connected_client(answer_pings=False)
        self.assertTrue(
            wait_for(lambda: self.events == ["connected", "disconnected"], timeout=3)
        )
        self.assertFalse(self.bridge.is_connected)


SHOT_A = "/projects/demo/shots/a/a_v001.psd"
SHOT_B = "/projects/demo/shots/b/b_v001.psd"

DOCUMENTS = [
    {"id": 1, "name": "a_v001.psd", "path": SHOT_A, "saved": True, "active": False},
    {"id": 2, "name": "b_v001.psd", "path": SHOT_B, "saved": False, "active": True},
    {"id": 3, "name": "Untitled-1", "path": None, "saved": False, "active": False},
]


class TestDocuments(BridgeTestCase):
    """
    The host and document methods, with the client answering as the plugin's
    handlers do.
    """

    def answer(self, client, reply):
        """
        Answers the next request from the bridge in a thread.

        :param reply: Called with the request; returns the result, or a
            ``(code, message)`` tuple for an error.
        :returns: A list that gets the request.
        """
        requests = []

        def plugin():
            request = client.recv()
            requests.append(request)
            result = reply(request)
            if isinstance(result, tuple):
                client.send(protocol.make_error(request["id"], *result))
            else:
                client.send(protocol.make_result(request["id"], result))

        thread = threading.Thread(target=plugin)
        thread.start()
        self.addCleanup(thread.join)
        return requests

    def test_get_host_info(self):
        client = self.connected_client()
        info = {"app": "PHSP", "name": "Photoshop", "version": "27.1.0"}
        requests = self.answer(client, lambda request: info)
        self.assertEqual(self.bridge.get_host_info(), info)
        self.assertEqual(requests[0]["method"], "get_host_info")

    def test_list_documents(self):
        client = self.connected_client()
        requests = self.answer(client, lambda request: {"documents": DOCUMENTS})
        documents = self.bridge.list_documents()
        self.assertEqual(requests[0]["method"], "list_documents")
        self.assertEqual([document.id for document in documents], [1, 2, 3])
        self.assertEqual(
            [document.path for document in documents], [SHOT_A, SHOT_B, None]
        )
        self.assertEqual(
            [document.active for document in documents], [False, True, False]
        )
        self.assertFalse(documents[1].saved)

    def test_get_active_document(self):
        client = self.connected_client()
        self.answer(client, lambda request: DOCUMENTS[1])
        document = self.bridge.get_active_document()
        self.assertIsInstance(document, uxp_bridge.Document)
        self.assertEqual(document.id, 2)
        self.assertEqual(document.path, SHOT_B)

    def test_no_active_document(self):
        client = self.connected_client()
        self.answer(client, lambda request: None)
        self.assertIsNone(self.bridge.get_active_document())
        self.answer(client, lambda request: None)
        self.assertIsNone(self.bridge.get_active_document_path())

    def test_unsaved_active_document_has_no_path(self):
        client = self.connected_client()
        self.answer(client, lambda request: dict(DOCUMENTS[2], path=""))
        self.assertIsNone(self.bridge.get_active_document_path())

    def test_set_active_document(self):
        client = self.connected_client()
        for document in (uxp_bridge.Document(id=1, name="a_v001.psd"), 1):
            requests = self.answer(
                client, lambda request: dict(DOCUMENTS[0], active=True)
            )
            result = self.bridge.set_active_document(document)
            self.assertEqual(requests[0]["method"], "set_active_document")
            self.assertEqual(requests[0]["params"], {"id": 1})
            self.assertEqual(result.id, 1)
            self.assertTrue(result.active)

    def test_set_active_document_not_open(self):
        client = self.connected_client()
        self.answer(
            client,
            lambda request: (
                protocol.ErrorCode.DOCUMENT_NOT_FOUND,
                "No open document has the id 9. It might have been closed.",
            ),
        )
        with self.assertRaises(uxp_bridge.UXPRequestError) as context:
            self.bridge.set_active_document(9)
        self.assertEqual(context.exception.name, "document_not_found")

    def test_set_active_document_rejects_other_ids(self):
        self.connected_client()
        for document_id in (1.5, True, "1", None):
            with self.assertRaises(TypeError):
                self.bridge.set_active_document(document_id)

    def test_unexpected_replies_raise_uxp_errors(self):
        client = self.connected_client()
        calls = (
            (self.bridge.list_documents, None),
            (self.bridge.list_documents, {"documents": "nope"}),
            (self.bridge.list_documents, {"documents": [{"id": "1"}]}),
            (self.bridge.get_active_document, {"name": "a_v001.psd"}),
            (lambda: self.bridge.set_active_document(1), []),
        )
        for method, reply in calls:
            self.answer(client, lambda request, reply=reply: reply)
            with self.assertRaises(uxp_bridge.UXPReplyError):
                method()

    def test_set_environment(self):
        client = self.connected_client()
        requests = self.answer(client, lambda request: None)
        self.bridge.set_environment({"TANK_CONTEXT": "serialized"})
        self.assertEqual(requests[0]["method"], "set_environment")
        self.assertEqual(
            requests[0]["params"], {"variables": {"TANK_CONTEXT": "serialized"}}
        )

    def test_active_document_changed(self):
        paths = []
        self.bridge.active_document_changed.connect(paths.append)
        client = self.connected_client()
        for document in (DOCUMENTS[1], DOCUMENTS[2], None, {"name": "no id"}):
            client.send(
                protocol.make_notification(
                    "active_document_changed",
                    {"document": document, "event": "select"},
                )
            )
        client.send(protocol.make_notification("log", {"message": "last"}))
        received = []
        self.bridge.logging_received.connect(lambda *args: received.append(args))
        self.assertTrue(wait_for(lambda: received))
        # An unsaved document and no document both give an empty path; a
        # malformed document is ignored.
        self.assertEqual(paths, [SHOT_B, "", ""])

    def test_document_events_suppressed(self):
        client = self.connected_client()
        with self.bridge.document_events_suppressed():
            with self.bridge.document_events_suppressed():
                pass
            self.bridge.log_message("info", "inside")
        self.bridge.log_message("info", "after")
        messages = [client.recv() for _ in range(4)]
        self.assertEqual(
            [(message["method"], message["params"]) for message in messages],
            [
                ("suppress_document_events", {"suppressed": True}),
                ("log_message", {"level": "info", "message": "inside"}),
                ("suppress_document_events", {"suppressed": False}),
                ("log_message", {"level": "info", "message": "after"}),
            ],
        )

    def test_document_events_suppressed_ends_on_error(self):
        client = self.connected_client()
        with self.assertRaises(RuntimeError):
            with self.bridge.document_events_suppressed():
                raise RuntimeError("failed")
        self.assertEqual(client.recv()["params"], {"suppressed": True})
        self.assertEqual(client.recv()["params"], {"suppressed": False})


class TestDocument(unittest.TestCase):
    def test_from_dict(self):
        document = uxp_bridge.Document.from_dict(DOCUMENTS[0])
        self.assertEqual(
            (document.id, document.name, document.path, document.saved),
            (1, "a_v001.psd", SHOT_A, True),
        )
        self.assertIsNone(uxp_bridge.Document.from_dict(None))
        for data in ({}, {"id": "1"}, [1]):
            with self.assertRaises(ValueError):
                uxp_bridge.Document.from_dict(data)

    def test_empty_path_is_none(self):
        self.assertIsNone(uxp_bridge.Document(id=1, name="Untitled-1", path="").path)

    def test_equal_by_id(self):
        first = uxp_bridge.Document(id=1, name="a.psd", path="/a.psd")
        renamed = uxp_bridge.Document(id=1, name="b.psd", path="/b.psd")
        other = uxp_bridge.Document(id=2, name="a.psd", path="/a.psd")
        self.assertEqual(first, renamed)
        self.assertNotEqual(first, other)
        self.assertEqual(len({first, renamed, other}), 2)
        self.assertNotEqual(first, 1)


class TestNoProxy(BridgeTestCase):
    def test_proxy_attributes_raise_a_clear_error(self):
        with self.assertRaises(AttributeError) as context:
            self.bridge.app
        self.assertIn("isn't available with the UXP plugin", str(context.exception))
        self.assertFalse(hasattr(self.bridge, "_private"))


class TestLauncherHelpers(unittest.TestCase):
    def test_env_names_match(self):
        from tk_framework_adobe_utils.uxp import startup as uxp_startup

        self.assertEqual(uxp_startup.ENV_PORT, uxp_bridge.ENV_PORT)
        self.assertEqual(uxp_startup.ENV_TOKEN, uxp_bridge.ENV_TOKEN)

    def test_connection_environment(self):
        from tk_framework_adobe_utils.uxp import startup as uxp_startup

        env = uxp_startup.connection_environment()
        port = int(env[uxp_bridge.ENV_PORT])
        self.assertTrue(0 < port < 65536)
        self.assertRegex(env[uxp_bridge.ENV_TOKEN], "^[0-9a-f]{32}$")
        self.assertNotEqual(
            uxp_startup.connection_environment()[uxp_bridge.ENV_TOKEN],
            env[uxp_bridge.ENV_TOKEN],
        )
        self.assertTrue(os.path.isfile(uxp_startup.BOOTSTRAP_SCRIPT))
        self.assertNotIn(uxp_startup.ENV_STATUS_FILE, env)
        env = uxp_startup.connection_environment(status_file="/tmp/status.json")
        self.assertEqual(env[uxp_startup.ENV_STATUS_FILE], "/tmp/status.json")


class TestStatusFile(unittest.TestCase):
    def setUp(self):
        from tk_framework_adobe_utils.uxp import bootstrap
        from tk_framework_adobe_utils.uxp import startup

        self.bootstrap = bootstrap
        self.startup = startup
        self.folder = tempfile.mkdtemp()
        self.path = os.path.join(self.folder, "logs", "status.json")

    def tearDown(self):
        shutil.rmtree(self.folder)

    def read(self):
        with open(self.path, encoding="utf-8") as status_file:
            return json.load(status_file)

    def test_write_status(self):
        self.startup.write_status(
            self.path, "1234", "starting", progress=0.1, message="Loading…"
        )
        self.assertEqual(
            self.read(),
            {
                "port": 1234,
                "state": "starting",
                "progress": 0.1,
                "message": "Loading…",
                "stack": None,
                "log_file": None,
                "process_log": None,
                "python": None,
            },
        )
        self.startup.write_status(self.path, 1234, "error", stack="Traceback")
        self.assertEqual(self.read()["state"], "error")
        self.assertEqual(self.read()["progress"], None)
        # No temporary files are left behind.
        self.assertEqual(os.listdir(os.path.dirname(self.path)), ["status.json"])

    def test_no_path_writes_nothing(self):
        self.startup.write_status("", 1234, "starting")
        self.startup.write_status(None, 1234, "starting")
        self.assertEqual(os.listdir(self.folder), [])

    def test_reporter_keeps_the_launchers_fields(self):
        self.startup.write_status(
            self.path, 1234, "starting", process_log="/logs/process.log", python="py"
        )
        reporter = self.bootstrap.StatusReporter(self.path, "1234")
        reporter.report("error", message="Failed", stack="Traceback")
        status = self.read()
        self.assertEqual(
            (status["state"], status["process_log"], status["python"]),
            ("error", "/logs/process.log", "py"),
        )

    def test_reporter_ignores_another_launchs_file(self):
        self.startup.write_status(
            self.path, 1111, "starting", process_log="/logs/old.log"
        )
        reporter = self.bootstrap.StatusReporter(self.path, "2222")
        reporter.report("stopped")
        self.assertEqual(self.read()["port"], 2222)
        self.assertIsNone(self.read()["process_log"])

    def test_reporter_never_raises(self):
        # A folder where the file should be: writing fails.
        os.makedirs(self.path)
        self.bootstrap.StatusReporter(self.path, "1234").report("starting")
        self.bootstrap.StatusReporter(None, "1234").report("starting")
        self.assertEqual(os.listdir(os.path.dirname(self.path)), ["status.json"])


class TestSettings(unittest.TestCase):
    NAME = "TK_FRAMEWORK_ADOBE_TEST_SECONDS"

    def tearDown(self):
        os.environ.pop(self.NAME, None)

    def test_float_from_env(self):
        cases = {
            None: 10.0,
            "": 10.0,
            "2.5": 2.5,
            "30": 30.0,
            "0": 10.0,
            "-1": 10.0,
            "ten": 10.0,
        }
        for raw, expected in cases.items():
            if raw is None:
                os.environ.pop(self.NAME, None)
            else:
                os.environ[self.NAME] = raw
            self.assertEqual(uxp_bridge.float_from_env(self.NAME, 10), expected, raw)


if __name__ == "__main__":
    unittest.main()
