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
"""

import os
import sys
import time
import traceback

sys.dont_write_bytecode = True

EXIT_STATUS_ERROR = 100
EXIT_STATUS_NO_PYSIDE = 101

APP_NAME = "Flow Production Tracking Framework for Adobe"


def bootstrap():
    # This file is python/tk_framework_adobe_utils/uxp/bootstrap.py.
    framework_root = os.path.abspath(
        os.path.join(os.path.dirname(__file__), "..", "..", "..")
    )
    sys.path.insert(0, os.path.join(framework_root, "python"))

    import sgtk
    from tank.util.qt_importer import QtImporter

    # The engine's bridge starts its server when the engine starts, which needs
    # a QApplication, so create it first.
    QtGui = QtImporter().QtGui
    if QtGui is None:
        sys.stdout.write("[ERROR]: PySide isn't available.\n")
        sys.stdout.flush()
        sys.exit(EXIT_STATUS_NO_PYSIDE)

    app = QtGui.QApplication([APP_NAME])
    app.setApplicationName(APP_NAME)
    app.setWindowIcon(QtGui.QIcon(os.path.join(framework_root, "icon_256.png")))
    app.setQuitOnLastWindowClosed(False)

    import tk_framework_adobe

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
    engine.logger.debug("Exiting process...")
    # Give background threads (such as tk-framework-shotgunutils'
    # BackgroundTaskManager) a chance to finish, as plugin_bootstrap.py does.
    time.sleep(2)
    sys.exit(ret)


if __name__ == "__main__":
    try:
        bootstrap()
    except SystemExit:
        raise
    except Exception:
        sys.stdout.write("[ERROR]: %s" % traceback.format_exc())
        sys.stdout.flush()
        sys.exit(EXIT_STATUS_ERROR)
