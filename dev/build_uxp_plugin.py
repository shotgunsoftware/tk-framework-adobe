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
Packages the UXP plugin in ``uxp/`` as a ``.ccx`` file.

A ``.ccx`` is a zip file with the plugin's ``manifest.json`` at its root.
Photoshop keeps the files of an installed version, so every build that gets
installed needs a new version in ``manifest.json``.

Usage::

    python dev/build_uxp_plugin.py [--output-dir DIR]
"""

import argparse
import json
import os
import re
import sys
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PLUGIN_DIR = os.path.join(ROOT, "uxp")

# Files and folders in uxp/ that are for development only.
EXCLUDED = {
    ".eslintcache",
    "dist",
    "eslint.config.js",
    "node_modules",
    "package-lock.json",
    "package.json",
    "PROTOCOL.md",
    "README.md",
    "test",
}


def read_manifest():
    with open(os.path.join(PLUGIN_DIR, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    for key in ("id", "version", "main", "manifestVersion"):
        if key not in manifest:
            raise ValueError("manifest.json has no %r." % key)
    if not re.match(r"^\d+\.\d+\.\d+$", manifest["version"]):
        raise ValueError("The manifest version must be like 1.2.3.")
    return manifest


def plugin_files():
    """
    :returns: Sorted paths of the files to package, relative to uxp/.
    """
    files = []
    for folder, subfolders, names in os.walk(PLUGIN_DIR):
        relative_folder = os.path.relpath(folder, PLUGIN_DIR)
        subfolders[:] = sorted(
            name
            for name in subfolders
            if name not in EXCLUDED and not name.startswith(".")
        )
        for name in names:
            if relative_folder == "." and name in EXCLUDED:
                continue
            if name.startswith("."):
                continue
            files.append(os.path.normpath(os.path.join(relative_folder, name)))
    return sorted(files)


def build(output_dir):
    manifest = read_manifest()
    files = plugin_files()
    if manifest["main"] not in files:
        raise ValueError("The manifest's main file %r is missing." % manifest["main"])

    if not os.path.isdir(output_dir):
        os.makedirs(output_dir)
    output = os.path.join(
        output_dir, "%s_%s.ccx" % (manifest["id"], manifest["version"])
    )
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as ccx:
        for relative_path in files:
            ccx.write(
                os.path.join(PLUGIN_DIR, relative_path),
                relative_path.replace(os.sep, "/"),
            )
    return output, files


def main():
    parser = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    parser.add_argument(
        "--output-dir",
        default=os.path.join(PLUGIN_DIR, "dist"),
        help="Where to write the .ccx file. Default: uxp/dist.",
    )
    args = parser.parse_args()
    output, files = build(args.output_dir)
    print("Packaged %s files into %s" % (len(files), output))
    for relative_path in files:
        print("  %s" % relative_path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
