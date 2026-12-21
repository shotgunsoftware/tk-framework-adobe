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
Handles on the host application's documents.
"""


class Document(object):
    """
    A handle on an open document, identified by the host's document id.

    Unlike the CEP extension's ExtendScript proxies, a ``Document`` isn't live:
    its attributes describe the document when the plugin sent it. Pass it back
    to the bridge's methods to act on the document.

    Two handles are equal when they have the same id.

    :ivar int id: The host's id for the document. Ids aren't reused while the
        host runs.
    :ivar str name: The document's name, for example ``shot_v001.psd``.
    :ivar str path: The document's file path, or None if it has never been
        saved (or is a cloud document).
    :ivar bool saved: False if the document has unsaved changes.
    :ivar bool active: True if the document was the active one.
    """

    __slots__ = ("id", "name", "path", "saved", "active")

    def __init__(self, id, name, path=None, saved=True, active=False):
        self.id = id
        self.name = name
        # The plugin sends None for unsaved documents. Map an empty path to
        # None too, as CEP did.
        self.path = path or None
        self.saved = bool(saved)
        self.active = bool(active)

    @classmethod
    def from_dict(cls, data):
        """
        :param dict data: A document as the plugin describes it.
        :returns: A :class:`Document`, or None if ``data`` is None.
        :raises ValueError: If ``data`` has no integer id.
        """
        if data is None:
            return None
        if not isinstance(data, dict) or not isinstance(data.get("id"), int):
            raise ValueError("Not a document: %r" % (data,))
        return cls(
            id=data["id"],
            name=data.get("name") or "",
            path=data.get("path"),
            saved=data.get("saved", True),
            active=data.get("active", False),
        )

    def __eq__(self, other):
        if not isinstance(other, Document):
            return NotImplemented
        return self.id == other.id

    def __ne__(self, other):
        result = self.__eq__(other)
        return result if result is NotImplemented else not result

    def __hash__(self):
        return hash(self.id)

    def __repr__(self):
        return "<Document %s %r, path %r>" % (self.id, self.name, self.path)
