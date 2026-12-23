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
WebSocket server for the UXP plugin, built on QtWebSockets.

The server runs in its own ``QThread``, so pings, replies and closes are handled
even while the main thread is blocked waiting for a reply or running a long
Toolkit operation. Nothing here calls ``processEvents``.
"""

import collections
import importlib
import logging
import sys
import time

from . import protocol


def import_qt():
    """
    Finds QtCore, QtNetwork and QtWebSockets for the Qt binding in use.

    Prefers the modules Toolkit set up for the running engine, then a binding
    that is already imported, then any installed binding (for tests).

    :returns: A ``(QtCore, QtNetwork, QtWebSockets)`` tuple.
    :raises ImportError: If no binding provides QtWebSockets.
    """
    for name in ("sgtk.platform.qt6", "sgtk.platform.qt5"):
        try:
            module = importlib.import_module(name)
        except ImportError:
            continue
        modules = tuple(
            getattr(module, attr, None)
            for attr in ("QtCore", "QtNetwork", "QtWebSockets")
        )
        if all(modules):
            return modules

    bindings = ["PySide6", "PySide2"]
    bindings.sort(key=lambda binding: binding not in sys.modules)
    errors = []
    for binding in bindings:
        try:
            return tuple(
                importlib.import_module("%s.%s" % (binding, attr))
                for attr in ("QtCore", "QtNetwork", "QtWebSockets")
            )
        except ImportError as error:
            errors.append("%s: %s" % (binding, error))
    raise ImportError("QtWebSockets isn't available: %s" % "; ".join(errors))


QtCore, QtNetwork, QtWebSockets = import_qt()


def _to_int(value):
    """
    Qt enums are Python enums in PySide6 and int-like in PySide2.
    """
    return int(getattr(value, "value", value))


def _close_code(code):
    try:
        return QtWebSockets.QWebSocketProtocol.CloseCode(code)
    except (TypeError, ValueError):
        return QtWebSockets.QWebSocketProtocol.CloseCode.CloseCodePolicyViolated


class UXPServerWorker(QtCore.QObject):
    """
    Owns the listening sockets and the plugin connection. Lives in the server
    thread: call it only through signals, never directly from another thread.

    :signal handshake_completed(object): The plugin sent a valid handshake. The
        value is a :class:`~protocol.HandshakeInfo`.
    :signal connection_closed(int, str): The authenticated connection closed or
        was dropped. The values are the close code and reason.
    :signal notification_received(str, object): The plugin sent a notification.
        The values are the method and params.
    :signal listen_failed(str): The server couldn't listen on the port.
    """

    handshake_completed = QtCore.Signal(object)
    connection_closed = QtCore.Signal(int, str)
    notification_received = QtCore.Signal(str, object)
    listen_failed = QtCore.Signal(str)

    #: Seconds a new connection has to send its handshake.
    HANDSHAKE_TIMEOUT = 10.0

    #: Notifications kept while no plugin is connected; older ones are dropped.
    MAX_BUFFERED_NOTIFICATIONS = 1000

    def __init__(
        self,
        port,
        token,
        handshake_result,
        open_handler,
        response_handler,
        close_handler,
        ping_interval=10.0,
        ping_timeout=30.0,
        logger=None,
        network_debug=False,
        request_handler=None,
    ):
        """
        :param int port: Port to listen on, on the loopback interface.
        :param str token: The token the plugin must send in its handshake.
        :param callable handshake_result: Called with no arguments to build the
            handshake reply's result. Must be thread-safe.
        :param callable open_handler: Called in the server thread with the
            :class:`~protocol.HandshakeInfo` when a plugin connects, before
            ``handshake_completed`` is emitted. Must be thread-safe.
        :param callable response_handler: Called in the server thread with each
            response from the plugin. Must be thread-safe.
        :param callable close_handler: Called in the server thread when the
            authenticated connection goes away, before ``connection_closed``
            is emitted. Must be thread-safe.
        :param float ping_interval: Seconds between WebSocket ping frames.
        :param float ping_timeout: Seconds without a pong before the plugin is
            considered gone.
        :param callable request_handler: Called in the server thread with the
            method and params of each request from the plugin. Returns the
            result, or raises :class:`~protocol.ProtocolError`. Must be
            thread-safe. Without it, every request gets ``method_not_found``.
        """
        super().__init__()
        self._port = port
        self._token = token
        self._handshake_result = handshake_result
        self._open_handler = open_handler
        self._response_handler = response_handler
        self._close_handler = close_handler
        self._request_handler = request_handler
        self._ping_interval = ping_interval
        self._ping_timeout = ping_timeout
        self._logger = logger or logging.getLogger(__name__)
        self._network_debug = network_debug

        self._servers = []
        self._pending_sockets = {}
        self._client = None
        self._last_pong = 0.0
        self._ping_timer = None
        self._buffer = collections.deque(maxlen=self.MAX_BUFFERED_NOTIFICATIONS)

    ##########################################################################################
    # slots, called from the bridge through queued signals

    @QtCore.Slot()
    def start(self):
        """
        Starts listening on the IPv4 and IPv6 loopback addresses. Listening on
        one of them is enough.
        """
        self._ping_timer = QtCore.QTimer(self)
        self._ping_timer.timeout.connect(self._on_ping_timer)
        self._ping_timer.start(int(self._ping_interval * 1000))

        errors = []
        for address in (
            QtNetwork.QHostAddress.SpecialAddress.LocalHost,
            QtNetwork.QHostAddress.SpecialAddress.LocalHostIPv6,
        ):
            server = QtWebSockets.QWebSocketServer(
                "Flow Production Tracking",
                QtWebSockets.QWebSocketServer.SslMode.NonSecureMode,
                self,
            )
            if server.listen(QtNetwork.QHostAddress(address), self._port):
                server.newConnection.connect(
                    lambda server=server: self._on_new_connection(server)
                )
                self._servers.append(server)
            else:
                errors.append(server.errorString())
                server.deleteLater()

        if self._servers:
            self._logger.debug(
                "Listening for the UXP plugin on port %s (%s address(es)).",
                self._port,
                len(self._servers),
            )
        else:
            message = "Couldn't listen on port %s: %s" % (
                self._port,
                "; ".join(errors),
            )
            self._logger.error(message)
            self.listen_failed.emit(message)

    @QtCore.Slot(str, object)
    def send(self, text, request_id):
        """
        Sends one frame to the plugin.

        Notifications sent while no plugin is connected are buffered and sent
        after the next handshake. Requests fail at once.

        :param str text: The encoded message.
        :param request_id: The request id, or None for a notification.
        """
        if self._client is not None:
            self._client.sendTextMessage(text)
            return
        if request_id is None:
            self._buffer.append(text)
            return
        self._response_handler(
            protocol.make_error(
                request_id,
                protocol.ErrorCode.NOT_CONNECTED,
                "The UXP plugin isn't connected.",
            )
        )

    @QtCore.Slot(int, str)
    def close_client(self, code, reason):
        """
        Closes the authenticated connection, if any.
        """
        if self._client is not None:
            self._client.close(_close_code(code), reason)

    @QtCore.Slot()
    def stop(self):
        """
        Closes every connection and server, then stops the server thread.
        """
        if self._ping_timer:
            self._ping_timer.stop()
        for socket in list(self._pending_sockets):
            self._drop_pending(socket)
        if self._client is not None:
            client = self._client
            self._client = None
            client.disconnected.disconnect()
            client.close(
                _close_code(protocol.CloseCode.GOING_AWAY),
                "The engine is shutting down.",
            )
            client.deleteLater()
            self._close_handler()
        for server in self._servers:
            server.close()
        self._servers = []
        QtCore.QThread.currentThread().quit()

    ##########################################################################################
    # connections

    def _on_new_connection(self, server):
        while server.hasPendingConnections():
            socket = server.nextPendingConnection()
            self._log_network(
                "New connection from %s" % socket.peerAddress().toString()
            )
            timer = QtCore.QTimer(socket)
            timer.setSingleShot(True)
            timer.timeout.connect(
                lambda socket=socket: self._on_handshake_timeout(socket)
            )
            timer.start(int(self.HANDSHAKE_TIMEOUT * 1000))
            self._pending_sockets[socket] = timer
            socket.textMessageReceived.connect(
                lambda text, socket=socket: self._on_text(socket, text)
            )
            socket.binaryMessageReceived.connect(
                lambda data, socket=socket: self._log_network(
                    "Ignored a binary frame of %s bytes." % len(data)
                )
            )
            socket.pong.connect(lambda *args: self._on_pong())
            socket.disconnected.connect(
                lambda socket=socket: self._on_disconnected(socket)
            )

    def _on_handshake_timeout(self, socket):
        if socket in self._pending_sockets:
            self._logger.warning(
                "A connection sent no handshake within %s s; closing it.",
                self.HANDSHAKE_TIMEOUT,
            )
            self._reject(
                socket,
                protocol.ProtocolError(
                    protocol.ErrorCode.HANDSHAKE_REQUIRED, "No handshake received."
                ),
                protocol.CloseCode.HANDSHAKE_REQUIRED,
            )

    def _on_text(self, socket, text):
        self._last_pong = time.monotonic()
        if socket in self._pending_sockets:
            self._handle_handshake(socket, text)
        elif socket is self._client:
            self._handle_message(text)

    def _handle_handshake(self, socket, text):
        try:
            kind, message = protocol.decode(text)
            info = protocol.check_handshake(message, self._token)
        except protocol.ProtocolError as error:
            close_code = {
                protocol.ErrorCode.INVALID_TOKEN: protocol.CloseCode.INVALID_TOKEN,
                protocol.ErrorCode.UNSUPPORTED_PROTOCOL: protocol.CloseCode.UNSUPPORTED_PROTOCOL,
            }.get(error.code, protocol.CloseCode.HANDSHAKE_REQUIRED)
            self._logger.warning("Rejected a UXP plugin connection: %s", error.message)
            self._reject(socket, error, close_code)
            return

        timer = self._pending_sockets.pop(socket)
        timer.stop()

        result = dict(self._handshake_result())
        result["protocol_version"] = info.protocol_version
        socket.sendTextMessage(
            protocol.encode(protocol.make_result(message["id"], result))
        )

        if self._client is not None:
            self._logger.debug("A new plugin connection replaces the current one.")
            old_client = self._client
            self._client = None
            old_client.disconnected.disconnect()
            old_client.close(
                _close_code(protocol.CloseCode.REPLACED),
                "Replaced by a new connection.",
            )
            old_client.deleteLater()
            self._close_handler()

        self._client = socket
        self._last_pong = time.monotonic()
        self._logger.debug("UXP plugin connected: %r", info)
        self._open_handler(info)
        self.handshake_completed.emit(info)

        while self._buffer and self._client is not None:
            self._client.sendTextMessage(self._buffer.popleft())

    def _handle_message(self, text):
        try:
            kind, message = protocol.decode(text)
        except protocol.ProtocolError as error:
            self._logger.warning(
                "Invalid message from the UXP plugin: %s", error.message
            )
            self._client.sendTextMessage(protocol.encode(error.to_message()))
            return

        if kind == protocol.RESPONSE:
            self._response_handler(message)
        elif kind == protocol.NOTIFICATION:
            self._log_network("Received notification %s" % message["method"])
            self.notification_received.emit(message["method"], message.get("params"))
        else:
            self._handle_request(message)

    def _handle_request(self, message):
        """
        Answers a request from the plugin in this thread, so that it's
        answered even while the engine's main thread is busy, for example
        loading apps.
        """
        self._log_network("Received request %s" % message["method"])
        try:
            if self._request_handler is None:
                raise protocol.ProtocolError(
                    protocol.ErrorCode.METHOD_NOT_FOUND,
                    "Unknown method: %s" % message["method"],
                )
            reply = protocol.make_result(
                message["id"],
                self._request_handler(message["method"], message.get("params")),
            )
        except protocol.ProtocolError as error:
            reply = protocol.make_error(message["id"], error.code, error.message)
        except Exception as error:
            self._logger.exception(
                "Couldn't answer the UXP plugin's %s request.", message["method"]
            )
            reply = protocol.make_error(
                message["id"], protocol.ErrorCode.INTERNAL_ERROR, str(error)
            )
        self._client.sendTextMessage(protocol.encode(reply))

    def _reject(self, socket, error, close_code):
        socket.sendTextMessage(protocol.encode(error.to_message()))
        socket.close(_close_code(close_code), error.message)
        self._drop_pending(socket)

    def _drop_pending(self, socket):
        timer = self._pending_sockets.pop(socket, None)
        if timer is not None:
            timer.stop()
        socket.deleteLater()

    def _on_disconnected(self, socket):
        if socket in self._pending_sockets:
            self._drop_pending(socket)
            return
        if socket is not self._client:
            return
        code = _to_int(socket.closeCode())
        reason = socket.closeReason()
        self._client = None
        socket.deleteLater()
        self._logger.debug(
            "UXP plugin disconnected (close code %s%s).",
            code,
            ": %s" % reason if reason else "",
        )
        self._close_handler()
        self.connection_closed.emit(code, reason)

    ##########################################################################################
    # keepalive

    def _on_pong(self):
        self._last_pong = time.monotonic()

    def _on_ping_timer(self):
        if self._client is None:
            return
        silence = time.monotonic() - self._last_pong
        if silence > self._ping_timeout:
            self._logger.warning(
                "No pong from the UXP plugin for %.0f s; treating it as gone.", silence
            )
            # abort() drops the TCP connection without a close handshake. It
            # normally emits disconnected(), but don't rely on it.
            client = self._client
            client.abort()
            if self._client is client:
                self._on_disconnected(client)
            return
        self._client.ping(QtCore.QByteArray())

    def _log_network(self, message):
        if self._network_debug:
            self._logger.debug("[UXP] %s" % message)
