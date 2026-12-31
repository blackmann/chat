// The canvas viewer: a board of artboards to pan and zoom around, each a
// screen in an iframe at its frame's size, with arrows for the flows the
// screens link. The app serves the board's layout at `?board` and tells the
// page what changed through window.__canvas.changed().
(() => {
  const $ = (id) => document.getElementById(id);
  const stage = $("stage"), world = $("world"), flows = $("flows");
  const boardUrl = location.href.split(/[?#]/)[0] + "?board";
  const saved = "canvas-view:" + location.pathname;
  const MIN_ZOOM = 0.05, MAX_ZOOM = 4, PAD = 64, LABEL = 28;
  const SVG = "http://www.w3.org/2000/svg";

  let view = null;            // { x, y, z }: the board's offset and scale
  let board = null;           // what the app last served
  const boards = new Map();   // id → { el, iframe, data, links }
  let selected = null, live = null;

  // ── Where the board is ───────────────────────────────────────────────────
  const apply = () => {
    world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.z})`;
    const dot = 24 * Math.max(view.z, 0.25);
    stage.style.backgroundSize = `${dot}px ${dot}px`;
    stage.style.backgroundPosition = `${view.x}px ${view.y}px`;
    $("zoom").textContent = Math.round(view.z * 100) + "%";
    // Labels stay readable at any zoom, as wide as their screen looks.
    for (const { el, data } of boards.values()) {
      const label = el.querySelector(".label");
      label.style.transform = `scale(${1 / view.z})`;
      label.style.width = data.frame.width * view.z + "px";
    }
    sessionStorage.setItem(saved, JSON.stringify(view));
    // Rings and arrowheads keep their size on screen at any zoom.
    if (board) redraw();
    // So do pins, and the highlight and card stay on their element.
    if (board) { drawPins(); highlight(); placeCard(); }
  };
  const bounds = () => {
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const { data } of boards.values()) {
      left = Math.min(left, data.x);
      top = Math.min(top, data.y - LABEL);
      right = Math.max(right, data.x + data.frame.width);
      bottom = Math.max(bottom, data.y + data.frame.height);
    }
    return left === Infinity ? null : { left, top, width: right - left, height: bottom - top };
  };
  const fit = () => {
    const b = bounds(), area = stage.getBoundingClientRect();
    if (!b) { view = { x: area.width / 2, y: area.height / 2, z: 1 }; return apply(); }
    const z = Math.min((area.width - PAD * 2) / b.width, (area.height - PAD * 2) / b.height, 1);
    view = { z: Math.max(z, MIN_ZOOM), x: 0, y: 0 };
    view.x = (area.width - b.width * view.z) / 2 - b.left * view.z;
    view.y = (area.height - b.height * view.z) / 2 - b.top * view.z;
    apply();
  };
  const zoomAt = (factor, cx, cy) => {
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.z * factor));
    view.x = cx - (cx - view.x) * (z / view.z);
    view.y = cy - (cy - view.y) * (z / view.z);
    view.z = z;
    apply();
  };
  const zoomCentre = (factor) => {
    const area = stage.getBoundingClientRect();
    zoomAt(factor, area.width / 2, area.height / 2);
  };

  // Trackpad: two fingers pan, a pinch (or ⌘ and the wheel) zooms at the pointer.
  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    const area = stage.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) {
      zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - area.left, e.clientY - area.top);
    } else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
      apply();
    }
  }, { passive: false });

  // Dragging the empty board moves it.
  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    const onBoard = e.target.closest(".artboard");
    if (onBoard && e.button === 0) return;
    if (!onBoard) { select(null); leave(); }
    drag = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    stage.setPointerCapture(e.pointerId);
    stage.classList.add("panning");
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    view.x = drag.vx + e.clientX - drag.x;
    view.y = drag.vy + e.clientY - drag.y;
    apply();
  });
  const endDrag = () => { drag = null; stage.classList.remove("panning"); };
  stage.addEventListener("pointerup", endDrag);
  stage.addEventListener("pointercancel", endDrag);

  $("zoom-in").onclick = () => zoomCentre(1.25);
  $("zoom-out").onclick = () => zoomCentre(0.8);
  $("zoom").onclick = () => zoomCentre(1 / view.z);
  $("fit").onclick = fit;
  // Every screen's arrows, or (the default, remembered) only the selected
  // screen's, in and out: all of them get busy on a big board.
  let allFlows = false;
  const showFlows = (on) => {
    allFlows = on;
    $("flows-toggle").classList.toggle("on", on);
    try { localStorage.setItem("canvas-flows", on ? "on" : "off"); } catch (_) {}
    if (board) redraw();
  };
  try { if (localStorage.getItem("canvas-flows") === "on") showFlows(true); } catch (_) {}
  $("flows-toggle").onclick = () => showFlows(!allFlows);
  $("problems").onclick = () => {
    const list = $("problem-list");
    list.style.display = list.style.display === "block" ? "none" : "block";
  };

  // ── Picking and using artboards ──────────────────────────────────────────
  const select = (id) => {
    selected = id;
    for (const [key, { el }] of boards) el.classList.toggle("selected", key === id);
    showFrame();
    redraw();
  };

  // ── Platform and frames: changes go to the app, which saves canvas.json ──
  const send = (change) => {
    try { window.ipc.postMessage(JSON.stringify({ kind: "canvas_edit", change })); } catch (_) {}
  };
  const frameName = (id) => board?.frames?.find((f) => f.id === id)?.name || id;
  // The picker speaks for the selected screen if there is one, else for all.
  const showFrame = () => {
    if (!board) return;
    const one = selected && boards.get(selected)?.data;
    $("frame-label").innerHTML = "";
    const scope = document.createElement("span");
    scope.className = "scope";
    scope.textContent = one ? `${one.name} · ` : "";
    $("frame-label").append(scope, one ? one.frame.name : frameName(board.frame));
    for (const b of $("platform").querySelectorAll("button")) b.classList.toggle("on", b.dataset.platform === board.platform);
  };
  const closeMenu = () => { $("frame-menu").style.display = "none"; };
  const openMenu = () => {
    const menu = $("frame-menu"), one = selected && boards.get(selected)?.data;
    const current = one ? one.frame.id : board.frame;
    menu.replaceChildren();
    const heading = document.createElement("div");
    heading.className = "heading";
    heading.textContent = one ? `Frame for ${one.name}` : "Frame for all screens";
    menu.append(heading);
    const item = (label, size, on, pick) => {
      const button = document.createElement("button");
      button.innerHTML = `<span class="check">${on ? "✓" : ""}</span><span class="label"></span><span class="size"></span>`;
      button.querySelector(".label").textContent = label;
      button.querySelector(".size").textContent = size;
      button.onclick = () => { closeMenu(); pick(); };
      menu.append(button);
    };
    for (const f of board.frames) {
      item(f.name, `${f.width}×${f.height}`, f.id === current, () => send({ edit: "frame", frame: f.id, artboard: one ? one.id : null }));
    }
    if (one?.own_frame) {
      menu.append(Object.assign(document.createElement("div"), { className: "rule" }));
      item("Same as other screens", frameName(board.frame), false, () => send({ edit: "frame", frame: null, artboard: one.id }));
    }
    const at = $("frame-button").getBoundingClientRect();
    menu.style.left = at.left + "px";
    menu.style.display = "block";
  };
  $("frame-button").onclick = (e) => {
    e.stopPropagation();
    if ($("frame-menu").style.display === "block") closeMenu(); else openMenu();
  };
  for (const b of $("platform").querySelectorAll("button")) {
    b.onclick = () => { if (board && b.dataset.platform !== board.platform) send({ edit: "platform", platform: b.dataset.platform }); };
  }
  addEventListener("pointerdown", (e) => { if (!e.target.closest("#frame-menu, #frame-button")) closeMenu(); }, true);
  // Using a screen: its own clicks and scrolling, until Done or Escape.
  const enter = (id) => {
    leave();
    const entry = boards.get(id);
    if (!entry) return;
    live = id;
    entry.el.classList.add("live");
    $("hint-text").textContent = `Using ${entry.data.name}`;
    $("hint").style.display = "flex";
  };
  const leave = () => {
    if (!live) return;
    boards.get(live)?.el.classList.remove("live");
    live = null;
    $("hint").style.display = "none";
  };
  $("done").onclick = leave;
  addEventListener("keydown", (e) => {
    if (annotating && arrows(e)) return;
    if (e.key === "Escape") {
      if (picked) { closeCard(); return; }
      if (annotating) { stopAnnotating(); return; }
      if (playing()) stop();
      leave();
      closeMenu();
      $("problem-list").style.display = "none";
    }
  });

  // ── Flows: arrows from the elements that link to where they go ──────────
  // Screens link as ordinary pages do: the artboard a URL is the page of.
  const bare = (url) => url.split(/[?#]/)[0];
  const boardAt = (url) => {
    const page = bare(url);
    for (const [id, { data }] of boards) if (data.exists && bare(data.url) === page) return id;
    return null;
  };
  const targetOf = (el, doc) => {
    try { return boardAt(new URL(el.getAttribute("href"), doc.baseURI).href); } catch (_) { return null; }
  };
  const readLinks = (id) => {
    const entry = boards.get(id);
    if (!entry) return;
    entry.links = [];
    let doc;
    try { doc = entry.iframe.contentDocument; } catch (_) { return; }
    if (!doc) return;
    const height = entry.data.frame.height, width = entry.data.frame.width;
    for (const el of doc.querySelectorAll("a[href], area[href]")) {
      const to = targetOf(el, doc);
      if (!to || to === id || !boards.has(to)) continue;
      const r = el.getBoundingClientRect();
      // Scrolled out of the screen: no arrow from it.
      if (r.bottom < 0 || r.top > height || r.right < 0 || r.left > width || (r.width === 0 && r.height === 0)) continue;
      entry.links.push({ to, rect: { x: r.left, y: r.top, width: r.width, height: r.height } });
    }
  };
  const svg = (tag, attrs) => {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  // Connections as a prototyping tool draws them: a ring on the element that
  // links, a smooth curve, and an open arrowhead at the middle of the target
  // screen's near edge — its left edge going forward, its right edge going back.
  const drawFlows = () => {
    // Where linking elements are right now: screens settle, scroll and change.
    for (const id of boards.keys()) readLinks(id);
    flows.replaceChildren();
    // One screen pixel, in board units: rings, heads and lines keep their size.
    const unit = 1 / Math.max(view.z, 0.05);
    for (const [id, { data, links }] of boards) {
      for (const link of links || []) {
        if (!allFlows && !(selected && (id === selected || link.to === selected))) continue;
        const target = boards.get(link.to)?.data;
        if (!target) continue;
        const r = link.rect;
        const head = 6 * unit, gap = 5 * unit;
        // Stacked more than side by side: out of the element's bottom or top,
        // into the middle of the target's top or bottom edge.
        const across = Math.max(target.x - (data.x + data.frame.width), data.x - (target.x + target.frame.width));
        const down = Math.max(target.y - (data.y + data.frame.height), data.y - (target.y + target.frame.height));
        let sx, sy, d, chevron;
        if (down > across) {
          const dir = target.y > data.y ? 1 : -1;
          sx = data.x + r.x + r.width / 2;
          sy = data.y + r.y + (dir > 0 ? r.height : 0);
          // Down a little right of the middle, up a little left: a pair that links
          // both ways reads as two lines.
          const ex = target.x + target.frame.width / 2 + dir * 24;
          const ey = (dir > 0 ? target.y : target.y + target.frame.height) - dir * gap;
          const bend = Math.max(80, Math.abs(ey - sy) * 0.45);
          d = `M ${sx} ${sy} C ${sx} ${sy + dir * bend}, ${ex} ${ey - dir * bend}, ${ex} ${ey}`;
          chevron = `M ${ex - head * 0.75} ${ey - dir * head} L ${ex} ${ey} L ${ex + head * 0.75} ${ey - dir * head}`;
        } else {
          // Side by side: into the middle of its left edge going forward, its right edge going back.
          const dir = target.x >= data.x + data.frame.width / 2 ? 1 : -1;
          sx = data.x + r.x + (dir > 0 ? r.width : 0);
          sy = data.y + r.y + r.height / 2;
          const ex = (dir > 0 ? target.x : target.x + target.frame.width) - dir * gap;
          const ey = target.y + target.frame.height / 2;
          const bend = Math.max(80, Math.abs(ex - sx) * 0.45);
          d = `M ${sx} ${sy} C ${sx + dir * bend} ${sy}, ${ex - dir * bend} ${ey}, ${ex} ${ey}`;
          chevron = `M ${ex - dir * head} ${ey - head * 0.75} L ${ex} ${ey} L ${ex - dir * head} ${ey + head * 0.75}`;
        }
        flows.append(
          svg("rect", { class: "source", x: data.x + r.x - 2 * unit, y: data.y + r.y - 2 * unit, "stroke-width": 1.5 * unit,
            width: r.width + 4 * unit, height: r.height + 4 * unit, rx: Math.min(r.height / 2, 10) + 2 * unit }),
          svg("path", { d, "stroke-width": 2 * unit }),
          svg("path", { d: chevron, "stroke-width": 2 * unit }),
          svg("circle", { class: "ring", cx: sx, cy: sy, r: 5 * unit, "stroke-width": 2 * unit }),
        );
      }
    }
  };
  // At most once a frame, however many things ask.
  let drawing = false;
  const redraw = () => {
    if (drawing) return;
    drawing = true;
    requestAnimationFrame(() => { drawing = false; drawFlows(); });
  };

  // ── Artboards from the board the app serves ─────────────────────────────
  const make = (data) => {
    const el = document.createElement("div");
    el.className = "artboard";
    el.innerHTML = `<div class="label"><span class="name"></span><span class="start"></span>
      <button class="use" title="Click and scroll through this screen (or double-click it)">Interact</button>
      <button class="whole" title="Comment on this screen as a whole">Comment on screen</button></div><div class="screen"></div>`;
    el.querySelector(".use").addEventListener("click", (e) => { e.stopPropagation(); enter(el.dataset.id); });
    el.querySelector(".whole").addEventListener("click", (e) => { e.stopPropagation(); commentOnScreen(el.dataset.id); });
    const iframe = document.createElement("iframe");
    iframe.addEventListener("load", () => {
      redraw();
      probe(() => el.dataset.id, iframe);
      // Arrows follow the screen as it settles and changes: styles and fonts
      // arriving, content changing size or rewritten by its own scripts,
      // scrolling. Styles the app serves can land after `load`, so look again
      // a few times too.
      try {
        const win = iframe.contentWindow, doc = iframe.contentDocument;
        win.addEventListener("scroll", redraw, { passive: true });
        win.addEventListener("resize", redraw);
        doc.fonts?.ready.then(redraw);
        for (const sheet of doc.querySelectorAll("link[rel=stylesheet]")) sheet.addEventListener("load", redraw);
        new win.ResizeObserver(redraw).observe(doc.body || doc.documentElement);
        new win.MutationObserver(redraw).observe(doc.documentElement, { subtree: true, childList: true, attributes: true });
        for (const wait of [100, 300, 800, 2000]) setTimeout(redraw, wait);
      } catch (_) {}
    });
    el.querySelector(".screen").append(iframe);
    el.addEventListener("pointerdown", (e) => { if (live !== el.dataset.id) select(el.dataset.id); e.stopPropagation(); });
    el.addEventListener("dblclick", () => enter(el.dataset.id));
    world.append(el);
    return { el, iframe, data, links: [] };
  };
  const place = (entry, data) => {
    const { el, iframe } = entry;
    el.dataset.id = data.id;
    Object.assign(el.style, { left: data.x + "px", top: data.y + "px", width: data.frame.width + "px", height: data.frame.height + "px" });
    el.querySelector(".name").textContent = data.name;
    el.querySelector(".start").textContent = board.start === data.id ? "Start" : "";
    const screen = el.querySelector(".screen");
    screen.querySelector(".missing")?.remove();
    if (!data.exists) {
      const missing = document.createElement("div");
      missing.className = "missing";
      missing.textContent = `${data.file} doesn't exist yet.`;
      screen.append(missing);
    }
    // Again once its file appears, not only when it moves.
    const src = data.exists ? data.url : "about:blank";
    if (iframe.dataset.src !== src) {
      iframe.dataset.src = src;
      iframe.src = src;
    }
    entry.data = data;
  };
  const render = () => {
    document.title = board.name;
    $("title").textContent = board.name;
    const seen = new Set();
    for (const data of board.artboards) {
      seen.add(data.id);
      place(boards.get(data.id) || (boards.set(data.id, make(data)), boards.get(data.id)), data);
    }
    for (const [id, { el }] of boards) {
      if (!seen.has(id)) { el.remove(); boards.delete(id); }
    }
    if (live && !boards.has(live)) leave();
    if (selected && !boards.has(selected)) select(null);
    showFrame();
    $("empty").style.display = boards.size ? "none" : "flex";
    const problems = board.problems || [];
    $("problems").style.display = problems.length ? "inline-flex" : "none";
    $("problems").textContent = problems.length === 1 ? "1 problem" : `${problems.length} problems`;
    $("problem-list").replaceChildren(...problems.map((p) => Object.assign(document.createElement("div"), { textContent: p })));
    if (!problems.length) $("problem-list").style.display = "none";
    redraw();
  };
  const load = async () => {
    const before = board?.platform;
    const wasEmpty = !board?.artboards?.length;
    try {
      board = await (await fetch(boardUrl, { cache: "no-store" })).json();
    } catch (e) {
      board = { name: "Canvas", platform: "mobile", frames: [], artboards: [], problems: [`Couldn't read the canvas: ${e}`] };
    }
    render();
    // Another platform resizes every screen: show them all again. So do the
    // first screens on a board that had none (a new canvas, as the agent
    // fills it), rather than keeping the empty board's view of nothing.
    const firstScreens = wasEmpty && board.artboards?.length;
    if (!view || firstScreens || (before && before !== board.platform)) fit(); else apply();
  };

  // ── Annotating inside screens ───────────────────────────────────────────
  // Screens report what's under the pointer; the board draws the highlight,
  // the comment card and the pins at its own size, whatever the zoom. A pick
  // is { id, el } and maybe `area` (dragged out, relative to `el`), `whole`
  // (the screen itself) or `pin` (one already in the message, to change).
  let annotating = false, hover = null, picked = null, nextNote = 1;
  let climbed = [], marking = null, marked = false;
  const notes = [];               // { id, artboard, el, n, comment, area, whole }
  const probed = new WeakSet();   // documents listened to
  const annCard = $("ann-card"), annText = annCard.querySelector("textarea");
  const button = (name) => $("ann-" + name);
  // Where a screen's document is drawn and at what scale: playing, or on the board.
  let playScale = 1;
  const frameOf = (id, doc) => {
    if (playing() && doc && doc === player.contentDocument) return { box: $("play-frame").getBoundingClientRect(), z: playScale };
    const entry = boards.get(id);
    return entry && { box: entry.el.querySelector(".screen").getBoundingClientRect(), z: view.z };
  };
  // A pick's rect in its screen's own pixels.
  const rectIn = (p) => {
    const win = p.el.ownerDocument.defaultView;
    if (p.whole) return { left: 0, top: 0, width: win.innerWidth, height: win.innerHeight };
    const r = p.el.getBoundingClientRect();
    if (p.area) return { left: r.left + p.area.dx, top: r.top + p.area.dy, width: p.area.width, height: p.area.height };
    return r;
  };
  // Where a pick is in the board's own viewport.
  const onBoard = (p) => {
    if (!p || !p.el.isConnected) return null;
    const f = frameOf(p.id, p.el.ownerDocument);
    if (!f) return null;
    const r = rectIn(p);
    return { x: f.box.left + r.left * f.z, y: f.box.top + r.top * f.z, width: r.width * f.z, height: r.height * f.z, r, z: f.z };
  };
  const tagOf = (el) => {
    let s = el.localName;
    if (el.id) s += "#" + el.id;
    const cls = [...el.classList].slice(0, 2);
    if (cls.length) s += "." + cls.join(".");
    return s;
  };
  // What a person would call it, as its chip will.
  const nameOf = (p) => {
    if (p.whole) return `${boards.get(p.id)?.data.name || "This"} screen`;
    if (p.area) return "Area";
    return window.__chat?.name ? window.__chat.name(p.el) : tagOf(p.el);
  };
  const highlight = () => {
    const target = picked || hover;
    const at = target && onBoard(target);
    if (!annotating && !picked || !at) { $("ann-box").style.display = $("ann-tag").style.display = "none"; return; }
    Object.assign($("ann-box").style, { display: "block", left: at.x + "px", top: at.y + "px", width: at.width + "px", height: at.height + "px" });
    const tag = $("ann-tag");
    tag.textContent = nameOf(target);
    tag.append(Object.assign(document.createElement("span"), { className: "dim", textContent: `${Math.round(at.r.width)}×${Math.round(at.r.height)}` }));
    Object.assign(tag.style, { display: "block", left: Math.max(0, at.x) + "px", top: (at.y > 64 ? at.y - 22 : at.y + at.height + 4) + "px" });
  };
  const placeCard = () => {
    const at = picked && onBoard(picked);
    if (!at) return;
    // Below it, else above, else beside it (a whole screen), else over its foot.
    const H = annCard.offsetHeight || 180, W = 300, gap = 8;
    let left = Math.min(Math.max(8, at.x), innerWidth - W - 8), top;
    if (at.y + at.height + gap + H < innerHeight) top = at.y + at.height + gap;
    else if (at.y - gap - H >= 44) top = at.y - gap - H;
    else {
      top = Math.min(Math.max(44, at.y), innerHeight - H - 8);
      if (at.x + at.width + gap + W < innerWidth) left = at.x + at.width + gap;
      else if (at.x - gap - W > 0) left = at.x - gap - W;
      else top = innerHeight - H - 8;
    }
    Object.assign(annCard.style, { left: left + "px", top: top + "px" });
  };
  // The card's heading and buttons: a new comment's, or a pin's.
  const showCard = () => {
    const p = picked, parent = p.el.parentElement;
    $("ann-what").textContent = nameOf(p);
    button("up").style.display = p.pin || p.area || p.whole || !parent || parent === p.el.ownerDocument.documentElement ? "none" : "";
    for (const b of ["add", "send"]) button(b).style.display = p.pin ? "none" : "";
    for (const b of ["save", "remove"]) button(b).style.display = p.pin ? "" : "none";
    highlight();
    placeCard();
    annCard.style.display = "block";
    $("ann-banner").style.display = "none";
  };
  const openCard = (p) => {
    picked = p;
    hover = null;
    showCard();
    annText.value = p.pin ? p.pin.comment : "";
    annText.focus();
  };
  const closeCard = () => {
    picked = null;
    // Escape again then means the next thing, not the hidden box.
    annText.blur();
    annCard.style.display = "none";
    if (annotating) $("ann-banner").style.display = "block";
    highlight();
  };
  // ↑: the element around the one picked or pointed at; ↓ goes back.
  const widen = () => {
    const p = picked || hover;
    if (!p || p.pin || p.area || p.whole) return;
    const parent = p.el.parentElement;
    if (!parent || parent === p.el.ownerDocument.documentElement) return;
    climbed.push(p.el);
    p.el = parent;
    if (picked) showCard(); else highlight();
  };
  const narrow = () => {
    const p = picked || hover;
    if (!p || !climbed.length || p.pin || p.area || p.whole) return;
    p.el = climbed.pop();
    if (picked) showCard(); else highlight();
  };
  $("ann-up").onclick = () => { widen(); annText.focus(); };
  const drawPins = () => {
    const layer = $("pins");
    layer.replaceChildren();
    for (const note of notes) {
      const data = boards.get(note.artboard)?.data;
      if (!note.n || !data || !note.el.isConnected) continue;
      const r = rectIn(note);
      const pin = Object.assign(document.createElement("div"), { className: "pin", textContent: note.n, title: note.comment });
      Object.assign(pin.style, { left: data.x + r.left + "px", top: data.y + r.top + "px", transform: `scale(${1 / view.z})` });
      // Clicked: what was said, to change or take out.
      pin.addEventListener("pointerdown", (e) => e.stopPropagation());
      pin.addEventListener("click", (e) => {
        e.stopPropagation();
        openCard({ id: note.artboard, el: note.el, area: note.area, whole: note.whole, pin: note });
      });
      layer.append(pin);
    }
  };
  // `send`: the message goes as soon as the annotation is in it.
  const submitNote = (send = false) => {
    const comment = annText.value.trim();
    if (!picked || !comment) { annText.focus(); return; }
    // A pin's comment, changed.
    if (picked.pin) {
      picked.pin.comment = comment;
      try { window.ipc.postMessage(JSON.stringify({ kind: "annotation_edit", id: picked.pin.id, comment })); } catch (_) {}
      closeCard();
      drawPins();
      return;
    }
    const p = picked, data = boards.get(p.id)?.data, at = onBoard(p);
    if (!data || !at) { closeCard(); return; }
    const info = window.__chat?.details ? window.__chat.details(p.el) : {};
    // What to picture: around it, within what's showing.
    const area = (playing() ? $("play-stage") : stage).getBoundingClientRect(), pad = 12 * at.z;
    const left = Math.max(area.left, at.x - pad), top = Math.max(area.top, at.y - pad);
    const right = Math.min(area.right, at.x + at.width + pad), bottom = Math.min(area.bottom, at.y + at.height + pad);
    const crop = right - left > 2 && bottom - top > 2
      ? { x: left, y: top, width: right - left, height: bottom - top }
      : { x: area.left, y: area.top, width: area.width, height: area.height };
    const note = { id: nextNote++, artboard: p.id, el: p.el, area: p.area, whole: p.whole, comment };
    notes.push(note);
    picked = null;
    climbed = [];
    // Out of the way before the app takes its picture, arrows and pins too,
    // until the app says it has it (or it's clearly not coming).
    annCard.style.display = "none";
    $("ann-box").style.display = $("ann-tag").style.display = "none";
    document.body.classList.add("capturing");
    setTimeout(() => document.body.classList.remove("capturing"), 4000);
    const r = at.r;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try {
        window.ipc.postMessage(JSON.stringify({
          kind: "annotation", id: note.id, comment, send, ...info, scope: p.whole ? "screen" : p.area ? "area" : null,
          rect: { x: r.left, y: r.top, width: r.width, height: r.height },
          viewport: { width: data.frame.width, height: data.frame.height },
          url: bare(data.url), title: data.name, crop, zoom: at.z,
          screen: { canvas: board.name, artboard: p.id, name: data.name, file: data.file },
        }));
      } catch (_) {}
      if (annotating) $("ann-banner").style.display = "block";
    }));
  };
  const removeNote = () => {
    const note = picked?.pin;
    if (!note) return;
    notes.splice(notes.indexOf(note), 1);
    try { window.ipc.postMessage(JSON.stringify({ kind: "annotation_remove", id: note.id })); } catch (_) {}
    closeCard();
    drawPins();
  };
  button("add").onclick = () => submitNote(false);
  button("send").onclick = () => submitNote(true);
  button("save").onclick = () => submitNote(false);
  button("remove").onclick = removeNote;
  annText.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); submitNote(e.metaKey || e.ctrlKey); }
    if (e.key === "Escape") { e.preventDefault(); closeCard(); }
  });
  // A click on the board away from the open card only closes it.
  addEventListener("pointerdown", (e) => { if (picked && !e.target.closest("#ann-card, .pin")) closeCard(); }, true);
  // The bar's own button; the app is told, so it can pick it up again after a reload.
  const toggleAnnotating = () => {
    const on = !annotating;
    annotate(on);
    try { window.ipc.postMessage(JSON.stringify({ kind: on ? "annotate_on" : "annotate_off" })); } catch (_) {}
  };
  $("annotate-button").onclick = toggleAnnotating;
  $("play-annotate").onclick = toggleAnnotating;
  const stopAnnotating = () => {
    annotate(false);
    try { window.ipc.postMessage(JSON.stringify({ kind: "annotate_off" })); } catch (_) {}
  };
  const arrows = (e) => {
    if (picked || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return false;
    e.preventDefault();
    if (e.key === "ArrowUp") widen(); else narrow();
    return true;
  };
  // Dragging over a screen marks an area: kept relative to the smallest
  // element holding it, so it moves as that does.
  const areaPick = (id, doc, a, b) => {
    const left = Math.min(a.x, b.x), top = Math.min(a.y, b.y), width = Math.abs(a.x - b.x), height = Math.abs(a.y - b.y);
    let el = doc.elementFromPoint(left + width / 2, top + height / 2) || doc.body;
    for (; el && el !== doc.body; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.left <= left && r.top <= top && r.right >= left + width && r.bottom >= top + height) break;
    }
    el = el || doc.body;
    const r = el.getBoundingClientRect();
    return { id, el, area: { dx: left - r.left, dy: top - r.top, width, height } };
  };
  // A screen's document, listened to while annotating: its own clicks stop
  // here. `idOf` says which screen it is when asked (the played one changes).
  const probe = (idOf, iframe) => {
    let doc, win;
    try { doc = iframe.contentDocument; win = iframe.contentWindow; } catch (_) { return; }
    if (!doc || probed.has(doc)) return;
    probed.add(doc);
    doc.documentElement.style.cursor = annotating ? "crosshair" : "";
    const track = (e) => {
      if (e.type === "pointerdown") {
        if (picked || e.button !== 0) return;
        marking = { doc, x: e.clientX, y: e.clientY };
        marked = false;
      } else if (marking && marking.doc === doc) {
        const end = { x: e.clientX, y: e.clientY }, start = marking;
        marking = null;
        if (marked) openCard(areaPick(idOf(), doc, start, end));
      }
    };
    const swallow = (e) => {
      if (!annotating) return;
      // Pointer events: with their default prevented, no mouse ones follow.
      if (e.type === "pointerdown" || e.type === "pointerup") track(e);
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "dblclick", "contextmenu", "submit"]) {
      doc.addEventListener(type, swallow, true);
    }
    doc.addEventListener("click", (e) => {
      if (!annotating) return;
      swallow(e);
      if (marked) { marked = false; return; }
      if (picked) return closeCard();
      if (!(e.target instanceof win.Element)) return;
      // Pointing at what ↑ widened to: that. ⌥-click: the element around it.
      if (hover && climbed.length) return openCard(hover);
      const parent = e.target.parentElement;
      openCard({ id: idOf(), el: e.altKey && parent && parent !== doc.documentElement ? parent : e.target });
    }, true);
    doc.addEventListener("pointermove", (e) => {
      if (!annotating || picked) return;
      if (marking && marking.doc === doc) {
        if (!marked && Math.hypot(e.clientX - marking.x, e.clientY - marking.y) > 6) marked = true;
        if (marked) { hover = areaPick(idOf(), doc, marking, { x: e.clientX, y: e.clientY }); highlight(); return; }
      }
      const el = e.target instanceof win.Element ? e.target : null;
      // Still over what ↑ went up from: keep the wider pick.
      if (climbed.length && el === climbed[0]) return;
      climbed = [];
      hover = el ? { id: idOf(), el } : null;
      highlight();
    }, true);
    doc.addEventListener("mouseout", (e) => {
      if (annotating && !picked && !e.relatedTarget && !marking) { hover = null; climbed = []; highlight(); }
    }, true);
    doc.addEventListener("keydown", (e) => {
      if (!annotating) return;
      if (arrows(e)) return;
      if (e.key !== "Escape") return;
      e.preventDefault();
      if (picked) closeCard(); else stopAnnotating();
    }, true);
    win.addEventListener("scroll", () => { highlight(); placeCard(); drawPins(); }, { passive: true, capture: true });
  };
  const annotate = (on) => {
    annotating = on;
    for (const b of [$("annotate-button"), $("play-annotate")]) b.classList.toggle("on", on);
    if (on) { leave(); closeMenu(); }
    stage.classList.toggle("annotating", on);
    const frames = [...boards].map(([id, { iframe }]) => [() => id, iframe]);
    frames.push([() => playedId(), player]);
    for (const [idOf, iframe] of frames) {
      probe(idOf, iframe);
      try { iframe.contentDocument.documentElement.style.cursor = on ? "crosshair" : ""; } catch (_) {}
    }
    $("ann-banner").style.display = on && !picked ? "block" : "none";
    if (!on) { hover = null; picked = null; climbed = []; marking = null; annCard.style.display = "none"; }
    highlight();
  };
  // A screen as a whole, from its name above it while annotating.
  const commentOnScreen = (id) => {
    const doc = boards.get(id)?.iframe.contentDocument;
    if (doc?.body) openCard({ id, el: doc.body, whole: true });
  };

  // ── Playing the prototype: one screen at a time, following its links ────
  const player = $("play-screen");
  let trail = [], stepping = false;
  const playing = () => $("play").style.display === "flex";
  // The frame at the screen's size, scaled down only to fit.
  const fitPlay = (frame) => {
    const area = $("play-stage").getBoundingClientRect();
    const scale = Math.min(1, (area.width - 48) / frame.width, (area.height - 48) / frame.height);
    playScale = scale;
    Object.assign($("play-box").style, { width: frame.width * scale + "px", height: frame.height * scale + "px" });
    Object.assign($("play-frame").style, { width: frame.width + "px", height: frame.height + "px", transform: `scale(${scale})` });
  };
  const show = (id) => {
    const data = boards.get(id)?.data;
    if (!data) return;
    $("play-title").textContent = data.name;
    $("play-back").disabled = trail.length < 2;
    fitPlay(data.frame);
  };
  const goTo = (id) => {
    const data = boards.get(id)?.data;
    if (!data) return;
    stepping = true;
    player.src = data.url;
    show(id);
  };
  const play = () => {
    if (!board || !boards.size) return;
    leave();
    closeMenu();
    const start = (selected && boards.has(selected) && selected) || (board.start && boards.has(board.start) && board.start) || boards.keys().next().value;
    trail = [start];
    $("play").style.display = "flex";
    goTo(start);
  };
  // The screen being played, by its address.
  const playedId = () => {
    try { return boardAt(player.contentWindow.location.href) || trail[trail.length - 1]; } catch (_) { return trail[trail.length - 1]; }
  };
  const stop = () => {
    if (picked && picked.el.ownerDocument === player.contentDocument) closeCard();
    hover = null;
    highlight();
    $("play").style.display = "none";
    player.src = "about:blank";
  };
  // Clicking what isn't a link shows where the links are.
  const hotspots = (doc) => {
    const links = [...doc.querySelectorAll("a[href], area[href]")].filter((el) => targetOf(el, doc));
    for (const el of links) {
      el.style.setProperty("outline", "2px solid rgb(37 99 235 / 0.55)", "important");
      el.style.setProperty("outline-offset", "2px", "important");
    }
    setTimeout(() => links.forEach((el) => { el.style.removeProperty("outline"); el.style.removeProperty("outline-offset"); }), 450);
  };
  player.addEventListener("load", () => {
    let url;
    try { url = player.contentWindow.location.href; } catch (_) { return; }
    if (url === "about:blank") return;
    const id = boardAt(url);
    // Followed a link, rather than Back or Restart: a step forward.
    if (id && !stepping && trail[trail.length - 1] !== id) trail.push(id);
    stepping = false;
    if (id) show(id);
    else $("play-title").textContent = player.contentDocument?.title || url;
    try {
      const doc = player.contentDocument;
      doc.addEventListener("click", (e) => { if (!e.target.closest("a[href], area[href], button, input, select, textarea, label")) hotspots(doc); });
    } catch (_) {}
    // Annotating carries on in the next screen.
    probe(playedId, player);
  });
  $("play-button").onclick = play;
  $("play-close").onclick = stop;
  $("play-restart").onclick = () => { trail = trail.slice(0, 1); goTo(trail[0]); };
  $("play-back").onclick = () => {
    if (trail.length < 2) return;
    trail.pop();
    goTo(trail[trail.length - 1]);
  };
  addEventListener("resize", () => { if (playing()) { show(trail[trail.length - 1]); highlight(); placeCard(); } });

  // ── What the app tells the page ──────────────────────────────────────────
  const reloadFrame = (entry) => {
    try { entry.iframe.contentWindow.location.reload(); } catch (_) { entry.iframe.src = entry.iframe.src; }
  };
  window.__canvas = {
    // Files the board is made of changed: the board, a screen, or something screens share.
    changed: (urls) => {
      const strip = (u) => u.split(/[?#]/)[0];
      let manifest = false, shared = false;
      const screens = new Set();
      for (const url of urls.map(strip)) {
        if (url.endsWith("/canvas.json")) { manifest = true; continue; }
        const hit = [...boards.values()].filter((b) => strip(b.data.url) === url);
        if (hit.length) hit.forEach((b) => screens.add(b)); else shared = true;
      }
      // A screen that didn't exist may now: read the board again.
      if (manifest || [...boards.values()].some((b) => !b.data.exists)) load();
      // Screens whose file has only just appeared load when the board is read
      // again: reloading their placeholder now would cancel that.
      for (const entry of shared ? boards.values() : screens) if (entry.data.exists) reloadFrame(entry);
      // The screen being played too, when it's what changed.
      if (playing()) {
        let here = "";
        try { here = strip(player.contentWindow.location.href); } catch (_) {}
        if (shared || urls.map(strip).includes(here)) {
          stepping = true;
          try { player.contentWindow.location.reload(); } catch (_) {}
        }
      }
    },
    theme: (css) => { $("theme").textContent = css; },
    annotate: (on) => annotate(on),
    // The app has the annotation: number its pin as the message does.
    pinned: (id, n) => {
      document.body.classList.remove("capturing");
      const note = notes.find((x) => x.id === id);
      if (note) note.n = n;
      drawPins();
    },
    dropped: (id) => {
      document.body.classList.remove("capturing");
      const at = notes.findIndex((x) => x.id === id);
      if (at >= 0) notes.splice(at, 1);
      drawPins();
    },
    clearPins: () => { notes.length = 0; drawPins(); },
  };

  try { view = JSON.parse(sessionStorage.getItem(saved) || "null"); } catch (_) {}
  load();
})();
