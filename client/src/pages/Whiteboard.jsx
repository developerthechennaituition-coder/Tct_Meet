
import React, { useEffect, useRef, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import "../styles.css";

const COLORS = ["#111827", "#dc2626", "#2563eb", "#16a34a", "#d97706", "#9333ea"];

export default function Whiteboard() {
  const { id } = useParams();
  const navigate = useNavigate();
  const canvasRef = useRef(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef(null);
  const historyRef = useRef([]);
  const redoRef = useRef([]);

  const [tool, setTool] = useState("pen");
  const [color, setColor] = useState("#111827");
  const [lineWidth, setLineWidth] = useState(4);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [redoVersion, setRedoVersion] = useState(0);

  useEffect(() => {
    const previousTitle = document.title;
    const existingIcon = document.querySelector('link[rel~="icon"]');
    const previousIconHref = existingIcon?.getAttribute("href");

    const icon = existingIcon || document.createElement("link");
    icon.rel = "icon";
    icon.type = "image/svg+xml";
    icon.href = "/whiteboard.svg";

    if (!existingIcon) document.head.appendChild(icon);
    document.title = "TCT Whiteboard";

    return () => {
      document.title = previousTitle;

      if (existingIcon) {
        if (previousIconHref !== null) {
          existingIcon.setAttribute("href", previousIconHref);
        } else {
          existingIcon.removeAttribute("href");
        }
      } else {
        icon.remove();
      }
    };
  }, []);

  function getCanvas() {
    return canvasRef.current;
  }

  function saveHistory() {
    const canvas = getCanvas();
    if (!canvas) return;

    historyRef.current.push(canvas.toDataURL("image/png"));
    if (historyRef.current.length > 50) historyRef.current.shift();

    redoRef.current = [];
    setHistoryVersion((v) => v + 1);
    setRedoVersion((v) => v + 1);
  }

  function restoreImage(data) {
    const canvas = getCanvas();
    if (!canvas) return;

    const image = new Image();
    image.onload = () => {
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      setHistoryVersion((v) => v + 1);
    };
    image.src = data;
  }

  useEffect(() => {
    const canvas = getCanvas();
    if (!canvas) return;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;

      const old = document.createElement("canvas");
      old.width = canvas.width;
      old.height = canvas.height;
      old.getContext("2d").drawImage(canvas, 0, 0);

      const ratio = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.floor(rect.width * ratio));
      canvas.height = Math.max(1, Math.floor(rect.height * ratio));

      const ctx = canvas.getContext("2d");
      ctx.scale(ratio, ratio);

      if (old.width && old.height) {
        ctx.drawImage(old, 0, 0, rect.width, rect.height);
      }
    };

    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);

  function pointFromEvent(event) {
    const rect = getCanvas().getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function startDrawing(event) {
    const canvas = getCanvas();
    if (!canvas) return;

    canvas.setPointerCapture?.(event.pointerId);
    drawingRef.current = true;
    lastPointRef.current = pointFromEvent(event);
    saveHistory();
  }

  function draw(event) {
    if (!drawingRef.current) return;

    const canvas = getCanvas();
    const ctx = canvas.getContext("2d");
    const point = pointFromEvent(event);
    const previous = lastPointRef.current;

    ctx.beginPath();
    ctx.moveTo(previous.x, previous.y);
    ctx.lineTo(point.x, point.y);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.lineWidth = tool === "eraser" ? lineWidth * 4 : lineWidth;
    ctx.strokeStyle = tool === "eraser" ? "#ffffff" : color;
    ctx.stroke();

    lastPointRef.current = point;
  }

  function stopDrawing() {
    drawingRef.current = false;
    lastPointRef.current = null;
  }

  function undo() {
    if (historyRef.current.length <= 1) {
      const canvas = getCanvas();
      canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
      historyRef.current = [];
      redoRef.current = [];
      setHistoryVersion((v) => v + 1);
      setRedoVersion((v) => v + 1);
      return;
    }

    const current = historyRef.current.pop();
    redoRef.current.push(current);
    setRedoVersion((v) => v + 1);
    restoreImage(historyRef.current[historyRef.current.length - 1]);
  }

  function redo() {
    const next = redoRef.current.pop();
    if (!next) return;

    historyRef.current.push(next);
    setRedoVersion((v) => v + 1);
    restoreImage(next);
  }

  function clearBoard() {
    if (!window.confirm("Clear the entire whiteboard?")) return;

    saveHistory();
    const canvas = getCanvas();
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    historyRef.current = [];
    redoRef.current = [];
    setHistoryVersion((v) => v + 1);
    setRedoVersion((v) => v + 1);
  }

  

function downloadBoard() {
  const canvas = getCanvas();
  if (!canvas) return;

  // Export at the same dimensions, with a white background.
  const exportCanvas = document.createElement("canvas");
  exportCanvas.width = canvas.width;
  exportCanvas.height = canvas.height;

  const ctx = exportCanvas.getContext("2d");
  if (!ctx) return;

  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

  // Copy the whiteboard drawing onto the white background.
  ctx.drawImage(canvas, 0, 0);

  // Filename date format: DDMMYY
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yy = String(now.getFullYear()).slice(-2);

  const filename = `TCT-Meet-Whiteboard-${dd}${mm}${yy}.png`;

  exportCanvas.toBlob((blob) => {
    if (!blob) {
      alert("Unable to export the whiteboard. Please try again.");
      return;
    }

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", background: "#f3f4f6", color: "#111827" }}>
      <header style={{ display: "flex", alignItems: "center", gap: 12, padding: "12px 16px", background: "#fff", borderBottom: "1px solid #e5e7eb", flexWrap: "wrap" }}>
        <button onClick={() => navigate(`/meet/${id}`)}>← Back to meeting</button>
        <strong style={{ fontSize: 18 }}>TCT Whiteboard</strong>
        <span style={{ color: "#6b7280", fontSize: 13 }}>Meeting: {id}</span>
        <div style={{ flex: 1 }} />
        <button onClick={undo} disabled={!historyVersion}>Undo</button>
        <button onClick={redo} disabled={!redoRef.current.length}>Redo</button>
        <button onClick={clearBoard}>Clear</button>
        <button onClick={downloadBoard}>Download PNG</button>
      </header>

      <nav style={{ display: "flex", alignItems: "center", gap: 10, padding: 12, background: "#fff", borderBottom: "1px solid #e5e7eb", flexWrap: "wrap" }}>
        <button onClick={() => setTool("pen")} aria-pressed={tool === "pen"}>✏️ Pen</button>
        <button onClick={() => setTool("eraser")} aria-pressed={tool === "eraser"}>⌫ Eraser</button>
        <span>Colour:</span>
        {COLORS.map((item) => (
          <button
            key={item}
            title={item}
            onClick={() => { setColor(item); setTool("pen"); }}
            style={{ width: 28, height: 28, borderRadius: "50%", background: item, border: color === item ? "3px solid #d97706" : "1px solid #d1d5db" }}
          />
        ))}
        <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
          Pen size
          <input type="range" min="1" max="16" value={lineWidth} onChange={(e) => setLineWidth(Number(e.target.value))} />
        </label>
      </nav>

      <main style={{ flex: 1, padding: 12, minHeight: 0 }}>
        <div style={{ height: "calc(100vh - 150px)", minHeight: 350, background: "#fff", border: "1px solid #d1d5db", borderRadius: 8, overflow: "hidden" }}>
          <canvas
            ref={canvasRef}
            onPointerDown={startDrawing}
            onPointerMove={draw}
            onPointerUp={stopDrawing}
            onPointerCancel={stopDrawing}
            onPointerLeave={stopDrawing}
            style={{ display: "block", width: "100%", height: "100%", touchAction: "none", cursor: tool === "eraser" ? "cell" : "crosshair" }}
          />
        </div>
      </main>
    </div>
  );
}
