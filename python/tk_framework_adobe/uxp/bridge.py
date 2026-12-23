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
Bridge between a Toolkit engine and the UXP plugin.

:class:`UXPBridge` offers the same public non-proxy API as
:class:`~tk_framework_adobe.adobe_bridge.AdobeBridge` (signals,
``get_or_create``, ``send_*``, ``log_message``, ``ping``, ``disconnect``), so an
engine can switch between the two. It has no ExtendScript proxy: the engine
calls named handlers in the plugin instead, through typed methods such as
:meth:`UXPBridge.list_documents`, or :meth:`UXPBridge.call`.

Unlike ``AdobeBridge``, the engine is the server: the plugin connects to it.
"""

import contextlib
import logging
import os
import threading

from . import protocol
from .documents import Document
from .server import QtCore, UXPServerWorker

#: Environment variables the launcher sets for the engine and for Photoshop.
ENV_PORT = "SHOTGUN_ADOBE_UXP_PORT"
ENV_TOKEN = "SHOTGUN_ADOBE_UXP_TOKEN"

#: Environment variables that tune the connection, in seconds.
ENV_PING_INTERVAL = "SHOTGUN_ADOBE_UXP_PING_INTERVAL"
ENV_PING_TIMEOUT = "SHOTGUN_ADOBE_UXP_PING_TIMEOUT"
ENV_REQUEST_TIMEOUT = "SHOTGUN_ADOBE_UXP_REQUEST_TIMEOUT"


def float_from_env(name, default, logger=None):
    """
    Reads a positive number of seconds from the environment.

    :param str name: The environment variable.
    :param float default: The value to use if it's unset or invalid.
    :param logger: Where to warn about an invalid value.
    :returns: A float.
    """
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return float(default)
    try:
        value = float(raw)
        if not 0 < value < float("inf"):
            raise ValueError("must be finite and greater than 0")
    except ValueError as error:
        (logger or logging.getLogger(__name__)).warning(
            "Ignoring %s=%r (%s); using %s.", name, raw, error, default
        )
        return float(default)
    return value


class UXPError(Exception):
    """
    Base class for errors raised by :class:`UXPBridge`.
    """


class UXPConnectionError(UXPError):
    """
    The plugin isn't connected, or the connection closed before a reply came.
    """


class UXPTimeoutError(UXPError):
    """
    The plugin didn't reply in time.
    """


class UXPRequestError(UXPError):
    """
    The plugin replied with an error. The message is meant for users as is.

    :ivar int code: The error code (see ``protocol.ErrorCode``).
    :ivar str name: The error's name, for example ``photoshop_busy``.
    """

    def __init__(self, message, code=None, name=None):
        super().__init__(message)
        self.code = code
        self.name = name


class UXPReplyError(UXPError):
    """
    The plugin's reply wasn't what the method expects, for example because
    the plugin and the framework come from different releases.
    """


class UXPMessageEmitter(QtCore.QObject):
    """
    Qt signals emitted in the main thread.

    The first five match ``AdobeBridge``'s ``MessageEmitter``.

    :signal logging_received(str, str): The plugin sent a log message. The
        values are the level and the message.
    :signal command_received(int): The plugin asked to run the engine command
        with this id.
    :signal run_tests_request_received: The plugin asked to run the tests.
    :signal state_requested: The plugin asked for the engine's state.
    :signal active_document_changed(str): The active document, or its path,
        changed. The value is its path, or an empty string if it hasn't been
        saved or no document is open. Not emitted for changes made while
        :meth:`UXPBridge.document_events_suppressed` is in effect.
    :signal connected: The plugin connected and its handshake was accepted.
    :signal disconnected: The plugin's connection closed or was dropped.
    :signal notification_received(str, object): Any notification from the
        plugin. The values are the method and params.
    :signal listen_failed(str): The server couldn't listen on its port.
    """

    logging_received = QtCore.Signal(str, str)
    command_received = QtCore.Signal(int)
    run_tests_request_received = QtCore.Signal()
    state_requested = QtCore.Signal()
    active_document_changed = QtCore.Signal(str)
    connected = QtCore.Signal()
    disconnected = QtCore.Signal()
    notification_received = QtCore.Signal(str, object)
    listen_failed = QtCore.Signal(str)


class _Commands(QtCore.QObject):
    """
    Signals that carry calls from any thread to the server worker.
    """

    send_requested = QtCore.Signal(str, object)
    close_requested = QtCore.Signal(int, str)
    stop_requested = QtCore.Signal()


class _PendingRequest(object):
    __slots__ = ("event", "response")

    def __init__(self):
        self.event = threading.Event()
        self.response = None


class UXPBridge(object):
    """
    Bridge layer between a Toolkit engine and the UXP plugin.

    The server starts listening when the bridge is created. A
    ``QCoreApplication`` must exist by then.
    """

    _REGISTRY = dict()

    #: Defaults for the connection settings, in seconds.
    DEFAULT_PING_INTERVAL = 10.0
    DEFAULT_PING_TIMEOUT = 30.0
    DEFAULT_REQUEST_TIMEOUT = 30.0

    def __init__(
        self,
        port,
        token,
        logger=None,
        network_debug=False,
        engine_name=None,
        engine_version=None,
        framework_version=None,
        event_processor=None,
    ):
        """
        Rather than instantiating the bridge directly, use :meth:`get_or_create`.

        :param int port: The port to listen on, chosen by the launcher.
        :param str token: The token the plugin must send in its handshake.
        :param logger: A standard Python logger.
        :param bool network_debug: Whether to log network traffic.
        :param str engine_name: Sent to the plugin in the handshake reply.
        :param str engine_version: Sent to the plugin in the handshake reply.
        :param str framework_version: Sent to the plugin in the handshake reply.
        :param event_processor: Accepted for compatibility with
            ``AdobeBridge`` and ignored: this bridge never processes Qt events
            while it waits.
        """
        if not token:
            raise ValueError("A token is required.")

        self._port = int(port)
        self._token = token
        self._logger = logger or logging.getLogger(__name__)
        self._network_debug = bool(network_debug)
        self._event_processor = event_processor
        self._identifier = None
        self._handshake_reply = {
            "engine": {"name": engine_name, "version": engine_version},
            "framework": {"version": framework_version},
        }

        self.ping_interval = float_from_env(
            ENV_PING_INTERVAL, self.DEFAULT_PING_INTERVAL, self._logger
        )
        self.ping_timeout = float_from_env(
            ENV_PING_TIMEOUT, self.DEFAULT_PING_TIMEOUT, self._logger
        )
        self.request_timeout = float_from_env(
            ENV_REQUEST_TIMEOUT, self.DEFAULT_REQUEST_TIMEOUT, self._logger
        )
        self._logger.debug(
            "UXP bridge: port %s, ping every %s s, plugin gone after %s s without "
            "a pong, request timeout %s s.",
            self._port,
            self.ping_interval,
            self.ping_timeout,
            self.request_timeout,
        )

        self._lock = threading.Lock()
        self._pending = {}
        self._next_id = 0
        self._connected = threading.Event()
        self._host_info = None
        self._log_guard = threading.local()
        self._suppress_depth = 0
        self._suppress_lock = threading.Lock()
        # The engine's state, read by the server thread to answer get_state.
        self._state_lock = threading.Lock()
        self._state = {
            "state": protocol.EngineState.STARTING,
            "progress": None,
            "message": None,
            "log_file": None,
        }

        self._emitter = UXPMessageEmitter()
        self._commands = _Commands()

        self._thread = QtCore.QThread()
        self._thread.setObjectName("UXPBridge")
        self._worker = UXPServerWorker(
            port=self._port,
            token=token,
            handshake_result=lambda: self._handshake_reply,
            open_handler=self._on_worker_opened,
            response_handler=self._on_response,
            close_handler=self._on_worker_closed,
            ping_interval=self.ping_interval,
            ping_timeout=self.ping_timeout,
            logger=self._logger,
            network_debug=self._network_debug,
            request_handler=self._on_request,
        )
        self._worker.moveToThread(self._thread)

        self._commands.send_requested.connect(self._worker.send)
        self._commands.close_requested.connect(self._worker.close_client)
        self._commands.stop_requested.connect(
            self._worker.stop, QtCore.Qt.ConnectionType.BlockingQueuedConnection
        )
        self._worker.handshake_completed.connect(self._on_handshake_completed)
        self._worker.connection_closed.connect(self._on_connection_closed)
        self._worker.notification_received.connect(self._on_notification)
        self._worker.listen_failed.connect(self._emitter.listen_failed)
        self._thread.started.connect(self._worker.start)
        self._thread.start()

    ##########################################################################################
    # constructor

    @classmethod
    def get_or_create(cls, identifier, *args, **kwargs):
        """
        Returns the bridge registered under ``identifier``, creating it if needed.

        :param identifier: Any hashable value.
        """
        if identifier in cls._REGISTRY:
            instance = cls._REGISTRY[identifier]
            instance.logger.debug("Reusing UXPBridge by id '%s'" % identifier)
        else:
            instance = cls(*args, **kwargs)
            instance._identifier = identifier
            cls._REGISTRY[identifier] = instance
            instance.logger.debug("New UXPBridge of id '%s'" % identifier)
        return instance

    ##########################################################################################
    # properties

    @property
    def logging_received(self):
        return self._emitter.logging_received

    @property
    def command_received(self):
        return self._emitter.command_received

    @property
    def run_tests_request_received(self):
        return self._emitter.run_tests_request_received

    @property
    def state_requested(self):
        return self._emitter.state_requested

    @property
    def active_document_changed(self):
        return self._emitter.active_document_changed

    @property
    def connected(self):
        """
        Signal emitted when the plugin connects and its handshake is accepted.
        """
        return self._emitter.connected

    @property
    def disconnected(self):
        """
        Signal emitted when the plugin's connection closes or is dropped.
        """
        return self._emitter.disconnected

    @property
    def notification_received(self):
        return self._emitter.notification_received

    @property
    def listen_failed(self):
        return self._emitter.listen_failed

    @property
    def is_connected(self):
        """
        True while a plugin is connected and authenticated.
        """
        return self._connected.is_set()

    @property
    def host_info(self):
        """
        What the plugin reported in its handshake, as a dict with ``app``,
        ``version``, ``plugin_version`` and ``protocol_version`` keys, or None
        before the first handshake.
        """
        return self._host_info

    @property
    def event_processor(self):
        return self._event_processor

    @event_processor.setter
    def event_processor(self, processor):
        # Kept for compatibility with AdobeBridge; never called.
        self._event_processor = processor

    @property
    def host(self):
        return "localhost"

    @property
    def port(self):
        return self._port

    @property
    def logger(self):
        return self._logger

    @logger.setter
    def logger(self, logger):
        self._logger = logger

    @property
    def network_debug(self):
        return self._network_debug

    @network_debug.setter
    def network_debug(self, state):
        self._network_debug = bool(state)

    ##########################################################################################
    # requests

    def call(self, method, params=None, timeout=None):
        """
        Calls a handler in the plugin and waits for its reply.

        Blocks the calling thread without processing Qt events. The timeout
        includes time the request spends in the plugin's queue.

        :param str method: The handler's method name.
        :param params: A JSON-serializable dict or list, or None.
        :param float timeout: Seconds to wait. Defaults to
            :attr:`request_timeout`.
        :returns: The handler's result.
        :raises UXPConnectionError: If the plugin isn't connected, or the
            connection closes before the reply.
        :raises UXPTimeoutError: If no reply comes in time.
        :raises UXPRequestError: If the plugin replies with an error.
        """
        if QtCore.QThread.currentThread() == self._thread:
            raise RuntimeError("UXPBridge.call() can't be used in the server thread.")
        if not self.is_connected:
            raise UXPConnectionError("The UXP plugin isn't connected.")
        if timeout is None:
            timeout = self.request_timeout

        pending = _PendingRequest()
        with self._lock:
            self._next_id += 1
            request_id = self._next_id
            self._pending[request_id] = pending

        self._log_network("Calling %s (id %s)" % (method, request_id))
        self._commands.send_requested.emit(
            protocol.encode(protocol.make_request(request_id, method, params)),
            request_id,
        )

        # Event.wait measures the timeout with a monotonic clock.
        if not pending.event.wait(timeout):
            with self._lock:
                self._pending.pop(request_id, None)
            raise UXPTimeoutError(
                "The UXP plugin didn't reply to %s within %s s." % (method, timeout)
            )

        response = pending.response
        if "error" in response:
            error = response["error"] or {}
            data = error.get("data") or {}
            if error.get("code") == protocol.ErrorCode.NOT_CONNECTED:
                raise UXPConnectionError(error.get("message"))
            raise UXPRequestError(
                error.get("message", "Unknown error."),
                code=error.get("code"),
                name=data.get("name"),
            )
        return response.get("result")

    def notify(self, method, params=None):
        """
        Sends a notification to the plugin. Notifications sent before the
        plugin connects are kept and sent after its handshake.

        :param str method: The notification's method name.
        :param params: A JSON-serializable dict or list, or None.
        """
        self._commands.send_requested.emit(
            protocol.encode(protocol.make_notification(method, params)), None
        )

    ##########################################################################################
    # engine state

    @property
    def state(self):
        """
        The engine's state, as the plugin gets it from ``get_state``: a dict
        with ``state`` (``starting`` or ``ready``), ``progress`` (0 to 1, or
        None), ``message`` and ``log_file``.
        """
        with self._state_lock:
            return dict(self._state)

    def set_startup_progress(self, progress, message):
        """
        Reports how far the engine's start-up has got. The panel shows a
        progress bar and the message until :meth:`set_ready` is called.

        :param float progress: From 0 to 1.
        :param str message: What the engine is doing, for example
            ``"Loading apps…"``.
        """
        self.logger.debug("Start-up progress %.0f%%: %s" % (progress * 100, message))
        self._update_state(
            state=protocol.EngineState.STARTING,
            progress=min(max(float(progress), 0.0), 1.0),
            message=message,
        )

    def set_ready(self):
        """
        Reports that the engine has started. The panel then shows the context
        the engine sends.
        """
        self.logger.debug("Telling the UXP plugin the engine is ready.")
        self._update_state(
            state=protocol.EngineState.READY, progress=None, message=None
        )

    def _update_state(self, **values):
        # Notify under the lock, so the plugin gets the changes in order.
        with self._state_lock:
            self._state.update(values)
            self.notify(protocol.SET_STATE_METHOD, dict(self._state))

    ##########################################################################################
    # host and documents

    def get_host_info(self):
        """
        Asks the plugin about the host application.

        :returns: A dict with ``app`` (for example ``PHSP``), ``name`` (for
            example ``Photoshop``) and ``version`` (for example ``27.1.0``).
        :raises UXPError: See :meth:`call`.
        """
        return self.call("get_host_info")

    def get_active_document(self):
        """
        :returns: The active :class:`Document`, or None if no document is open.
        :raises UXPError: See :meth:`call`.
        """
        return self._document_from_reply(
            "get_active_document", self.call("get_active_document")
        )

    def get_active_document_path(self):
        """
        Like ``AdobeBridge.get_active_document_path``.

        :returns: The active document's path, or None if no document is open or
            the active one has never been saved.
        :raises UXPError: See :meth:`call`.
        """
        document = self.get_active_document()
        return document.path if document else None

    def list_documents(self):
        """
        Lists every open document in one call.

        :returns: A list of :class:`Document`, in the host's order. The active
            one has ``active`` set.
        :raises UXPError: See :meth:`call`.
        """
        result = self.call("list_documents")
        documents = result.get("documents") if isinstance(result, dict) else None
        if not isinstance(documents, list):
            raise UXPReplyError("Unexpected reply to list_documents: %r" % (result,))
        return [self._document_from_reply("list_documents", data) for data in documents]

    def set_active_document(self, document):
        """
        Makes a document the active one.

        The plugin reports the change like a user's, through
        :attr:`active_document_changed`, unless it's made while
        :meth:`document_events_suppressed` is in effect.

        :param document: A :class:`Document`, or a document id.
        :returns: The active :class:`Document`.
        :raises TypeError: If the document id isn't an int.
        :raises UXPRequestError: With the name ``document_not_found`` if the
            document isn't open any more, or ``photoshop_busy`` if the host is
            in a modal state. See :meth:`call` for the others.
        """
        document_id = document.id if isinstance(document, Document) else document
        # Don't convert: int(1.5) would select document 1.
        if not isinstance(document_id, int) or isinstance(document_id, bool):
            raise TypeError("Not a document id: %r" % (document_id,))
        return self._document_from_reply(
            "set_active_document",
            self.call("set_active_document", {"id": document_id}),
        )

    @staticmethod
    def _document_from_reply(method, data):
        """
        :returns: A :class:`Document`, or None if ``data`` is None.
        :raises UXPReplyError: If ``data`` isn't a document.
        """
        try:
            return Document.from_dict(data)
        except ValueError as error:
            raise UXPReplyError(
                "Unexpected reply to %s: %s" % (method, error)
            ) from error

    def set_environment(self, variables):
        """
        Sets environment variables in the host's process, with ExtendScript's
        ``$.setenv``. Processes the host starts afterwards inherit them.

        :param dict variables: Names and string values.
        :raises UXPError: See :meth:`call`.
        """
        self.call("set_environment", {"variables": dict(variables)})

    @contextlib.contextmanager
    def document_events_suppressed(self):
        """
        A context manager that stops the plugin from reporting changes of
        active document, for example while the engine switches documents
        itself.

        The plugin keeps track of the active document while suppressed, and
        takes the one that's active at the end as its new starting point: a
        change made inside the block is never reported, even if the host's
        event for it arrives late. Nesting is supported.
        """
        # Notify under the lock, so that the plugin gets the notifications in
        # the same order as the depth changes, whatever the threads.
        with self._suppress_lock:
            self._suppress_depth += 1
            if self._suppress_depth == 1:
                self.notify("suppress_document_events", {"suppressed": True})
        try:
            yield
        finally:
            with self._suppress_lock:
                self._suppress_depth -= 1
                if self._suppress_depth == 0:
                    self.notify("suppress_document_events", {"suppressed": False})

    ##########################################################################################
    # AdobeBridge-compatible API

    def ping(self):
        """
        Raises :class:`UXPConnectionError` if the plugin isn't connected.

        The connection is kept alive with WebSocket ping frames in the server
        thread, so there's nothing to send here.
        """
        if not self.is_connected:
            raise UXPConnectionError("The UXP plugin isn't connected.")

    def process_new_messages(self, *args, **kwargs):
        """
        Does nothing: messages are delivered by the Qt event loop. Kept for
        compatibility with ``AdobeBridge``.
        """

    def log_message(self, level, msg):
        """
        Shows a log message in the plugin's panel.

        :param str level: ``debug``, ``info``, ``warn`` or ``error``.
        :param str msg: The message.
        """
        # Sending can log (network debug), and the engine forwards its log
        # records here: don't recurse.
        if getattr(self._log_guard, "active", False):
            return
        self._log_guard.active = True
        try:
            self.notify("log_message", {"level": level, "message": msg})
        finally:
            self._log_guard.active = False

    def send_commands(self, commands):
        self.logger.debug("Sending commands to the UXP plugin.")
        self.notify("set_commands", commands)

    def send_context_display(self, context_display):
        self.logger.debug("Sending context display to the UXP plugin.")
        self.notify("set_context_display", {"html": context_display})

    def send_context_thumbnail(self, context_thumbnail):
        self.logger.debug("Sending context thumbnail to the UXP plugin.")
        self.notify("set_context_thumbnail", context_thumbnail)

    def send_log_file_path(self, log_file):
        self.logger.debug("Sending log file path to the UXP plugin: %s" % log_file)
        with self._state_lock:
            self._state["log_file"] = log_file
        self.notify("set_log_file_path", {"path": log_file})

    def send_unknown_context(self):
        self.logger.debug("Telling the UXP plugin there's no context.")
        self.notify("set_unknown_context")

    def context_about_to_change(self):
        self.logger.debug("Telling the UXP plugin the context is about to change.")
        self.notify("context_about_to_change")

    def disconnect(self):
        """
        Closes the connection, stops the server and unregisters the bridge.
        """
        if self._thread.isRunning():
            self._commands.stop_requested.emit()
            self._thread.wait(5000)
        self._fail_pending("The UXP bridge was shut down.")
        self._REGISTRY.pop(self._identifier, None)

    def __getattr__(self, name):
        # AdobeBridge forwards unknown attributes to ExtendScript (for example
        # engine.adobe.app.documents). The UXP plugin has no such proxy.
        if name.startswith("_"):
            raise AttributeError(name)
        raise AttributeError(
            "%r isn't available with the UXP plugin: the ExtendScript proxy "
            "(engine.adobe.<attribute>) was removed. Use the engine's methods "
            "instead." % name
        )

    ##########################################################################################
    # internal, server thread

    def _on_response(self, response):
        with self._lock:
            pending = self._pending.pop(response.get("id"), None)
        if pending is None:
            self._log_network(
                "Ignored a response to unknown or timed-out request %s"
                % response.get("id")
            )
            return
        pending.response = response
        pending.event.set()

    def _on_request(self, method, params):
        if method == protocol.GET_STATE_METHOD:
            return self.state
        raise protocol.ProtocolError(
            protocol.ErrorCode.METHOD_NOT_FOUND, "Unknown method: %s" % method
        )

    def _on_worker_opened(self, info):
        self._host_info = {
            "app": info.host_app,
            "version": info.host_version,
            "plugin_version": info.plugin_version,
            "protocol_version": info.protocol_version,
        }
        self._connected.set()

    def _on_worker_closed(self):
        self._connected.clear()
        self._fail_pending("The UXP plugin disconnected.")

    def _fail_pending(self, message):
        with self._lock:
            pending_requests = list(self._pending.items())
            self._pending.clear()
        for request_id, pending in pending_requests:
            pending.response = protocol.make_error(
                request_id, protocol.ErrorCode.NOT_CONNECTED, message
            )
            pending.event.set()

    ##########################################################################################
    # internal, main thread

    # The server thread logs connections and disconnections.

    def _on_handshake_completed(self, info):
        self._emitter.connected.emit()

    def _on_connection_closed(self, code, reason):
        self._emitter.disconnected.emit()

    def _on_notification(self, method, params):
        params = params if isinstance(params, dict) else {}
        if method == "log":
            self._emitter.logging_received.emit(
                str(params.get("level", "info")), str(params.get("message", ""))
            )
        elif method == "active_document_changed":
            try:
                document = Document.from_dict(params.get("document"))
            except ValueError as error:
                self.logger.warning("Ignoring a document change: %s" % error)
            else:
                self._log_network(
                    "Active document changed (%s): %r" % (params.get("event"), document)
                )
                self._emitter.active_document_changed.emit(
                    (document.path if document else None) or ""
                )
        self._emitter.notification_received.emit(method, params)

    def _log_network(self, message):
        if self._network_debug:
            self.logger.debug("[UXP] %s" % message)
