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
    this.nodeType = 3;
    this.data = text;
  }

  get textContent() {
    return this.data;
  }
}

class FakeElement extends FakeNode {
  constructor(doc, tagName) {
    super(doc);
    this.nodeType = 1;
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

  removeAttribute(name) {
    delete this.attributes[name];
  }

  // Replaces the children with the parsed HTML. See parseHtml.
  set innerHTML(html) {
    this.textContent = "";
    parseHtml(this, html);
  }

  // Sends an event, such as "error", to this element's listeners.
  dispatch(type, event = {}) {
    for (const listener of this.listeners[type] || []) {
      listener(event);
    }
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

const VOID_TAGS = new Set(["br", "hr", "img", "input", "link", "meta"]);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
const TAG = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>/g;
const ATTRIBUTE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function decode(text) {
  return text.replace(/&(#39|[a-z]+);/gi, (match, name) => ENTITIES[name.toLowerCase()] ?? match);
}

// Enough of an HTML parser for the context display's HTML: elements,
// quoted attributes, void elements, comments and a few entities. Unclosed
// tags close with their parent.
function parseHtml(root, html) {
  const doc = root.ownerDocument;
  const open = [root];
  const parent = () => open[open.length - 1];
  const addText = (text) => {
    if (text) {
      parent().appendChild(doc.createTextNode(decode(text)));
    }
  };
  let index = 0;
  for (const match of String(html).matchAll(TAG)) {
    addText(html.slice(index, match.index));
    index = match.index + match[0].length;
    const [, closing, tagName, attributes, selfClosing] = match;
    if (!tagName) {
      continue; // A comment.
    }
    const tag = tagName.toLowerCase();
    if (closing) {
      const at = open.map((node) => node.tagName).lastIndexOf(tag.toUpperCase());
      if (at > 0) {
        open.length = at;
      }
      continue;
    }
    const element = doc.createElement(tag);
    for (const attribute of attributes.matchAll(ATTRIBUTE)) {
      const name = attribute[1].toLowerCase();
      const value = decode(attribute[2] ?? attribute[3] ?? attribute[4] ?? "");
      element.setAttribute(name, value);
      if (name === "class") {
        element.className = value;
      }
    }
    parent().appendChild(element);
    if (!selfClosing && !VOID_TAGS.has(tag)) {
      open.push(element);
    }
  }
  addText(html.slice(index));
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
