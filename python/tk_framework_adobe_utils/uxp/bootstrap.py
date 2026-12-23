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
Entry point of the engine process when the UXP plugin is used.

Started by the launcher (see ``startup.start_engine_process``) with
``TANK_CONTEXT``, ``TANK_ENGINE``, the port and the token in its environment, and
tk-core on ``PYTHONPATH``. Starts the engine, which listens for the plugin, then
runs the Qt event loop until the engine quits.

Until the engine listens, the plugin can't ask how start-up is going, so this
script reports it in the status file the launcher named: progress, then an
error or a clean stop. See ``uxp/PROTOCOL.md``.
"""

import json
import logging
import os
import sys
import time
import traceback

sys.dont_write_bytecode = True

EXIT_STATUS_ERROR = 100
EXIT_STATUS_NO_PYSIDE = 101

APP_NAME = "Flow Production Tracking Framework for Adobe"

# This file is python/tk_framework_adobe_utils/uxp/bootstrap.py.
FRAMEWORK_ROOT = os.path.abspath(
    os.path.join(os.path.dirname(__file__), "..", "..", "..")
)
sys.path.insert(0, os.path.join(FRAMEWORK_ROOT, "python"))

from tk_framework_adobe_utils.uxp import startup as uxp_startup  # noqa: E402


class StatusReporter(object):
    """
    Writes the engine process's state to the status file, keeping the fields
    the launcher wrote, like the process log's path. Never raises: a status
    that can't be written mustn't stop the engine.
    """

    def __init__(self, path, port):
        self._path = path
        self._port = port
        self._fields = {}
        if not path:
            return
        try:
            with open(path, encoding="utf-8") as status_file:
                status = json.load(status_file)
        except (OSError, ValueError):
            return
        if isinstance(status, dict) and str(status.get("port")) == str(port):
            for name in ("process_log", "python"):
                if status.get(name):
                    self._fields[name] = status[name]

    def report(self, state, **fields):
        values = dict(self._fields)
        values.update(fields)
        try:
            uxp_startup.write_status(self._path, self._port, state, **values)
        except Exception as error:
            sys.stdout.write("[WARNING]: Couldn't write the status file: %s\n" % error)
            sys.stdout.flush()


def toolkit_log_file():
    """
    :returns: Toolkit's log file, or None if Toolkit logging hasn't started.
    """
    sgtk = sys.modules.get("sgtk")
    try:
        handler = sgtk and sgtk.LogManager().base_file_handler
    except Exception:
        return None
    return getattr(handler, "baseFilename", None)


def log_to_toolkit_file(message):
    """
    Writes an error to Toolkit's log file, if Toolkit logging has started.
    """
    sgtk = sys.modules.get("sgtk")
    handler = sgtk and sgtk.LogManager().base_file_handler
    if not handler:
        return
    record = logging.makeLogRecord(
        {
            "name": "tk_framework_adobe_utils.uxp.bootstrap",
            "levelno": logging.ERROR,
            "levelname": "ERROR",
            "msg": message,
        }
    )
    handler.handle(record)


def bootstrap(status):
    status.report(
        uxp_startup.StatusState.STARTING, progress=0.1, message="Loading Toolkit…"
    )

    import sgtk
    from tank.util.qt_importer import QtImporter

    # The engine's bridge starts its server when the engine starts, which needs
    # a QApplication, so create it first.
    QtGui = QtImporter().QtGui
    if QtGui is None:
        sys.stdout.write("[ERROR]: PySide isn't available.\n")
        sys.stdout.flush()
        status.report(
            uxp_startup.StatusState.PYSIDE_UNAVAILABLE,
            message="PySide isn't available.",
            python=sys.executable,
            log_file=toolkit_log_file(),
        )
        sys.exit(EXIT_STATUS_NO_PYSIDE)

    app = QtGui.QApplication([APP_NAME])
    app.setApplicationName(APP_NAME)
    app.setWindowIcon(QtGui.QIcon(os.path.join(FRAMEWORK_ROOT, "icon_256.png")))
    app.setQuitOnLastWindowClosed(False)

    import tk_framework_adobe

    # From here on, the engine reports its progress to the plugin once it's
    # listening.
    status.report(
        uxp_startup.StatusState.STARTING, progress=0.25, message="Starting the engine…"
    )
    tk_framework_adobe.toolkit_classic_bootstrap()

    engine = sgtk.platform.current_engine()
    if engine is None:
        raise RuntimeError("The engine didn't start.")
    engine.post_qt_init()

    engine.logger.debug("Starting Qt event loop...")
    exec_ = getattr(app, "exec_", None) or app.exec
    ret = exec_()

    # The plugin is gone: stop forwarding log records to it before tearing down.
    from sgtk.platform.engine_logging import ToolkitEngineHandler

    root_logger = sgtk.LogManager().root_logger
    for handler in list(root_logger.handlers):
        if isinstance(handler, ToolkitEngineHandler):
            root_logger.removeHandler(handler)

    engine.logger.debug("Shutting down engine")
    engine.destroy_engine()
    status.report(
        uxp_startup.StatusState.STOPPED,
        message="Flow Production Tracking stopped.",
        log_file=toolkit_log_file(),
    )
    engine.logger.debug("Exiting process...")
    # Give background threads (such as tk-framework-shotgunutils'
    # BackgroundTaskManager) a chance to finish, as plugin_bootstrap.py does.
    time.sleep(2)
    sys.exit(ret)


def main():
    status = StatusReporter(
        os.environ.get(uxp_startup.ENV_STATUS_FILE),
        os.environ.get(uxp_startup.ENV_PORT),
    )
    try:
        bootstrap(status)
    except SystemExit:
        raise
    except Exception as error:
        stack = traceback.format_exc()
        sys.stdout.write("[ERROR]: %s" % stack)
        sys.stdout.flush()
        try:
            log_to_toolkit_file("The engine couldn't start.\n%s" % stack)
        except Exception:
            pass
        status.report(
            uxp_startup.StatusState.ERROR,
            message="Flow Production Tracking couldn't start: %s"
            % (str(error).strip() or type(error).__name__),
            stack=stack,
            log_file=toolkit_log_file(),
        )
        sys.exit(EXIT_STATUS_ERROR)


if __name__ == "__main__":
    main()
