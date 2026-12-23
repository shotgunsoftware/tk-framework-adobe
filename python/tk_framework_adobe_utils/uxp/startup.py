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
Launcher-side helpers for the UXP plugin, used by an engine's ``startup.py``.

With UXP, the launcher starts the engine itself, in its own Python process, and
passes Photoshop the port and token the plugin needs to connect to it. This
module has no Toolkit or Qt imports so it can run in any launcher.
"""

import json
import os
import secrets
import socket
import subprocess
import sys
import time

#: Environment variables read by the plugin (through ExtendScript ``$.getenv``)
#: and by the engine. Keep in sync with ``tk_framework_adobe.uxp.bridge``.
ENV_PORT = "SHOTGUN_ADOBE_UXP_PORT"
ENV_TOKEN = "SHOTGUN_ADOBE_UXP_TOKEN"
ENV_STATUS_FILE = "SHOTGUN_ADOBE_UXP_STATUS_FILE"


class StatusState(object):
    """
    The engine process's states, as written to the status file. See
    ``uxp/PROTOCOL.md``.
    """

    #: The engine is starting: ``progress`` and ``message`` say how far.
    STARTING = "starting"
    #: The engine couldn't start: ``message``, ``stack`` and ``log_file``
    #: say why.
    ERROR = "error"
    #: PySide isn't installed for ``python``.
    PYSIDE_UNAVAILABLE = "pyside_unavailable"
    #: The engine stopped.
    STOPPED = "stopped"


#: The engine process's entry point, relative to this file.
BOOTSTRAP_SCRIPT = os.path.join(os.path.dirname(__file__), "bootstrap.py")


def find_free_port():
    """
    Asks the OS for a free TCP port on the loopback interface.

    :returns: The port number.
    """
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def new_token():
    """
    :returns: A random token for the plugin's handshake, as 32 hex characters.
    """
    return secrets.token_hex(16)


def connection_environment(port=None, token=None, status_file=None):
    """
    Builds the variables Photoshop and the engine both need.

    :param int port: The port, or None to pick a free one.
    :param str token: The token, or None to make a new one.
    :param str status_file: Where the engine process reports its start-up
        state, for the plugin to read while it can't reach the engine. See
        :func:`write_status`. None to do without.
    :returns: A dict of environment variables.
    """
    env = {
        ENV_PORT: str(port or find_free_port()),
        ENV_TOKEN: token or new_token(),
    }
    if status_file:
        env[ENV_STATUS_FILE] = status_file
    return env


def write_status(path, port, state, **fields):
    """
    Replaces the status file, which tells the plugin how the engine process
    is doing while it can't connect: still starting, failed, or stopped.

    The file is replaced as a whole, so the plugin never reads half of it.

    :param str path: The status file. Nothing is written if it's empty.
    :param port: The engine's port. The plugin ignores a file written for
        another port, for example by an earlier launch.
    :param str state: One of the :class:`StatusState` states.
    :param fields: Other fields, for example ``progress``, ``message``,
        ``stack``, ``log_file``, ``process_log`` and ``python``.
    :raises OSError: If the file can't be written.
    """
    if not path:
        return
    status = {
        "port": int(port) if port else None,
        "state": state,
        "progress": None,
        "message": None,
        "stack": None,
        "log_file": None,
        "process_log": None,
        "python": None,
    }
    status.update(fields)

    folder = os.path.dirname(path)
    if folder and not os.path.isdir(folder):
        os.makedirs(folder)
    temp_path = "%s.%s.tmp" % (path, os.getpid())
    with open(temp_path, "w", encoding="utf-8") as status_file:
        json.dump(status, status_file)
    try:
        # On Windows, replacing fails while the plugin has the file open: try
        # again briefly.
        for attempt in range(10):
            try:
                os.replace(temp_path, path)
                return
            except PermissionError:
                if attempt == 9:
                    raise
                time.sleep(0.05)
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)


def start_engine_process(python_exe, env, log_path, logger):
    """
    Starts the engine in a separate Python process that outlives the launcher.

    :param str python_exe: The Python interpreter to use.
    :param dict env: Variables to add to the current environment for the
        process. Must include ``TANK_CONTEXT``, ``TANK_ENGINE``, and the
        variables from :func:`connection_environment`.
    :param str log_path: File that receives the process's output, mostly
        useful when it fails before Toolkit logging starts.
    :param logger: A standard Python logger.
    :returns: The ``subprocess.Popen`` object.

    If ``env`` names a status file, it's reset to the starting state before
    the process starts, so the plugin never reads an earlier launch's state.
    """
    process_env = os.environ.copy()
    process_env.update(env)

    kwargs = {
        "stdin": subprocess.DEVNULL,
        "stderr": subprocess.STDOUT,
        "cwd": os.path.dirname(BOOTSTRAP_SCRIPT),
        "env": process_env,
        "close_fds": True,
    }
    if sys.platform == "win32":
        kwargs["creationflags"] = (
            subprocess.CREATE_NO_WINDOW | subprocess.CREATE_NEW_PROCESS_GROUP
        )
    else:
        kwargs["start_new_session"] = True

    log_folder = os.path.dirname(log_path)
    if log_folder and not os.path.isdir(log_folder):
        os.makedirs(log_folder)

    status_path = env.get(ENV_STATUS_FILE)
    if status_path:
        logger.debug("Engine process status goes to %s", status_path)
        write_status(
            status_path,
            env.get(ENV_PORT),
            StatusState.STARTING,
            progress=0.05,
            message="Starting Flow Production Tracking…",
            process_log=log_path,
            python=python_exe,
        )

    args = [python_exe, BOOTSTRAP_SCRIPT]
    logger.debug("Starting the engine process: %s", args)
    logger.debug("Engine process output goes to %s", log_path)
    with open(log_path, "w") as log_file:
        process = subprocess.Popen(args, stdout=log_file, **kwargs)
    logger.debug("Engine process started with pid %s.", process.pid)
    return process
