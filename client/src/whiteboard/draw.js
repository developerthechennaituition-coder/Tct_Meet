// Drawing whiteboard strokes on a canvas, and saving pages as PNG / PDF (2026-12-12).
import { BOARD_H, BOARD_W } from "./boardStore";

export function textSize(w) {
  return 16 + w * 4;
}

/** Draws one stroke. ctx must already be scaled to board units. */
export function drawStroke(ctx, s) {
  const pts = s.pts;
  if (!pts || pts.length < 2) return;
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = s.c;
  ctx.fillStyle = s.c;
  ctx.lineWidth = s.w;

  if (s.k === "text") {
    ctx.font = `${textSize(s.w)}px Arial, Helvetica, sans-serif`;
    ctx.textBaseline = "top";
    const lines = String(s.x || "").split("\n");
    lines.forEach((line, i) => ctx.fillText(line, pts[0], pts[1] + i * textSize(s.w) * 1.2));
    ctx.restore();
    return;
  }

  if (s.k === "eraser") {
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = s.w * 4;
  } else if (s.k === "hl") {
    ctx.globalAlpha = 0.35;
    ctx.lineWidth = s.w * 4;
    ctx.lineCap = "butt";
  }

  const x0 = pts[0];
  const y0 = pts[1];
  const x1 = pts[pts.length - 2];
  const y1 = pts[pts.length - 1];

  ctx.beginPath();
  if (s.k === "line") {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  } else if (s.k === "rect") {
    ctx.rect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
  } else if (s.k === "ellipse") {
    ctx.ellipse((x0 + x1) / 2, (y0 + y1) / 2, Math.abs(x1 - x0) / 2, Math.abs(y1 - y0) / 2, 0, 0, Math.PI * 2);
  } else if (pts.length === 2) {
    // a dot
    ctx.arc(x0, y0, Math.max(0.5, ctx.lineWidth / 2), 0, Math.PI * 2);
    ctx.fillStyle = s.k === "eraser" ? "#ffffff" : s.c;
    ctx.fill();
    ctx.restore();
    return;
  } else {
    // freehand: smooth curve through the mid points
    ctx.moveTo(x0, y0);
    for (let i = 2; i < pts.length - 2; i += 2) {
      const mx = (pts[i] + pts[i + 2]) / 2;
      const my = (pts[i + 1] + pts[i + 3]) / 2;
      ctx.quadraticCurveTo(pts[i], pts[i + 1], mx, my);
    }
    ctx.lineTo(x1, y1);
  }
  ctx.stroke();
  ctx.restore();
}

/** One page on a new canvas (white background) at the given width. */
export function renderPage(store, page, width = BOARD_W) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = Math.round((width * BOARD_H) / BOARD_W);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(width / BOARD_W, width / BOARD_W);
  for (const s of [...store.pageStrokes(page, true), ...store.pageStrokes(page, false)]) drawStroke(ctx, s);
  return canvas;
}

export function fileStamp(title) {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, "0");
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const yy = String(now.getFullYear()).slice(-2);
  const safe = String(title || "Class").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "Class";
  return `TCT-Whiteboard-${safe}-${dd}${mm}${yy}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function dataUrlBytes(dataUrl) {
  const b64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * A PDF with one JPEG picture per page (no library needed: JPEG goes into a PDF as it is, DCTDecode).
 * images: [{ bytes: Uint8Array, width, height }]
 */
export function buildPdf(images, pageWidth = 960) {
  const enc = new TextEncoder();
  const parts = [];
  const offsets = [];
  let length = 0;
  const push = (chunk) => {
    const bytes = typeof chunk === "string" ? enc.encode(chunk) : chunk;
    parts.push(bytes);
    length += bytes.length;
  };
  const object = (num, body) => {
    offsets[num] = length;
    push(`${num} 0 obj\n`);
    for (const piece of body) push(piece);
    push("\nendobj\n");
  };

  push("%PDF-1.4\n");
  const n = images.length;
  const kids = images.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  object(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  object(2, [`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`]);

  images.forEach((img, i) => {
    const pageNum = 3 + i * 3;
    const w = pageWidth;
    const h = Math.round((pageWidth * img.height) / img.width);
    const content = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    object(pageNum, [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${pageNum + 2} 0 R >> >> /Contents ${pageNum + 1} 0 R >>`,
    ]);
    object(pageNum + 1, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
    object(pageNum + 2, [
      `<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`,
      img.bytes,
      "\nendstream",
    ]);
  });

  const total = 3 + n * 3;
  const xrefAt = length;
  let xref = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i += 1) xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}

export function downloadPagePng(store, page, title) {
  renderPage(store, page).toBlob((blob) => {
    if (blob) downloadBlob(blob, `${fileStamp(title)}-page${page + 1}.png`);
  }, "image/png");
}

export function downloadAllPdf(store, title) {
  const images = [];
  for (let page = 0; page < store.state.pages; page += 1) {
    const canvas = renderPage(store, page);
    images.push({ bytes: dataUrlBytes(canvas.toDataURL("image/jpeg", 0.92)), width: canvas.width, height: canvas.height });
  }
  downloadBlob(buildPdf(images), `${fileStamp(title)}.pdf`);
}
