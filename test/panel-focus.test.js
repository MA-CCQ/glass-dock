'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...names) { names.forEach((n) => set.add(n)); },
    remove(...names) { names.forEach((n) => set.delete(n)); },
    contains(n) { return set.has(n); },
    toggle(n, force) {
      if (force === undefined) {
        if (set.has(n)) { set.delete(n); return false; }
        set.add(n); return true;
      }
      if (force) set.add(n);
      else set.delete(n);
      return Boolean(force);
    },
    toArray() { return Array.from(set); },
  };
}

function makeEl(tag, id = '', docRef = null) {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    classList: makeClassList(),
    style: { setProperty(k, v) { this[k] = v; } },
    children,
    parentNode: null,
    isConnected: true,
    scrollLeft: 0,
    scrollWidth: 400,
    clientWidth: 400,
    title: '',
    textContent: '',
    innerHTML: '',
    set className(v) {
      el.classList = makeClassList(String(v || '').split(/\s+/).filter(Boolean));
    },
    get className() {
      return el.classList.toArray().join(' ');
    },
    setAttribute(k, v) { attrs.set(k, v); },
    setAttributeNS(_ns, k, v) { attrs.set(k, v); },
    getAttribute(k) { return attrs.get(k); },
    removeAttribute(k) { attrs.delete(k); },
    append(...nodes) { nodes.forEach((n) => this.appendChild(n)); },
    appendChild(n) { n.parentNode = el; children.push(n); return n; },
    replaceChildren(...nodes) {
      children.length = 0;
      nodes.forEach((n) => { n.parentNode = el; children.push(n); });
    },
    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    },
    querySelectorAll(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : '';
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (cls && c.classList && c.classList.contains(cls)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    getBoundingClientRect() {
      const idx = el.parentNode ? el.parentNode.children.indexOf(el) : 0;
      const left = 26 + Math.max(0, idx) * 76;
      return { left, top: 12, right: left + 72, bottom: 72, width: 72, height: 60 };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      const e = {
        type,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...evt,
      };
      for (const fn of listeners.get(type) || []) fn(e);
      return e;
    },
    matches(sel) {
      if (sel === ':focus-visible') return docRef.activeElement === el && Boolean(el._focusVisible);
      return false;
    },
    focus(opts = {}) {
      const prev = docRef.activeElement;
      if (prev && prev !== el && prev.blur) prev.blur();
      docRef.activeElement = el;
      el._focusVisible = Boolean(opts.focusVisible);
      el.dispatch('focus');
    },
    blur() {
      if (docRef.activeElement === el) docRef.activeElement = null;
      el._focusVisible = false;
      el.dispatch('blur');
    },
    click(evt = { detail: 0 }) {
      el.dispatch('click', evt);
    },
    scrollIntoView() {},
  };
  return el;
}

