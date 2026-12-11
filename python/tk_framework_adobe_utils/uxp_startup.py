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

import os
import secrets
import socket
import subprocess
import sys

#: Environment variables read by the plugin (through ExtendScript ``$.getenv``)
#: and by the engine. Keep in sync with ``tk_framework_adobe.uxp_bridge``.
ENV_PORT = "SHOTGUN_ADOBE_UXP_PORT"
ENV_TOKEN = "SHOTGUN_ADOBE_UXP_TOKEN"

#: The engine process's entry point, relative to this file.
BOOTSTRAP_SCRIPT = os.path.join(os.path.dirname(__file__), "uxp_bootstrap.py")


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


def connection_environment(port=None, token=None):
    """
    Builds the variables Photoshop and the engine both need.

    :param int port: The port, or None to pick a free one.
    :param str token: The token, or None to make a new one.
    :returns: A dict of environment variables.
    """
    return {
        ENV_PORT: str(port or find_free_port()),
        ENV_TOKEN: token or new_token(),
    }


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

    args = [python_exe, BOOTSTRAP_SCRIPT]
    logger.debug("Starting the engine process: %s", args)
    logger.debug("Engine process output goes to %s", log_path)
    with open(log_path, "w") as log_file:
        process = subprocess.Popen(args, stdout=log_file, **kwargs)
    logger.debug("Engine process started with pid %s.", process.pid)
    return process
