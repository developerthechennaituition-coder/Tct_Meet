// Shared class whiteboard – the board's data and how it travels between browsers (2026-12-12).
//
// Everything is in board units: a fixed 1600 × 900 (16:9) board, so every screen size shows the same drawing.
// Messages go over the LiveKit data channel (reliable, topic "tct-wb") as JSON:
//   b  begin a stroke   { id, p: page, k: kind, c: colour, w: width, ts, pts: [x,y,x,y…], x?: text }
//   m  more points      { id, pts, r?: 1 = replace all points (shapes while dragging) }
//   e  stroke finished  { id }
//   d  delete strokes   { ids }   (undo, clear page) – author or host only
//   s  board state      { open, page, pages, draw, ts }  – host only
//   q  "send me the board" (someone joined); the answer is the same b/m/e/d/s messages, marked y: 1
// The host's browser also saves the board on the server, for people who join late or refresh.

export const BOARD_W = 1600;
export const BOARD_H = 900;
export const KINDS = ["pen", "hl", "eraser", "line", "rect", "ellipse", "text"];
const CHUNK = 1500; // numbers per message (keeps each data packet well under the LiveKit limit)
const FLUSH_MS = 40;
const MAX_TEXT = 300;

export function newStrokeId() {
  return `${Math.random().toString(36).slice(2, 9)}${Date.now().toString(36).slice(-5)}`;
}

function cleanPts(pts) {
  if (!Array.isArray(pts)) return [];
  const out = [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = Math.round(Number(pts[i]));
    const y = Math.round(Number(pts[i + 1]));
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    out.push(Math.max(-50, Math.min(BOARD_W + 50, x)), Math.max(-50, Math.min(BOARD_H + 50, y)));
  }
  return out;
}

function cleanStroke(raw, author) {
  if (!raw || typeof raw.id !== "string" || !raw.id || raw.id.length > 40) return null;
  const k = KINDS.includes(raw.k) ? raw.k : "pen";
  return {
    id: raw.id,
    a: String(author || raw.a || ""),
    p: Math.max(0, Math.min(99, Math.floor(Number(raw.p) || 0))),
    k,
    c: /^#[0-9a-f]{6}$/i.test(String(raw.c || "")) ? raw.c : "#111827",
    w: Math.max(1, Math.min(60, Number(raw.w) || 4)),
    ts: Number(raw.ts) || Date.now(),
    x: k === "text" ? String(raw.x || "").slice(0, MAX_TEXT) : undefined,
    pts: cleanPts(raw.pts),
    done: false,
  };
}

/** Who answers a "q": the host; if the host is not here (or is the one asking), the first other person by identity. */
export function shouldAnswer(selfId, requesterId, hostId, presentIds) {
  if (!selfId || selfId === requesterId) return false;
  const present = new Set(presentIds);
  if (hostId && hostId !== requesterId && present.has(hostId)) return selfId === hostId;
  const candidates = [...present].filter((id) => id && id !== requesterId).sort();
  return candidates[0] === selfId;
}