function panelFixture() {
  const opened = [];
  const docListeners = new Map();
  const winListeners = new Map();
  const byId = new Map();

  const doc = {
    activeElement: null,
    body: null,
    getElementById(id) { return byId.get(id) || null; },
    createElement(tag) {
      if (tag === 'canvas') {
        return {
          width: 0,
          height: 0,
          getContext() {
            return {
              createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
              putImageData() {},
            };
          },
          toDataURL: () => 'data:image/png;base64,',
        };
      }
      return makeEl(tag, '', doc);
    },
    querySelectorAll(sel) {
      return shell.querySelectorAll(sel);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      const e = {
        type,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        ...evt,
      };
      for (const fn of docListeners.get(type) || []) fn(e);
      return e;
    },
  };

  doc.body = makeEl('body', 'body', doc);
  const shell = makeEl('div', 'shell', doc);
  shell.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 84, width: 600, height: 84 });
  const ids = [
    'shell', 'dockTrack', 'dockContent', 'scrollLeftBtn', 'scrollRightBtn',
    'scrollBar', 'scrollThumb', 'pins', 'running', 'runningGroup',
    'runningDivider', 'runningCount', 'desk', 'deskCount', 'loupe', 'loupeMap', 'backdropImg',
  ];
  byId.set('shell', shell);
  for (const id of ids.slice(1)) {
    const node = makeEl('div', id, doc);
    byId.set(id, node);
    shell.appendChild(node);
  }

  let onVisibleCb = null;
  let onStateCb = null;
  const dockApi = {
    open(p) { opened.push(p); },
    focusWindow(id) { opened.push('win:' + id); },
    focusWindowGroup(idsList) { opened.push('group:' + idsList.join(',')); },
    hide() {},
    context() {},
    reportReducedMotion() {},
    onState(cb) { onStateCb = cb; },
    onWindows() {},
    onVisible(cb) { onVisibleCb = cb; },
    onBackdrop() {},
    onBackdropImage() {},
    getState: () => Promise.resolve({ pins: [], desk: [] }),
    getWindows: () => Promise.resolve({ pinsRunning: {}, unpinned: [] }),
  };

  const win = {
    dock: dockApi,
    matchMedia: () => ({ matches: true, addEventListener() {} }),
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatch(type, evt = {}) {
      for (const fn of winListeners.get(type) || []) fn(evt);
    },
  };

  const context = vm.createContext({
    window: win,
    document: doc,
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame() {},
    Date,
    Math,
    Set,
    Array,
    Promise,
    Number,
    String,
    Boolean,
  });

  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.js'), 'utf8');
  vm.runInContext(src, context);

  onStateCb({
    pins: [
      { name: 'AppA', path: 'C:\\AppA.exe', kind: 'app', icon: '' },
      { name: 'AppB', path: 'C:\\AppB.exe', kind: 'app', icon: '' },
    ],
    desk: [],
  });

  return {
    doc,
    win,
    opened,
    loupeEl: byId.get('loupe'),
    tiles: () => doc.querySelectorAll('.tile'),
    setVisible: (v) => onVisibleCb && onVisibleCb(v),
  };
}

test('panel.css guards :focus-visible from stacking under .loupe and styles .loupe.kb-focus', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'panel.css'), 'utf8');
  assert.match(css, /\.tile:focus-visible:not\(\.magnified\)/);
  assert.doesNotMatch(css, /\.tile:focus-visible\s*\{/);
  assert.match(css, /\.loupe\.active\.kb-focus\s*\{/);
});

test('hovering a tile and pressing Enter activates it without stacking a keyboard focus border', () => {
  const f = panelFixture();
  const [tileA, tileB] = f.tiles();

  tileA.dispatch('pointerenter', { clientX: 60, clientY: 42 });
  assert.equal(tileA.classList.contains('magnified'), true);
  assert.equal(f.loupeEl.classList.contains('active'), true);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), false);

  const keyEvt = f.doc.dispatch('keydown', { key: 'Enter' });
  assert.equal(keyEvt.defaultPrevented, true);
  assert.deepEqual(f.opened, ['C:\\AppA.exe']);
  assert.equal(f.doc.activeElement, null);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), false);

  // Mouse click also clears focus so hovering another tile + Enter targets the hovered tile cleanly.
  tileA.focus();
  tileA.click({ detail: 1 });
  assert.equal(f.doc.activeElement, null);

  tileB.dispatch('pointerenter', { clientX: 136, clientY: 42 });
  f.doc.dispatch('keydown', { key: 'Enter' });
  assert.deepEqual(f.opened, ['C:\\AppA.exe', 'C:\\AppA.exe', 'C:\\AppB.exe']);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), false);
});

test('keyboard navigation uses single outer .loupe.kb-focus ring and clears on pointer hover or hide', () => {
  const f = panelFixture();
  const [tileA, tileB] = f.tiles();

  f.doc.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(f.doc.activeElement, tileA);
  assert.equal(tileA.classList.contains('magnified'), true);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), true);

  tileB.dispatch('pointerenter', { clientX: 136, clientY: 42 });
  assert.equal(f.doc.activeElement, null);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), false);
  assert.equal(tileB.classList.contains('magnified'), true);

  f.doc.dispatch('keydown', { key: 'ArrowRight' });
  assert.equal(f.loupeEl.classList.contains('kb-focus'), true);

  f.setVisible(false);
  assert.equal(f.doc.activeElement, null);
  assert.equal(f.loupeEl.classList.contains('active'), false);
  assert.equal(f.loupeEl.classList.contains('kb-focus'), false);
});
