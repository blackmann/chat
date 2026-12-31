// Loaded into every page the browser tab shows, before the page's own
// scripts. It reports to the app with window.ipc.postMessage(JSON), and the
// app calls back through window.__chat.
(() => {
  if (window.top !== window || window.__chat) return;
  const post = (message) => {
    try {
      window.ipc.postMessage(JSON.stringify(message));
    } catch (_) {}
  };
  const show = (value) => {
    if (typeof value === "string") return value;
    if (value instanceof Error) return value.stack || String(value);
    try {
      return JSON.stringify(value);
    } catch (_) {
      return String(value);
    }
  };

  // ── Console output and uncaught errors, for the agent to read ─────────────
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      post({ kind: "console", level, text: args.map(show).join(" ").slice(0, 4000) });
      original(...args);
    };
  }
  window.addEventListener("error", (e) => {
    post({ kind: "console", level: "error", text: `${e.message} (${e.filename}:${e.lineno}:${e.colno})` });
  });
  window.addEventListener("unhandledrejection", (e) => {
    post({ kind: "console", level: "error", text: `Unhandled rejection: ${show(e.reason)}` });
  });

  // ── Moves within the page: a router's, or a hash's ────────────────────────
  // No page load comes of these, so the app is told to read the address again.
  const moved = () => post({ kind: "moved" });
  for (const method of ["pushState", "replaceState"]) {
    const original = history[method];
    history[method] = function (...args) {
      const result = original.apply(this, args);
      moved();
      return result;
    };
  }
  window.addEventListener("popstate", moved);
  window.addEventListener("hashchange", moved);

  // ── Annotating: pick an element, say what should change ───────────────────
  // Everything drawn lives in a closed shadow root, so the page's styles
  // can't reach it and its scripts can't see it.
  const STYLES = ["display", "position", "width", "height", "margin", "padding", "color", "background-color",
    "font-family", "font-size", "font-weight", "line-height", "border", "border-radius", "gap", "opacity"];
  let host = null, ui = null, on = false, hovered = null, picked = null, next = 1;
  // `picked` is { el, area?, pin? }: an element, a dragged-out area of the
  // page, or a pin being changed. `climbed`: the elements ↑ went up from.
  let climbed = [], drag = null, dragged = false;
  const pins = [];

  const mount = () => {
    if (host) return;
    host = document.createElement("chat-annotate");
    host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>
      * { box-sizing: border-box; font: 13px/1.4 -apple-system, system-ui, sans-serif; }
      .box { position: fixed; border: 2px solid #3b82f6; background: rgba(59,130,246,.12); border-radius: 3px; display: none; }
      .tag { position: fixed; background: #1e40af; color: #fff; padding: 1px 6px; border-radius: 4px; font-size: 11px; line-height: 18px; display: none; white-space: nowrap; }
      .tag .dim { opacity: .7; margin-left: 6px; font-variant-numeric: tabular-nums; }
      .head { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; color: #52525b; font-size: 12px; }
      .head .what { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #111; font-weight: 500; }
      .head button, button.remove { background: transparent; color: #52525b; padding: 2px 6px; font-size: 12px; }
      .head button:hover, button.remove:hover { background: #f4f4f5; color: #111; }
      .grow { flex: 1; }
      .card { position: fixed; width: 300px; background: #fff; color: #111; border: 1px solid #d4d4d8; border-radius: 10px;
        box-shadow: 0 10px 30px rgba(0,0,0,.18); padding: 10px; display: none; pointer-events: auto; }
      .card textarea { width: 100%; min-height: 64px; resize: vertical; border: 1px solid #d4d4d8; border-radius: 6px; padding: 6px 8px; outline: none; }
      .card textarea:focus { border-color: #3b82f6; }
      .row { display: flex; gap: 6px; justify-content: flex-end; align-items: center; margin-top: 8px; }
      button { border: 0; border-radius: 6px; padding: 4px 10px; cursor: pointer; background: #f4f4f5; color: #111; }
      button.send, button.save { background: #2563eb; color: #fff; }
      .pin { position: fixed; width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 10px; background: #2563eb; color: #fff;
        font: 600 11px/20px -apple-system, sans-serif; text-align: center; box-shadow: 0 1px 4px rgba(0,0,0,.3); pointer-events: auto; cursor: pointer; }
      .pin:hover { transform: scale(1.15); }
      .banner { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); background: #18181b; color: #fff; padding: 4px 12px;
        border-radius: 14px; font-size: 12px; display: none; }
    </style>
    <div class="box"></div><div class="tag"></div><div class="pins"></div>
    <div class="banner">Click or drag to comment · ↑ selects the parent</div>
    <div class="card"><div class="head"><span class="what"></span><button class="up" title="Select the element around it (↑)">↑ Parent</button></div>
      <textarea placeholder="What should change here?"></textarea>
      <div class="row"><button class="remove" title="Take it out of the message">Remove</button><span class="grow"></span>
        <button class="add" title="Add to the message (↵)">Add to chat</button><button class="send" title="Add and send now (⌘↵)">Send</button>
        <button class="save" title="Save (↵)">Save</button></div></div>`;
    ui = {
      box: root.querySelector(".box"), tag: root.querySelector(".tag"), card: root.querySelector(".card"),
      text: root.querySelector("textarea"), pins: root.querySelector(".pins"), banner: root.querySelector(".banner"),
      what: root.querySelector(".what"), up: root.querySelector(".up"),
      buttons: Object.fromEntries(["add", "send", "save", "remove"].map((b) => [b, root.querySelector("." + b)])),
    };
    ui.buttons.add.addEventListener("click", () => submit(false));
    ui.buttons.send.addEventListener("click", () => submit(true));
    ui.buttons.save.addEventListener("click", () => submit(false));
    ui.buttons.remove.addEventListener("click", removePin);
    ui.up.addEventListener("click", () => { widen(); ui.text.focus(); });
    ui.text.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submit(e.metaKey || e.ctrlKey); }
      if (e.key === "Escape") { e.preventDefault(); closeCard(); }
    });
    document.documentElement.appendChild(host);
  };

  const ours = (e) => host && e.composedPath().includes(host);
  const describe = (el) => {
    let s = el.localName;
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };
  // What a person would call an element: the words on it, what it's
  // labelled as, or what kind of thing it is. As the app names chips.
  const KINDS = { h1: "heading", h2: "heading", h3: "heading", h4: "heading", h5: "heading", h6: "heading", button: "button",
    a: "link", img: "image", picture: "image", svg: "icon", input: "field", textarea: "field", select: "field", ul: "list", ol: "list",
    li: "list item", nav: "navigation", header: "header", footer: "footer", form: "form", video: "video", table: "table" };
  const clip = (s) => {
    s = (s || "").replace(/\s+/g, " ").trim();
    return s.length > 24 ? s.slice(0, 24).trimEnd() + "…" : s;
  };
  const nameOf = (el) => {
    const words = clip(el.innerText);
    if (words) return words;
    for (const a of ["aria-label", "placeholder", "alt", "title", "value"]) {
      const v = clip(el.getAttribute && el.getAttribute(a));
      if (v) return v;
    }
    return KINDS[el.localName] || describe(el);
  };
  // The tag above a box: its name, and its size.
  const label = (tag, name, w, h) => {
    tag.textContent = name;
    const dim = document.createElement("span");
    dim.className = "dim";
    dim.textContent = `${Math.round(w)}\u00d7${Math.round(h)}`;
    tag.appendChild(dim);
  };
  // `area`: a rect of its own, rather than the element's.
  const place = (el, area) => {
    if (!el && !area) { ui.box.style.display = ui.tag.style.display = "none"; return; }
    const r = area || el.getBoundingClientRect();
    Object.assign(ui.box.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
    label(ui.tag, area ? "Area" : nameOf(el), r.width, r.height);
    Object.assign(ui.tag.style, { display: "block", left: Math.max(0, r.left) + "px", top: (r.top > 22 ? r.top - 22 : r.top + r.height + 4) + "px" });
  };

  // A selector that finds this element alone in its own document (a canvas
  // screen's, as well as this page's), as short as it can be.
  const selector = (el) => {
    const doc = el.ownerDocument;
    const unique = (s) => { try { return doc.querySelectorAll(s).length === 1; } catch (_) { return false; } };
    if (el.id && unique("#" + CSS.escape(el.id))) return "#" + CSS.escape(el.id);
    const parts = [];
    for (let node = el; node && node.nodeType === 1 && node !== doc.documentElement; node = node.parentElement) {
      if (node !== el && node.id && unique("#" + CSS.escape(node.id))) { parts.unshift("#" + CSS.escape(node.id)); break; }
      let part = node.localName;
      const cls = [...node.classList].filter((c) => c.length < 40 && !/[:\[\]\/]/.test(c)).slice(0, 2);
      if (cls.length) part += "." + cls.map((c) => CSS.escape(c)).join(".");
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((c) => c.localName === node.localName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      parts.unshift(part);
      if (unique(parts.join(" > "))) break;
    }
    return parts.join(" > ");
  };
  // The element's markup, cut short: its own tag in full, its insides summarized.
  const markup = (el) => {
    const html = el.outerHTML;
    if (html.length <= 1500) return html;
    const open = html.slice(0, html.indexOf(">") + 1);
    const text = (el.innerText || "").trim().replace(/\s+/g, " ").slice(0, 300);
    return `${open}\n  <!-- ${el.children.length} children; text: ${JSON.stringify(text)} -->\n</${el.localName}>`;
  };
  // Where a dev build says the element was written, if it says.
  const source = (el) => {
    for (let node = el; node; node = node.parentElement) {
      const fiberKey = Object.keys(node).find((k) => k.startsWith("__reactFiber$"));
      for (let f = fiberKey && node[fiberKey]; f; f = f.return) {
        const s = f._debugSource;
        if (s && s.fileName) return `${s.fileName}:${s.lineNumber}`;
      }
      const vue = node.__vueParentComponent;
      if (vue && vue.type && vue.type.__file) return vue.type.__file;
      const svelte = node.__svelte_meta;
      if (svelte && svelte.loc) return `${svelte.loc.file}:${svelte.loc.line + 1}`;
      const data = node.getAttribute && (node.getAttribute("data-source") || node.getAttribute("data-inspector-relative-path"));
      if (data) return data;
    }
    return null;
  };

  // The comment card beside its element: below it if there's room, else above.
  const rectOf = (p) => p.area || p.el.getBoundingClientRect();
  const placeCard = (p) => {
    const r = rectOf(p);
    const left = Math.min(Math.max(8, r.left), innerWidth - 308);
    const bottom = r.top + r.height;
    const below = bottom + 170 < innerHeight;
    Object.assign(ui.card.style, { left: left + "px", top: (below ? bottom + 8 : Math.max(8, r.top - 170)) + "px" });
  };
  // What the card says it's about, and the buttons that fit: a new comment's,
  // or a pin's.
  const showCard = () => {
    const p = picked;
    ui.what.textContent = p.area ? "Area" : nameOf(p.el);
    ui.up.style.display = p.pin || p.area || !p.el.parentElement || p.el.parentElement === document.documentElement ? "none" : "";
    for (const b of ["add", "send"]) ui.buttons[b].style.display = p.pin ? "none" : "";
    for (const b of ["save", "remove"]) ui.buttons[b].style.display = p.pin ? "" : "none";
    place(p.el, p.area);
    placeCard(p);
    ui.card.style.display = "block";
    ui.banner.style.display = "none";
  };
  const openCard = (p) => {
    picked = p;
    showCard();
    ui.text.value = p.pin ? p.pin.comment : "";
    ui.text.focus();
  };
  const closeCard = () => {
    picked = null;
    // Escape again then means the next thing, not the hidden box.
    ui.text.blur();
    ui.card.style.display = "none";
    if (on) ui.banner.style.display = "block";
    place(on ? hovered : null);
  };
  // ↑: the element around the one picked or pointed at; ↓ goes back.
  const widen = () => {
    const el = picked ? picked.el : hovered;
    if (!el || (picked && (picked.pin || picked.area))) return;
    const parent = el.parentElement;
    if (!parent || parent === document.documentElement) return;
    climbed.push(el);
    if (picked) { picked.el = parent; showCard(); } else { hovered = parent; place(hovered); }
  };
  const narrow = () => {
    if (!climbed.length || (picked && (picked.pin || picked.area))) return;
    const el = climbed.pop();
    if (picked) { picked.el = el; showCard(); } else { hovered = el; place(hovered); }
  };
  // What the agent is told about an element, wherever it is.
  const details = (el) => {
    const computed = el.ownerDocument.defaultView.getComputedStyle(el);
    const styles = {};
    for (const name of STYLES) styles[name] = computed.getPropertyValue(name);
    return { selector: selector(el), html: markup(el), text: (el.innerText || "").trim().slice(0, 300), styles, source: source(el) };
  };
  // `send`: the message goes as soon as the annotation is in it.
  const submit = (send) => {
    const p = picked, comment = ui.text.value.trim();
    if (!p || !comment) { ui.text.focus(); return; }
    // A pin's comment, changed.
    if (p.pin) {
      p.pin.comment = comment;
      post({ kind: "annotation_edit", id: p.pin.id, comment });
      closeCard();
      return;
    }
    const r = rectOf(p);
    const id = next++;
    // Out of the way before the app takes its picture.
    ui.card.style.display = ui.box.style.display = ui.tag.style.display = ui.banner.style.display = "none";
    picked = null;
    climbed = [];
    pins.push({ id, el: p.el, comment, area: p.area && { dx: p.area.left - p.el.getBoundingClientRect().left, dy: p.area.top - p.el.getBoundingClientRect().top } });
    requestAnimationFrame(() => requestAnimationFrame(() => post({
      kind: "annotation", id, comment, send, ...details(p.el), scope: p.area ? "area" : null,
      rect: { x: r.left, y: r.top, width: r.width, height: r.height },
      viewport: { width: innerWidth, height: innerHeight }, url: location.href, title: document.title,
    })));
  };
  const removePin = () => {
    const pin = picked && picked.pin;
    if (!pin) return;
    const at = pins.indexOf(pin);
    if (at >= 0) pins.splice(at, 1);
    post({ kind: "annotation_remove", id: pin.id });
    closeCard();
    drawPins();
  };
  const drawPins = () => {
    if (!ui) return;
    ui.pins.innerHTML = "";
    for (const pin of pins) {
      if (!pin.n || !pin.el.isConnected) continue;
      const r = pin.el.getBoundingClientRect();
      const dot = document.createElement("div");
      dot.className = "pin";
      dot.textContent = pin.n;
      dot.title = pin.comment;
      Object.assign(dot.style, { left: r.left + (pin.area ? pin.area.dx : 0) + "px", top: r.top + (pin.area ? pin.area.dy : 0) + "px" });
      // Clicked: what was said, to change or take out.
      dot.addEventListener("click", (e) => { e.stopPropagation(); openCard({ el: pin.el, pin }); });
      ui.pins.appendChild(dot);
    }
  };
  // Boxes are drawn where the element is on screen: redrawn as anything scrolls.
  addEventListener("scroll", () => {
    drawPins();
    if (!on || !ui) return;
    if (picked) { if (!picked.area) { place(picked.el); placeCard(picked); } } else place(hovered);
  }, true);
  addEventListener("resize", drawPins);

  // While annotating, the page's own clicks and presses stop here.
  const swallow = (e) => {
    if (!on || ours(e)) return;
    // Pointer events: with their default prevented, no mouse ones follow.
    if (e.type === "pointerdown" || e.type === "pointerup") track(e);
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu", "submit"]) {
    addEventListener(type, swallow, true);
  }
  // Dragging over the page marks an area rather than an element.
  const areaOf = (a, b) => ({ left: Math.min(a.x, b.x), top: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });
  // The smallest element holding the whole area.
  const holder = (area) => {
    let el = document.elementFromPoint(area.left + area.width / 2, area.top + area.height / 2);
    if (el === host) return document.body;
    for (; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.left <= area.left && r.top <= area.top && r.right >= area.left + area.width && r.bottom >= area.top + area.height) return el;
    }
    return document.body;
  };
  // Called by `swallow`, which keeps these from everything else.
  function track(e) {
    if (e.type === "pointerdown") {
      if (picked || e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY };
      dragged = false;
    } else if (drag) {
      const area = dragged && areaOf(drag, { x: e.clientX, y: e.clientY });
      drag = null;
      if (area) openCard({ el: holder(area), area });
    }
  }
  addEventListener("click", (e) => {
    // A pin's card, opened while not annotating: a click away closes it.
    if (!on && picked && !ours(e)) { closeCard(); return; }
    if (!on || ours(e)) return;
    swallow(e);
    // The end of a drag: its area's card is open already.
    if (dragged) { dragged = false; return; }
    // A click away from the open card only closes it.
    if (picked) closeCard();
    else if (e.target instanceof Element) {
      // ⌥-click: the element around it.
      const el = e.altKey && e.target.parentElement && e.target.parentElement !== document.documentElement ? e.target.parentElement : e.target;
      openCard({ el: hovered && climbed.length ? hovered : el });
    }
  }, true);
  addEventListener("pointermove", (e) => {
    if (!on || picked || ours(e)) return;
    if (drag) {
      if (!dragged && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) dragged = true;
      if (dragged) { place(null, areaOf(drag, { x: e.clientX, y: e.clientY })); return; }
    }
    const el = e.target instanceof Element ? e.target : null;
    // Still over what ↑ went up from: keep the wider pick.
    if (climbed.length && el === climbed[0]) return;
    climbed = [];
    hovered = el;
    place(hovered);
  }, true);
  addEventListener("keydown", (e) => {
    if (!on || ours(e)) return;
    if (e.key === "Escape") {
      e.preventDefault();
      if (picked) closeCard(); else { annotate(false); post({ kind: "annotate_off" }); }
    } else if (!picked && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      if (e.key === "ArrowUp") widen(); else narrow();
    }
  }, true);

  const annotate = (enable) => {
    // A canvas annotates inside its screens, drawn by the board itself.
    if (window.__canvas) return window.__canvas.annotate(!!enable);
    if (enable) mount();
    on = !!enable;
    if (!ui) return;
    ui.banner.style.display = on && !picked ? "block" : "none";
    if (!on) { picked = null; hovered = null; climbed = []; drag = null; ui.card.style.display = "none"; place(null); }
    document.documentElement.style.cursor = on ? "crosshair" : "";
  };

  window.__chat = {
    post,
    annotate,
    // What the canvas viewer shares: what's said about an element, and what it's called.
    details,
    name: nameOf,
    pinned: (id, n) => {
      if (window.__canvas) return window.__canvas.pinned(id, n);
      const pin = pins.find((p) => p.id === id);
      if (pin) pin.n = n;
      if (on && ui) ui.banner.style.display = "block";
      drawPins();
    },
    // The app couldn't take it: forget its pin.
    dropped: (id) => {
      if (window.__canvas) return window.__canvas.dropped(id);
      const at = pins.findIndex((p) => p.id === id);
      if (at >= 0) pins.splice(at, 1);
      if (on && ui) ui.banner.style.display = "block";
      drawPins();
    },
    clearPins: () => {
      if (window.__canvas) return window.__canvas.clearPins();
      pins.length = 0;
      drawPins();
    },
    // An agent's script: what it returns, or what it throws, as JSON.
    // A script that doesn't parse would never answer: say so instead. Silent
    // where the page's security policy forbids compiling text; the run's own
    // timeout covers that.
    check: (id, source) => {
      try {
        new (Object.getPrototypeOf(async function () {}).constructor)(source);
      } catch (e) {
        if (e instanceof SyntaxError) post({ kind: "result", id, ok: false, value: `SyntaxError: ${e.message}` });
      }
    },
    run: async (id, fn) => {
      let ok = true, value;
      try {
        value = await fn();
      } catch (e) {
        ok = false;
        // WebKit's stack leaves out the message: both, then.
        value = e instanceof Error ? `${e.name}: ${e.message}${e.stack ? "\n" + e.stack : ""}` : e;
      }
      let text;
      try {
        text = value === undefined ? "undefined" : typeof value === "string" ? value : JSON.stringify(value, null, 2);
      } catch (_) {
        text = String(value);
      }
      post({ kind: "result", id, ok, value: String(text).slice(0, 20000) });
    },
  };
})();
