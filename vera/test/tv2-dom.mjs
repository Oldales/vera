// Shared minimal zero-dependency DOM, fake-timer, and TV2 module loader harness for TV2 unit tests
// (tv2-home, tv2-who, tv2-screens-5to8, tv2-extras, tv2-title, tv2-codex-regressions).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { repoRoot } from "./repo.mjs";
import { TV2_CSS_FILES, TV2_SCREEN_FILES, tv2AllJsFiles } from "../tv2/manifest.mjs";

export { TV2_CSS_FILES, TV2_SCREEN_FILES, tv2AllJsFiles };

const loadedByCtx = new WeakMap();

export function resolveTv2ScreenKey(screenOrPath) {
  if (TV2_SCREEN_FILES[screenOrPath]) return screenOrPath;
  const m = /^vera\/tv2\/([a-z0-9-]+)\.js$/.exec(String(screenOrPath || ""));
  if (m) {
    if (m[1] === "moods-ui") return "moodsUi";
    if (TV2_SCREEN_FILES[m[1]]) return m[1];
  }
  throw new Error(`Unknown TV2 screen: ${screenOrPath}`);
}

export function tv2ScreenFiles(screenOrPath) {
  return TV2_SCREEN_FILES[resolveTv2ScreenKey(screenOrPath)];
}

