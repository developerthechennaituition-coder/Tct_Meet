// Class files panel (2026-12-12): share worksheets / notes / homework photos in the class; files of earlier classes of
// the same TCT LMS course are listed too. Server: server/src/files.js. New files arrive live (data topic "tct-files").
import React, { useEffect, useRef, useState } from "react";
import { api } from "../api";

export const FILES_TOPIC = "tct-files";
const BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");
const ACCEPT =
  ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf,.odt,.ods,.odp,.png,.jpg,.jpeg,.gif,.webp,.heic,.heif,.mp3,.m4a,.wav,.ogg";
const MAX_MB = 25;
const OPENABLE = /^(application\/pdf|image\/(png|jpe?g|gif|webp)|audio\/|text\/plain)/i;

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function fileIcon(name) {
  const ext = String(name).split(".").pop().toLowerCase();
  if (ext === "pdf") return "📕";
  if (["doc", "docx", "odt", "rtf", "txt"].includes(ext)) return "📄";
  if (["xls", "xlsx", "ods", "csv"].includes(ext)) return "📊";
  if (["ppt", "pptx", "odp"].includes(ext)) return "📽️";
  if (["png", "jpg", "jpeg", "gif", "webp", "heic", "heif"].includes(ext)) return "🖼️";
  if (["mp3", "m4a", "wav", "ogg"].includes(ext)) return "🎵";
  return "📎";
}

function when(value) {
  const d = new Date(value);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

async function fetchBlob(meetingId, fileId) {
  const token = localStorage.getItem("tct_token");
  const res = await fetch(`${BASE}/meetings/${meetingId}/files/${fileId}/download`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    let message = "Could not get the file.";
    try {
      message = (await res.json()).message || message;
    } catch {
      // not JSON
    }
    throw new Error(message);
  }
  return res.blob();
}

/** Upload with progress (fetch has none). */
function uploadFile(meetingId, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${BASE}/meetings/${meetingId}/files`);
    const token = localStorage.getItem("tct_token");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        // not JSON
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.message || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check your internet and try again."));
    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

export default function FilesPanel({ meetingId, isHost, canUpload, selfId, refreshKey, onClose, onToast }) {
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [progress, setProgress] = useState(null);
  const [busyId, setBusyId] = useState("");
  const inputRef = useRef(null);

  useEffect(() => {
    let active = true;
    api(`/meetings/${meetingId}/files`)
      .then((list) => {
        if (!active) return;
        setFiles(Array.isArray(list) ? list : []);
        setError("");
      })
      .catch((e) => active && setError(e.message || "Could not load the files."))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [meetingId, refreshKey]);

  async function onPick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_MB * 1024 * 1024) {
      onToast?.(`That file is larger than ${MAX_MB} MB.`);
      return;
    }
    setProgress(0);
    try {
      const saved = await uploadFile(meetingId, file, setProgress);
      setFiles((list) => [saved, ...list.filter((f) => f.id !== saved.id)]);
      onToast?.(`Shared ${saved.name}`);
    } catch (e) {
      onToast?.(e.message);
    } finally {
      setProgress(null);
    }
  }

  async function download(file) {
    setBusyId(file.id);
    try {
      const blob = await fetchBlob(meetingId, file.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) {
      onToast?.(e.message);
    } finally {
      setBusyId("");
    }
  }

  async function open(file) {
    // open the tab now (inside the click), fill it when the file arrives – otherwise pop-up blockers stop it
    const tab = window.open("", "_blank");
    setBusyId(file.id);
    try {
      const blob = await fetchBlob(meetingId, file.id);
      const url = URL.createObjectURL(new Blob([blob], { type: file.mimeType || blob.type }));
      if (tab) tab.location.href = url;
      else window.location.assign(url);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      tab?.close();
      onToast?.(e.message);
    } finally {
      setBusyId("");
    }
  }

  async function remove(file) {
    if (!window.confirm(`Delete "${file.name}" for everyone in this class?`)) return;
    setBusyId(file.id);
    try {
      await api(`/meetings/${meetingId}/files/${file.id}`, { method: "DELETE" });
      setFiles((list) => list.filter((f) => f.id !== file.id));
    } catch (e) {
      onToast?.(e.message);
    } finally {
      setBusyId("");
    }
  }

  const current = files.filter((f) => !f.fromEarlierClass);
  const earlier = files.filter((f) => f.fromEarlierClass);

  const row = (file) => (
    <div className="tct-file-row" key={file.id}>
      <div className="tct-file-icon" aria-hidden="true">
        {fileIcon(file.name)}
      </div>
      <div className="tct-file-info">
        <strong title={file.name}>{file.name}</strong>
        <span>
          {formatSize(file.size)}
          {file.uploadedByName ? ` · ${file.uploadedByName}` : ""} · {when(file.createdAt)}
        </span>
      </div>
      <div className="tct-file-actions">
        {OPENABLE.test(file.mimeType || "") && (
          <button type="button" className="tct-host-action" disabled={busyId === file.id} onClick={() => open(file)}>
            Open
          </button>
        )}
        <button type="button" className="tct-host-action" disabled={busyId === file.id} onClick={() => download(file)}>
          {busyId === file.id ? "…" : "Download"}
        </button>
        {!file.fromEarlierClass && (isHost || file.uploadedById === selfId) && (
          <button type="button" className="tct-host-action danger" disabled={busyId === file.id} onClick={() => remove(file)}>
            Delete
          </button>
        )}
      </div>
    </div>
  );

  return (
    <aside className="tct-side-panel">
      <div className="tct-side-header">
        <div>
          <strong>Class files</strong>
          <span>
            {current.length} in this class{earlier.length ? ` · ${earlier.length} from earlier classes` : ""}
          </span>
        </div>
        <button className="tct-close-button" onClick={onClose} aria-label="Close files">
          ×
        </button>
      </div>

      <div className="tct-files-body">
        {canUpload && (
          <div className="tct-files-upload">
            <input ref={inputRef} type="file" accept={ACCEPT} onChange={onPick} hidden />
            <button
              type="button"
              className="primary"
              disabled={progress !== null}
              onClick={() => inputRef.current?.click()}
            >
              {progress !== null ? `Uploading… ${progress}%` : "＋ Share a file"}
            </button>
            <p>PDF, Word, Excel, PowerPoint, pictures or audio · up to {MAX_MB} MB</p>
          </div>
        )}

        {loading && <p className="tct-files-empty">Loading…</p>}
        {error && (
          <p className="tct-files-empty" role="alert">
            {error}
          </p>
        )}

        {!loading && !error && (
          <>
            <h4 className="tct-files-heading">This class</h4>
            {current.length ? current.map(row) : <p className="tct-files-empty">No files shared yet.</p>}

            {earlier.length > 0 && (
              <>
                <h4 className="tct-files-heading">Earlier classes of this course</h4>
                {earlier.map(row)}
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}