export function orderStrokes(a, b) {
  return a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export class BoardStore {
  /**
   * @param {object} o
   * @param {() => string} o.selfId      this browser's LiveKit identity
   * @param {(msg: object, to?: string[]) => void} o.send   publish one message (to = only these identities)
   */
  constructor({ selfId, send }) {
    this.selfId = selfId;
    this.send = send;
    this.strokes = new Map();
    this.deleted = new Set();
    this.state = { open: false, page: 0, pages: 1, draw: true, ts: 0 };
    this.changes = 0; // counts saved-worthy changes (host saves when it moves)
    this.listeners = new Set();
    this.syncSkip = new Set();
    this.undoStack = [];
    this.redoStack = [];
    this.pending = new Map(); // id -> { pts: [], replace: bool }
    this.flushTimer = null;
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(kind) {
    if (kind !== "live") this.changes += 1;
    for (const fn of this.listeners) fn(kind);
  }

  pageStrokes(page, done) {
    const list = [];
    for (const s of this.strokes.values()) {
      if (s.p === page && s.done === done) list.push(s);
    }
    return list.sort(orderStrokes);
  }

  // ---------------- receiving ----------------

  /** Applies one message from another browser. sender = their identity; senderIsHost = they host this meeting. */
  receive(msg, sender, senderIsHost) {
    if (!msg || typeof msg !== "object") return;
    const sync = msg.y === 1;
    switch (msg.t) {
      case "b": {
        if (this.deleted.has(msg.id)) return;
        if (this.strokes.has(msg.id)) {
          if (sync) this.syncSkip.add(msg.id); // already have it: ignore the rest of this copy
          return;
        }
        const s = cleanStroke(msg, sync ? msg.a || sender : sender);
        if (!s) return;
        // Live: the drawer sends the rest. A copy from a sync answer: the rest still comes from the drawer (s.a).
        s.src = sync ? s.a : sender;
        this.strokes.set(s.id, s);
        this.emit("live");
        return;
      }
      case "m": {
        if (sync && this.syncSkip.has(msg.id)) return;
        const s = this.strokes.get(msg.id);
        if (!s || (!sync && s.src !== sender)) return;
        const pts = cleanPts(msg.pts);
        s.pts = msg.r ? pts : s.pts.concat(pts);
        this.emit(s.done ? "base" : "live");
        return;
      }
      case "e": {
        if (sync && this.syncSkip.has(msg.id)) {
          this.syncSkip.delete(msg.id);
          return;
        }
        const s = this.strokes.get(msg.id);
        if (!s || s.done || (!sync && s.src !== sender)) return;
        s.done = true;
        this.emit("base");
        return;
      }
      case "d": {
        const ids = Array.isArray(msg.ids) ? msg.ids.slice(0, 5000) : [];
        let changed = false;
        for (const id of ids) {
          if (typeof id !== "string") continue;
          const s = this.strokes.get(id);
          const allowed = senderIsHost || sync || (s && s.a === sender);
          if (!allowed) continue;
          if (s) this.strokes.delete(id);
          this.deleted.add(id);
          changed = true;
        }
        if (changed) this.emit("base");
        return;
      }
      case "s": {
        if (!senderIsHost && !sync) return;
        this.applyState(msg);
        return;
      }
      default:
    }
  }

  applyState(raw) {
    const ts = Number(raw?.ts) || 0;
    if (ts <= this.state.ts) return false;
    const pages = Math.max(1, Math.min(100, Math.floor(Number(raw.pages) || 1)));
    this.state = {
      open: Boolean(raw.open),
      pages,
      page: Math.max(0, Math.min(pages - 1, Math.floor(Number(raw.page) || 0))),
      draw: raw.draw !== false,
      ts,
    };
    this.emit("state");
    return true;
  }

  /** Someone left: their unfinished strokes are finished as they are. */
  participantLeft(identity) {
    let changed = false;
    for (const s of this.strokes.values()) {
      if (!s.done && s.src === identity) {
        s.done = true;
        changed = true;
      }
    }
    if (changed) this.emit("base");
  }

  // ---------------- saved copy (server) ----------------

  snapshot() {
    const strokes = [...this.strokes.values()].sort(orderStrokes).map((s) => ({
      id: s.id,
      a: s.a,
      p: s.p,
      k: s.k,
      c: s.c,
      w: s.w,
      ts: s.ts,
      ...(s.k === "text" ? { x: s.x } : {}),
      pts: s.pts,
    }));
    return { v: 1, state: this.state, strokes, deleted: [...this.deleted] };
  }

  /** Merges a saved board (never removes what is already here, except deleted strokes). */
  loadSnapshot(data) {
    if (!data || data.v !== 1) return;
    for (const id of Array.isArray(data.deleted) ? data.deleted : []) {
      if (typeof id !== "string") continue;
      this.deleted.add(id);
      this.strokes.delete(id);
    }
    for (const raw of Array.isArray(data.strokes) ? data.strokes : []) {
      if (!raw || this.deleted.has(raw.id) || this.strokes.has(raw.id)) continue;
      const s = cleanStroke(raw, raw.a);
      if (!s) continue;
      s.done = true;
      s.src = "";
      this.strokes.set(s.id, s);
    }
    if (data.state) this.applyState(data.state);
    this.emit("base");
  }

  /** The whole board as messages, to answer a "q" from someone who just joined. */
  syncMessages() {
    const out = [];
    if (this.state.ts) out.push({ t: "s", y: 1, ...this.state });
    for (const s of [...this.strokes.values()].sort(orderStrokes)) {
      out.push(...this.strokeMessages(s, true));
    }
    const ids = [...this.deleted];
    for (let i = 0; i < ids.length; i += 500) out.push({ t: "d", y: 1, ids: ids.slice(i, i + 500) });
    return out;
  }

  strokeMessages(s, sync) {
    const head = { t: "b", id: s.id, p: s.p, k: s.k, c: s.c, w: s.w, ts: s.ts, pts: s.pts.slice(0, CHUNK) };
    if (s.k === "text") head.x = s.x;
    if (sync) Object.assign(head, { y: 1, a: s.a });
    const out = [head];
    for (let i = CHUNK; i < s.pts.length; i += CHUNK) {
      out.push({ t: "m", id: s.id, pts: s.pts.slice(i, i + CHUNK), ...(sync ? { y: 1 } : {}) });
    }
    if (s.done || !sync) out.push({ t: "e", id: s.id, ...(sync ? { y: 1 } : {}) });
    return out;
  }

  // ---------------- drawing here ----------------

  /** Starts a stroke drawn in this browser. Returns its id. */
  begin({ k, c, w, pts, x }) {
    const s = cleanStroke({ id: newStrokeId(), p: this.state.page, k, c, w, ts: Date.now(), pts, x }, this.selfId());
    s.src = this.selfId();
    this.strokes.set(s.id, s);
    this.send({ t: "b", id: s.id, p: s.p, k: s.k, c: s.c, w: s.w, ts: s.ts, pts: s.pts, ...(s.k === "text" ? { x: s.x } : {}) });
    this.undoStack.push(s.id);
    this.redoStack = [];
    this.emit("live");
    return s.id;
  }

  addPoints(id, pts) {
    const s = this.strokes.get(id);
    if (!s || s.done) return;
    const clean = cleanPts(pts);
    s.pts = s.pts.concat(clean);
    const p = this.pending.get(id) || { pts: [], replace: false };
    p.pts = p.pts.concat(clean);
    this.pending.set(id, p);
    this.scheduleFlush();
    this.emit("live");
  }

  /** Shapes: the end point moves while dragging. */
  replacePoints(id, pts) {
    const s = this.strokes.get(id);
    if (!s || s.done) return;
    s.pts = cleanPts(pts);
    this.pending.set(id, { pts: s.pts, replace: true });
    this.scheduleFlush();
    this.emit("live");
  }

  end(id) {
    const s = this.strokes.get(id);
    if (!s || s.done) return;
    this.flush();
    s.done = true;
    this.send({ t: "e", id });
    this.emit("base");
  }

  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flush(), FLUSH_MS);
  }

  flush() {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    for (const [id, p] of this.pending) {
      if (p.replace) {
        this.send({ t: "m", id, pts: p.pts, r: 1 });
      } else {
        for (let i = 0; i < p.pts.length; i += CHUNK) this.send({ t: "m", id, pts: p.pts.slice(i, i + CHUNK) });
      }
    }
    this.pending.clear();
  }

  deleteIds(ids) {
    const mine = ids.filter((id) => this.strokes.has(id));
    if (!mine.length) return;
    for (const id of mine) {
      this.strokes.delete(id);
      this.deleted.add(id);
    }
    for (let i = 0; i < mine.length; i += 500) this.send({ t: "d", ids: mine.slice(i, i + 500) });
    this.emit("base");
  }

  canUndo() {
    return this.undoStack.some((id) => this.strokes.has(id));
  }

  undo() {
    while (this.undoStack.length) {
      const id = this.undoStack.pop();
      const s = this.strokes.get(id);
      if (!s) continue;
      this.redoStack.push({ ...s, pts: s.pts.slice() });
      this.deleteIds([id]);
      return;
    }
  }

  redo() {
    const copy = this.redoStack.pop();
    if (!copy) return;
    // A deleted id never comes back, so the redone stroke gets a new one.
    const s = { ...copy, id: newStrokeId(), ts: Date.now(), done: true, src: this.selfId(), a: this.selfId() };
    this.strokes.set(s.id, s);
    for (const m of this.strokeMessages(s, false)) this.send(m);
    this.undoStack.push(s.id);
    this.emit("base");
  }

  /** Host: removes every stroke on a page (everyone's). */
  clearPage(page) {
    this.deleteIds([...this.strokes.values()].filter((s) => s.p === page).map((s) => s.id));
  }

  /** Host: board state for everyone (open, page, number of pages, students may draw). */
  setState(partial) {
    const next = { ...this.state, ...partial, ts: Math.max(Date.now(), this.state.ts + 1) };
    if (this.applyState(next)) {
      const { open, page, pages, draw, ts } = this.state;
      this.send({ t: "s", open, page, pages, draw, ts });
    }
  }
}