export function readTv2Screen(screenOrPath) {
  return tv2ScreenFiles(screenOrPath)
    .map((rel) => readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n"))
    .join("\n");
}

export function loadTv2Screen(ctx, screenOrPath) {
  const key = resolveTv2ScreenKey(screenOrPath);
  let loaded = loadedByCtx.get(ctx);
  if (!loaded) {
    loaded = new Set();
    loadedByCtx.set(ctx, loaded);
  }
  if ((key === "home" || key === "search") && TV2_SCREEN_FILES.moodsUi && !loaded.has("moodsUi")) {
    loadTv2Screen(ctx, "moodsUi");
  }
  if (loaded.has(key)) return;
  loaded.add(key);
  for (const rel of TV2_SCREEN_FILES[key]) {
    const code = readFileSync(join(repoRoot, rel), "utf8").replace(/\r\n/g, "\n");
    vm.runInContext(code, ctx, { filename: rel });
  }
}

function decodeEntities(s) {
  return String(s || "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

export function makeEvent(type, props = {}) {
  return {
    type,
    bubbles: true,
    cancelable: true,
    defaultPrevented: false,
    _stopped: false,
    _immStopped: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this._stopped = true; },
    stopImmediatePropagation() { this._stopped = true; this._immStopped = true; },
    ...props,
  };
}

export function createFakeTimers() {
  let id = 0;
  const timeouts = new Map();
  const intervals = new Map();
  const cleared = [];
  return {
    timeouts,
    intervals,
    cleared,
    setTimeout(fn, ms = 0) {
      const t = ++id;
      timeouts.set(t, { fn, ms: Number(ms) || 0 });
      return t;
    },
    clearTimeout(t) {
      timeouts.delete(t);
    },
    setInterval(fn, ms = 0) {
      const t = ++id;
      intervals.set(t, { fn, ms: Number(ms) || 0 });
      return t;
    },
    clearInterval(t) {
      if (intervals.delete(t)) cleared.push(t);
    },
    flushTimers(maxMs = Infinity) {
      for (;;) {
        let hit = null;
        for (const [k, v] of timeouts) {
          if (v.ms <= maxMs) { hit = [k, v]; break; }
        }
        if (!hit) break;
        timeouts.delete(hit[0]);
        hit[1].fn();
      }
    },
    runTimeouts() {
      const list = [...timeouts.values()];
      timeouts.clear();
      list.forEach((x) => x.fn());
    },
    runIntervals(ms) {
      for (const x of [...intervals.values()]) if (!ms || x.ms === ms) x.fn();
    },
  };
}

export function createTv2Dom({ activeElement = null, defaultRect = null } = {}) {
  const doc = {
    activeElement: null,
    hidden: false,
    _listeners: new Map(),
  };

  const isCapture = (opts) => (typeof opts === "boolean" ? opts : Boolean(opts && opts.capture));
  const addListener = (map, type, fn, opts) => {
    const key = `${type}:${isCapture(opts) ? 1 : 0}`;
    const list = map.get(key) || [];
    list.push(fn);
    map.set(key, list);
  };
  const removeListener = (map, type, fn, opts) => {
    const key = `${type}:${isCapture(opts) ? 1 : 0}`;
    const list = map.get(key) || [];
    map.set(key, list.filter((x) => x !== fn));
  };

  function makeClassList(el) {
    const tokens = () => String(el._attrs.class || "").trim().split(/\s+/).filter(Boolean);
    const setTokens = (arr) => { el._attrs.class = arr.join(" "); };
    return {
      contains: (c) => tokens().includes(c),
      add: (...cs) => {
        const t = tokens();
        for (const c of cs) if (c && !t.includes(c)) t.push(c);
        setTokens(t);
      },
      remove: (...cs) => {
        const drop = new Set(cs);
        setTokens(tokens().filter((c) => !drop.has(c)));
      },
      toggle: (c, force) => {
        const has = tokens().includes(c);
        const want = force === undefined ? !has : !!force;
        if (want && !has) { const t = tokens(); t.push(c); setTokens(t); }
        else if (!want && has) setTokens(tokens().filter((x) => x !== c));
        return want;
      },
      toString: () => String(el._attrs.class || ""),
      [Symbol.iterator]: () => tokens()[Symbol.iterator](),
    };
  }

  function makeDataset(el) {
    const toAttr = (prop) => "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
    return new Proxy({}, {
      get(_t, prop) {
        if (typeof prop !== "string") return undefined;
        return el._attrs[toAttr(prop)];
      },
      set(_t, prop, val) {
        if (typeof prop === "string") el._attrs[toAttr(prop)] = String(val);
        return true;
      },
      deleteProperty(_t, prop) {
        if (typeof prop === "string") delete el._attrs[toAttr(prop)];
        return true;
      },
      has(_t, prop) {
        return typeof prop === "string" && Object.prototype.hasOwnProperty.call(el._attrs, toAttr(prop));
      },
    });
  }

  function makeStyle() {
    const map = {};
    return new Proxy(map, {
      get(target, prop) {
        if (prop === "setProperty") return (k, v) => {
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          target[k] = String(v);
          target[camel] = String(v);
        };
        if (prop === "removeProperty") return (k) => {
          const camel = k.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete target[k];
          delete target[camel];
        };
        if (prop === "getPropertyValue") return (k) => target[k] || "";
        return target[prop] ?? "";
      },
      set(target, prop, val) {
        target[prop] = String(val ?? "");
        return true;
      },
    });
  }

  function parseHtmlFragment(html, ownerDoc) {
    const rootNode = createElement("div", ownerDoc);
    const stack = [rootNode];
    const voidTags = new Set(["img", "input", "br", "hr", "meta", "link", "path", "circle", "rect", "ellipse"]);
    const tokenRe = /<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^<>]*?)?)\s*(\/?)>|([^<]+)/g;
    let m;
    while ((m = tokenRe.exec(String(html || "")))) {
      const top = stack[stack.length - 1];
      if (m[1]) {
        const tag = m[1].toUpperCase();
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === tag) {
            stack.length = i;
            break;
          }
        }
      } else if (m[2]) {
        const tag = m[2].toLowerCase();
        const el = createElement(tag, ownerDoc);
        const attrStr = m[3] || "";
        const attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        let am;
        while ((am = attrRe.exec(attrStr))) {
          const k = am[1];
          const v = am[2] ?? am[3] ?? am[4] ?? "";
          el.setAttribute(k, decodeEntities(v));
        }
        top.appendChild(el);
        if (!m[4] && !voidTags.has(tag)) stack.push(el);
      } else if (m[5]) {
        const txt = decodeEntities(m[5]);
        if (txt) top._textParts.push(txt);
      }
    }
    return [...rootNode.children];
  }

  function matchSimple(el, sel) {
    if (!el || el.nodeType !== 1) return false;
    let s = sel.trim();
    if (!s || s === "*") return true;

    const notMatches = [];
    s = s.replace(/:not\(([^()]+)\)/g, (_, inner) => {
      notMatches.push(inner.trim());
      return "";
    });
    for (const nm of notMatches) {
      if (matchSelector(el, nm)) return false;
    }

    const isMatches = [];
    s = s.replace(/:is\(([^()]+)\)/g, (_, inner) => {
      isMatches.push(inner.trim());
      return "";
    });
    for (const im of isMatches) {
      if (!matchSelector(el, im)) return false;
    }

    const attrRe = /\[\s*([a-zA-Z0-9_-]+)(?:\s*([*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\s*\]/g;
    let am;
    while ((am = attrRe.exec(s))) {
      const name = am[1];
      const op = am[2];
      const want = am[3] ?? am[4] ?? am[5];
      const has = Object.prototype.hasOwnProperty.call(el._attrs, name);
      if (!op) {
        if (!has) return false;
      } else {
        if (!has) return false;
        const actual = String(el._attrs[name] ?? "");
        if (op === "=" && actual !== want) return false;
        if (op === "*=" && !actual.includes(want)) return false;
        if (op === "^=" && !actual.startsWith(want)) return false;
        if (op === "$=" && !actual.endsWith(want)) return false;
      }
    }
    s = s.replace(attrRe, "");

    const idRe = /#([a-zA-Z0-9_-]+)/g;
    let im;
    while ((im = idRe.exec(s))) {
      if (el.id !== im[1]) return false;
    }
    s = s.replace(idRe, "");

    const clsRe = /\.([a-zA-Z0-9_-]+)/g;
    let cm;
    while ((cm = clsRe.exec(s))) {
      if (!el.classList.contains(cm[1])) return false;
    }
    s = s.replace(clsRe, "");

    s = s.trim();
    if (s && s !== "*" && el.tagName.toLowerCase() !== s.toLowerCase()) return false;
    return true;
  }

  function matchSingleSelector(el, sel, scopeRoot = null) {
    let s = sel.trim();
    const scoped = s.startsWith(":scope");
    if (scoped) s = s.slice(6).trim();

    const parts = [];
    let cur = "";
    let depth = 0;
    let pendingComb = null;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (ch === "[" || ch === "(") depth++;
      else if (ch === "]" || ch === ")") depth--;
      if (depth === 0 && (ch === ">" || /\s/.test(ch))) {
        if (cur) {
          parts.push({ comb: pendingComb, sel: cur });
          cur = "";
          pendingComb = null;
        }
        if (ch === ">") pendingComb = ">";
        else if (!pendingComb) pendingComb = " ";
      } else {
        cur += ch;
      }
    }
    if (cur) parts.push({ comb: pendingComb, sel: cur });
    if (!parts.length) return false;

    const matchFrom = (node, idx) => {
      if (!node || !matchSimple(node, parts[idx].sel)) return false;
      const comb = parts[idx].comb;
      if (idx === 0) {
        if (!scoped) return true;
        if (comb === ">") return node.parentElement === scopeRoot;
        let p = node.parentElement;
        while (p) {
          if (p === scopeRoot) return true;
          p = p.parentElement;
        }
        return false;
      }
      if (comb === ">") {
        return matchFrom(node.parentElement, idx - 1);
      }
      let p = node.parentElement;
      while (p) {
        if (matchFrom(p, idx - 1)) return true;
        p = p.parentElement;
      }
      return false;
    };
    return matchFrom(el, parts.length - 1);
  }

  function splitSelectorList(selector) {
    const out = [];
    let cur = "";
    let depth = 0;
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i];
      if (ch === "[" || ch === "(") depth++;
      else if (ch === "]" || ch === ")") depth--;
      if (depth === 0 && ch === ",") {
        if (cur.trim()) out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) out.push(cur.trim());
    return out;
  }

  function matchSelector(el, selector, scopeRoot = null) {
    return splitSelectorList(selector).some((part) => matchSingleSelector(el, part, scopeRoot));
  }

  function walkDescendants(root, out = []) {
    for (const ch of root.children) {
      out.push(ch);
      walkDescendants(ch, out);
    }
    return out;
  }

  function createElement(tagName, ownerDoc = doc) {
    const el = {
      nodeType: 1,
      tagName: String(tagName || "div").toUpperCase(),
      parentElement: null,
      children: [],
      _attrs: {},
      _textParts: [],
      _listeners: new Map(),
      style: makeStyle(),
      scrollLeft: 0,
      scrollTop: 0,
      clientWidth: 0,
      clientHeight: 0,
      offsetWidth: 0,
      offsetHeight: 0,
      offsetTop: 0,
      hidden: false,
      _rect: defaultRect ? { ...defaultRect } : null,
      _lastFocusOpts: null,
      get parentNode() { return this.parentElement; },
      set parentNode(v) { this.parentElement = v; },
      get isConnected() {
        let n = this;
        while (n) {
          if (n === ownerDoc.documentElement) return true;
          n = n.parentElement;
        }
        return false;
      },
      get offsetParent() {
        return this.isConnected && !this.hidden && this.style.display !== "none" ? ownerDoc.body : null;
      },
      get firstElementChild() { return this.children[0] || null; },
      get lastElementChild() { return this.children[this.children.length - 1] || null; },
      get nextElementSibling() {
        if (!this.parentElement) return null;
        const i = this.parentElement.children.indexOf(this);
        return i >= 0 ? this.parentElement.children[i + 1] || null : null;
      },
      get previousElementSibling() {
        if (!this.parentElement) return null;
        const i = this.parentElement.children.indexOf(this);
        return i > 0 ? this.parentElement.children[i - 1] || null : null;
      },
      get id() { return this._attrs.id || ""; },
      set id(v) { this._attrs.id = String(v); },
      get className() { return this._attrs.class || ""; },
      set className(v) { this._attrs.class = String(v); },
      get value() { return this._value !== undefined ? this._value : (this._attrs.value || ""); },
      set value(v) { this._value = String(v ?? ""); this._attrs.value = this._value; },
      get disabled() { return this.hasAttribute("disabled"); },
      set disabled(v) { if (v) this.setAttribute("disabled", ""); else this.removeAttribute("disabled"); },
      get tabIndex() { return this._attrs.tabindex !== undefined ? Number(this._attrs.tabindex) : (this.tagName === "BUTTON" || this.tagName === "A" || this.tagName === "INPUT" ? 0 : -1); },
      set tabIndex(v) { this._attrs.tabindex = String(v); },
      get textContent() {
        const own = this._textParts.join("");
        const kids = this.children.map((c) => c.textContent).join("");
        return own + kids;
      },
      set textContent(v) {
        this.children.forEach((c) => { c.parentElement = null; });
        this.children = [];
        this._textParts = [String(v ?? "")];
      },
      get innerHTML() { return this._innerHTML || ""; },
      set innerHTML(html) {
        this._innerHTML = String(html ?? "");
        this.children.forEach((c) => { c.parentElement = null; });
        this.children = [];
        this._textParts = [];
        const nodes = parseHtmlFragment(this._innerHTML, ownerDoc);
        for (const n of nodes) this.appendChild(n);
      },
      setAttribute(k, v) {
        this._attrs[k] = String(v);
        if (k === "value") this._value = String(v);
        if (k === "style") {
          for (const decl of String(v).split(";")) {
            const [pk, pv] = decl.split(":");
            if (pk && pv !== undefined) this.style.setProperty(pk.trim(), pv.trim());
          }
        }
      },
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null; },
      hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this._attrs, k); },
      removeAttribute(k) { delete this._attrs[k]; },
      toggleAttribute(k, force) {
        const has = this.hasAttribute(k);
        const want = force === undefined ? !has : !!force;
        if (want) this._attrs[k] = "";
        else delete this._attrs[k];
        return want;
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx >= 0) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      append(...nodes) { for (const n of nodes) if (n && n.nodeType === 1) this.appendChild(n); },
      prepend(child) {
        if (!child) return;
        if (child.parentElement) {
          const idx = child.parentElement.children.indexOf(child);
          if (idx >= 0) child.parentElement.children.splice(idx, 1);
        }
        child.parentElement = this;
        this.children.unshift(child);
      },
      before(node) {
        if (!this.parentElement || !node) return;
        if (node.parentElement) {
          const idx = node.parentElement.children.indexOf(node);
          if (idx >= 0) node.parentElement.children.splice(idx, 1);
        }
        const i = this.parentElement.children.indexOf(this);
        node.parentElement = this.parentElement;
        this.parentElement.children.splice(Math.max(0, i), 0, node);
      },
      remove() {
        if (!this.parentElement) return;
        const i = this.parentElement.children.indexOf(this);
        if (i >= 0) this.parentElement.children.splice(i, 1);
        this.parentElement = null;
        if (ownerDoc.activeElement === this || this.contains(ownerDoc.activeElement)) {
          ownerDoc.activeElement = ownerDoc.body;
        }
      },
      cloneNode(deep) {
        const c = createElement(this.tagName.toLowerCase(), ownerDoc);
        c._attrs = { ...this._attrs };
        c._textParts = [...this._textParts];
        if (deep) for (const ch of this.children) c.appendChild(ch.cloneNode(true));
        return c;
      },
      contains(other) {
        let n = other;
        while (n) {
          if (n === this) return true;
          n = n.parentElement;
        }
        return false;
      },
      matches(sel) { return matchSelector(this, sel); },
      closest(sel) {
        let n = this;
        while (n && n.nodeType === 1) {
          if (matchSelector(n, sel)) return n;
          n = n.parentElement;
        }
        return null;
      },
      querySelectorAll(sel) {
        return walkDescendants(this).filter((n) => matchSelector(n, sel, this));
      },
      querySelector(sel) {
        return this.querySelectorAll(sel)[0] || null;
      },
      getBoundingClientRect() {
        if (typeof this._rect === "function") return this._rect();
        if (this._rect) return { ...this._rect };
        const w = this.offsetWidth || this.clientWidth || 0;
        const h = this.offsetHeight || this.clientHeight || 0;
        return { left: 0, top: this.offsetTop || 0, right: w, bottom: (this.offsetTop || 0) + h, width: w, height: h };
      },
      scrollTo(opts) {
        if (opts && typeof opts === "object") {
          if (typeof opts.top === "number") this.scrollTop = opts.top;
          if (typeof opts.left === "number") this.scrollLeft = opts.left;
        }
      },
      addEventListener(type, fn, opts = false) { addListener(this._listeners, type, fn, opts); },
      removeEventListener(type, fn, opts = false) { removeListener(this._listeners, type, fn, opts); },
      dispatchEvent(ev) {
        return dispatchEvent(this, ev);
      },
      focus(opts) {
        this._lastFocusOpts = opts || null;
        const prev = ownerDoc.activeElement;
        if (prev && prev !== this) dispatchEvent(prev, { type: "blur", target: prev, bubbles: false });
        ownerDoc.activeElement = this;
        dispatchEvent(this, { type: "focus", target: this, bubbles: false });
        dispatchEvent(this, { type: "focusin", target: this, bubbles: true });
      },
      click() {
        return dispatchEvent(this, { type: "click", target: this, bubbles: true });
      },
    };
    el.classList = makeClassList(el);
    el.dataset = makeDataset(el);
    return el;
  }

  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false }),
    addEventListener(type, fn, opts = false) { addListener(winListeners, type, fn, opts); },
    removeEventListener(type, fn, opts = false) { removeListener(winListeners, type, fn, opts); },
    dispatchEvent(ev) { return dispatchEvent(win, ev); },
  };

  function dispatchEvent(target, raw) {
    const ev = {
      defaultPrevented: false,
      _stopped: false,
      _immStopped: false,
      bubbles: raw.bubbles !== false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this._stopped = true; },
      stopImmediatePropagation() { this._stopped = true; this._immStopped = true; },
      ...raw,
      target: raw.target || target,
    };

    const chain = [];
    if (target !== win && target !== doc) {
      let n = target;
      while (n) {
        chain.unshift(n);
        n = n.parentElement;
      }
      chain.unshift(doc);
      chain.unshift(win);
    } else if (target === doc) {
      chain.push(win, doc);
    } else {
      chain.push(win);
    }

    const run = (node, capture) => {
      const map = node === win ? winListeners : node._listeners;
      const list = [...(map.get(`${ev.type}:${capture ? 1 : 0}`) || [])];
      for (const fn of list) {
        ev.currentTarget = node;
        fn(ev);
        if (ev._immStopped) return;
      }
    };

    for (let i = 0; i < chain.length - 1; i++) {
      run(chain[i], true);
      if (ev._stopped) return ev;
    }
    const leaf = chain[chain.length - 1];
    run(leaf, true);
    if (ev._immStopped) return ev;
    run(leaf, false);
    if (ev._stopped || !ev.bubbles) return ev;
    for (let i = chain.length - 2; i >= 0; i--) {
      run(chain[i], false);
      if (ev._stopped) return ev;
    }
    return ev;
  }

  doc.documentElement = createElement("html", doc);
  doc.head = createElement("head", doc);
  doc.body = createElement("body", doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = activeElement === "body" ? doc.body : activeElement;
  doc.createElement = (tag) => createElement(tag, doc);
  doc.getElementById = (id) => doc.documentElement.querySelector(`#${id}`);
  doc.querySelector = (s) => doc.documentElement.querySelector(s);
  doc.querySelectorAll = (s) => doc.documentElement.querySelectorAll(s);
  doc.addEventListener = (type, fn, opts = false) => addListener(doc._listeners, type, fn, opts);
  doc.removeEventListener = (type, fn, opts = false) => removeListener(doc._listeners, type, fn, opts);
  doc.dispatchEvent = (ev) => dispatchEvent(doc, ev);

  return { doc, win, dispatchEvent, createElement, makeEl: createElement, makeEvent };
}
