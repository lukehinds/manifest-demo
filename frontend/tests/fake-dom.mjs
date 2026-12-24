// Minimal DOM stand-in, just enough for ui.js's builder. It deliberately has no innerHTML
// parser: textContent is stored verbatim, so any markup in data stays inert text.
class FakeNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.childNodes = [];
    this.parentNode = null;
  }
  appendChild(child) {
    if (child.nodeType === 11) {
      for (const c of [...child.childNodes]) this.appendChild(c);
      child.childNodes = [];
      return child;
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  get textContent() {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this.childNodes = [];
    if (v !== '') this.appendChild(new FakeText(String(v)));
  }
}

class FakeText extends FakeNode {
  constructor(data) {
    super(3);
    this.data = data;
  }
  get textContent() {
    return this.data;
  }
  set textContent(v) {
    this.data = String(v);
  }
}

export class FakeElement extends FakeNode {
  constructor(tagName, ns = null) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this.namespaceURI = ns;
    this.attributes = new Map();
    this.className = '';
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
  *walk() {
    yield this;
    for (const c of this.children) yield* c.walk();
  }
  querySelectorAll(pred) {
    return [...this.walk()].slice(1).filter(pred);
  }
  set innerHTML(_v) {
    throw new Error('innerHTML must not be used');
  }
}

export function createFakeDocument() {
  return {
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (ns, tag) => new FakeElement(tag, ns),
    createTextNode: (data) => new FakeText(data),
    createDocumentFragment: () => new FakeNode(11),
  };
}
