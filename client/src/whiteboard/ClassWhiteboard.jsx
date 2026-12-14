// Shared class whiteboard shown inside the meeting room (2026-12-12). Data and syncing: boardStore.js.
import React, { useEffect, useReducer, useRef, useState } from "react";
import { BOARD_H, BOARD_W } from "./boardStore";
import { downloadAllPdf, downloadPagePng, drawStroke } from "./draw";

const COLORS = ["#111827", "#dc2626", "#2563eb", "#16a34a", "#d97706", "#9333ea", "#ec4899", "#0891b2"];
const TOOLS = [
  { k: "pen", label: "Pen", icon: "✏️" },
  { k: "hl", label: "Highlighter", icon: "🖍️" },
  { k: "line", label: "Line", icon: "╱" },
  { k: "rect", label: "Box", icon: "▭" },
  { k: "ellipse", label: "Circle", icon: "◯" },
  { k: "text", label: "Text", icon: "T" },
  { k: "eraser", label: "Eraser", icon: "⌫" },
];
const SHAPES = new Set(["line", "rect", "ellipse"]);

export default function ClassWhiteboard({ store, isHost, canDraw, title, onClose, onHide }) {
  const wrapRef = useRef(null);
  const baseRef = useRef(null);
  const liveRef = useRef(null);
  const drawRef = useRef(null); // { id, kind, x, y }
  const dirty = useRef({ base: true, live: true });
  const frame = useRef(0);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [tool, setTool] = useState("pen");
  const [color, setColor] = useState(COLORS[0]);
  const [width, setWidth] = useState(4);
  const [busy, setBusy] = useState(false);

  const page = store.state.page;
  const pages = store.state.pages;

  function paint() {
    frame.current = 0;
    const { w, h, dpr } = sizeRef.current;
    if (!w || !h) return;
    const scale = (w / BOARD_W) * dpr;
    const p = store.state.page;
    if (dirty.current.base && baseRef.current) {
      const ctx = baseRef.current.getContext("2d");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, baseRef.current.width, baseRef.current.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      for (const s of store.pageStrokes(p, true)) drawStroke(ctx, s);
    }
    if ((dirty.current.base || dirty.current.live) && liveRef.current) {
      const ctx = liveRef.current.getContext("2d");
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, liveRef.current.width, liveRef.current.height);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      for (const s of store.pageStrokes(p, false)) drawStroke(ctx, s);
    }
    dirty.current = { base: false, live: false };
  }

  function schedule(kind) {
    if (kind === "live") dirty.current.live = true;
    else dirty.current.base = true;
    if (!frame.current) frame.current = requestAnimationFrame(paint);
  }

  useEffect(() => {
    const off = store.subscribe((kind) => {
      schedule(kind);
      if (kind !== "live") refresh();
    });
    return () => {
      off();
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  // Keep the 16:9 board as large as the space allows.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    const fit = () => {
      const rect = wrap.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      let w = rect.width;
      let h = (w * BOARD_H) / BOARD_W;
      if (h > rect.height) {
        h = rect.height;
        w = (h * BOARD_W) / BOARD_H;
      }
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      sizeRef.current = { w, h, dpr };
      for (const c of [baseRef.current, liveRef.current]) {
        if (!c) continue;
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
        c.width = Math.max(1, Math.round(w * dpr));
        c.height = Math.max(1, Math.round(h * dpr));
      }
      schedule("base");
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(wrap);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function boardPoint(event) {
    const rect = liveRef.current.getBoundingClientRect();
    return [((event.clientX - rect.left) / rect.width) * BOARD_W, ((event.clientY - rect.top) / rect.height) * BOARD_H];
  }

  function onDown(event) {
    if (!canDraw || event.button > 0) return;
    const [x, y] = boardPoint(event);
    if (tool === "text") {
      const text = window.prompt("Text to add to the whiteboard:");
      if (text && text.trim()) {
        const id = store.begin({ k: "text", c: color, w: width, pts: [x, y], x: text.trim() });
        store.end(id);
      }
      return;
    }
    liveRef.current.setPointerCapture?.(event.pointerId);
    const pts = SHAPES.has(tool) ? [x, y, x, y] : [x, y];
    const id = store.begin({ k: tool, c: color, w: width, pts });
    drawRef.current = { id, kind: tool, x, y, lx: x, ly: y };
  }

  function onMove(event) {
    const d = drawRef.current;
    if (!d) return;
    const [x, y] = boardPoint(event);
    if (SHAPES.has(d.kind)) {
      store.replacePoints(d.id, [d.x, d.y, x, y]);
      return;
    }
    if (Math.hypot(x - d.lx, y - d.ly) < 2) return;
    d.lx = x;
    d.ly = y;
    store.addPoints(d.id, [x, y]);
  }

  function onUp() {
    const d = drawRef.current;
    if (!d) return;
    drawRef.current = null;
    store.end(d.id);
  }

  function goPage(next) {
    if (!isHost) return;
    store.setState({ page: Math.max(0, Math.min(pages - 1, next)) });
  }

  function addPage() {
    if (!isHost || pages >= 100) return;
    store.setState({ pages: pages + 1, page: pages });
  }

  function clearPage() {
    if (!window.confirm(`Clear everything on page ${page + 1} for everyone?`)) return;
    store.clearPage(page);
  }

  async function savePdf() {
    setBusy(true);
    try {
      // let the button show "Saving…" before the work starts
      await new Promise((r) => setTimeout(r, 30));
      downloadAllPdf(store, title);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tct-board">
      <div className="tct-board-toolbar">
        {canDraw ? (
          <>
            <div className="tct-board-group">
              {TOOLS.map((t) => (
                <button
                  key={t.k}
                  type="button"
                  className={`tct-board-tool ${tool === t.k ? "active" : ""}`}
                  title={t.label}
                  aria-label={t.label}
                  aria-pressed={tool === t.k}
                  onClick={() => setTool(t.k)}
                >
                  {t.icon}
                </button>
              ))}
            </div>
            <div className="tct-board-group">
              {COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`tct-board-color ${color === c ? "active" : ""}`}
                  style={{ background: c }}
                  title="Colour"
                  aria-label={`Colour ${c}`}
                  onClick={() => {
                    setColor(c);
                    if (tool === "eraser") setTool("pen");
                  }}
                />
              ))}
            </div>
            <label className="tct-board-size" title="Size">
              Size
              <input type="range" min="1" max="16" value={width} onChange={(e) => setWidth(Number(e.target.value))} />
            </label>
            <div className="tct-board-group">
              <button type="button" className="tct-board-btn" onClick={() => store.undo()} disabled={!store.canUndo()} title="Undo my last stroke">
                ↶ Undo
              </button>
              <button type="button" className="tct-board-btn" onClick={() => store.redo()} disabled={!store.redoStack.length} title="Redo">
                ↷ Redo
              </button>
            </div>
          </>
        ) : (
          <span className="tct-board-viewonly">
            {store.state.draw ? "View only" : "View only – the tutor has turned off drawing for students"}
          </span>
        )}

        <div className="tct-board-spacer" />

        <div className="tct-board-group">
          {isHost && (
            <button type="button" className="tct-board-btn" onClick={() => goPage(page - 1)} disabled={page === 0} aria-label="Previous page">
              ‹
            </button>
          )}
          <span className="tct-board-page">
            Page {page + 1} of {pages}
          </span>
          {isHost && (
            <>
              <button type="button" className="tct-board-btn" onClick={() => goPage(page + 1)} disabled={page >= pages - 1} aria-label="Next page">
                ›
              </button>
              <button type="button" className="tct-board-btn" onClick={addPage} title="Add a new page">
                + Page
              </button>
            </>
          )}
        </div>

        {isHost && (
          <div className="tct-board-group">
            <label className="tct-board-check" title="Let students draw on the board">
              <input type="checkbox" checked={store.state.draw} onChange={(e) => store.setState({ draw: e.target.checked })} />
              Students can draw
            </label>
            <button type="button" className="tct-board-btn" onClick={clearPage} title="Clear this page for everyone">
              Clear page
            </button>
          </div>
        )}

        <div className="tct-board-group">
          <button type="button" className="tct-board-btn" onClick={() => downloadPagePng(store, page, title)} title="Download this page as a picture">
            ⬇ PNG
          </button>
          <button type="button" className="tct-board-btn" onClick={savePdf} disabled={busy} title="Download all pages as one PDF">
            {busy ? "Saving…" : "⬇ PDF"}
          </button>
          {isHost ? (
            <button type="button" className="tct-board-btn tct-board-close" onClick={onClose} title="Close the whiteboard for everyone">
              Close board
            </button>
          ) : (
            <button type="button" className="tct-board-btn" onClick={onHide} title="Hide the board on my screen">
              Hide
            </button>
          )}
        </div>
      </div>

      <div className="tct-board-area" ref={wrapRef}>
        <div className="tct-board-canvases">
          <canvas ref={baseRef} className="tct-board-canvas" />
          <canvas
            ref={liveRef}
            className="tct-board-canvas tct-board-live"
            style={{ cursor: canDraw ? (tool === "text" ? "text" : "crosshair") : "default" }}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
          />
        </div>
      </div>
    </div>
  );
}
