// Copyright (c) 2026 Autodesk.
//
// CONFIDENTIAL AND PROPRIETARY
//
// This work is provided "AS IS" and subject to the Flow Production Tracking Toolkit
// Source Code License included in this distribution package. See LICENSE.
// By accessing, using, copying or modifying this work you indicate your
// agreement to the Flow Production Tracking Toolkit Source Code License. All
// rights not expressly granted therein are reserved by Autodesk.

// A minimal DOM for the unit tests: the parts the panel's views and log
// console use.

"use strict";

class FakeNode {
  constructor(doc) {
    this.ownerDocument = doc;
    this.parentNode = null;
    this.childNodes = [];
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  appendChild(child) {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild(child) {
    const index = this.childNodes.indexOf(child);
    if (index < 0) {
      throw new Error("Not a child of this node.");
    }
    this.childNodes.splice(index, 1);
    child.parentNode = null;
    return child;
  }

  get textContent() {
    return this.childNodes.map((child) => child.textContent).join("");
  }

  set textContent(text) {
    for (const child of this.childNodes) {
      child.parentNode = null;
    }
    this.childNodes = [];
    if (text !== "") {
      this.appendChild(new FakeText(this.ownerDocument, String(text)));
    }
  }
}

class FakeText extends FakeNode {
  constructor(doc, text) {
    super(doc);
    this.data = text;
  }

  get textContent() {
    return this.data;
  }
}

class FakeElement extends FakeNode {
  constructor(doc, tagName) {
    super(doc);
    this.tagName = tagName.toUpperCase();
    this.attributes = {};
    this.style = {};
    this.className = "";
    this.scrollTop = 0;
    this.clientHeight = 100;
    this.listeners = {};
  }

  get scrollHeight() {
    // Ten pixels a line.
    return this.descendants().filter((node) => node.className.startsWith("log-line"))
      .length * 10;
  }

  get id() {
    return this.attributes.id;
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  addEventListener(type, listener) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
  }

  // Every element below this one, depth first.
  descendants() {
    const found = [];
    for (const child of this.childNodes) {
      if (child instanceof FakeElement) {
        found.push(child, ...child.descendants());
      }
    }
    return found;
  }

  // Elements with the class.
  byClass(className) {
    return this.descendants().filter((element) =>
      element.className.split(" ").includes(className)
    );
  }

  // Elements with the tag.
  byTag(tagName) {
    return this.descendants().filter((element) => element.tagName === tagName.toUpperCase());
  }

  get visible() {
    return this.style.display !== "none";
  }

  // Sends a click to this element, which bubbles up to the document.
  click() {
    const event = { target: this, defaultPrevented: false };
    event.preventDefault = () => {
      event.defaultPrevented = true;
    };
    for (const listener of this.ownerDocument.listeners.click || []) {
      listener(event);
    }
    return event;
  }
}

class FakeDocument {
  constructor() {
    this.listeners = {};
    this.body = new FakeElement(this, "body");
  }

  createElement(tagName) {
    return new FakeElement(this, tagName);
  }

  createTextNode(text) {
    return new FakeText(this, text);
  }

  addEventListener(type, listener) {
    (this.listeners[type] = this.listeners[type] || []).push(listener);
  }

  getElementById(id) {
    return this.body.descendants().find((element) => element.id === id) || null;
  }

  // Adds an element with an id to the body, or to parent.
  add(id, { parent = this.body, tagName = "div", hidden = false } = {}) {
    const element = this.createElement(tagName);
    element.setAttribute("id", id);
    if (hidden) {
      element.style.display = "none";
    }
    parent.appendChild(element);
    return element;
  }
}

// A document with the elements of the panel's index.html.
function panelDocument() {
  const doc = new FakeDocument();
  const panel = doc.add("panel");
  doc.add("banner", { parent: panel, hidden: true });
  doc.add("header", { parent: panel, hidden: true });
  doc.add("contents", { parent: panel });
  const footer = doc.add("footer", { parent: panel });
  const progress = doc.add("progress", { parent: footer, hidden: true });
  doc.add("progress-bar", { parent: progress });
  doc.add("info", { parent: footer, hidden: true });
  const console = doc.add("console", { hidden: true });
  doc.add("console-log", { parent: console });
  return doc;
}

module.exports = { FakeDocument, FakeElement, panelDocument };
