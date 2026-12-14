const BASE = (import.meta.env.VITE_API_URL || "/api").replace(/\/+$/, "");

export async function api(path, options = {}) {
  const token = localStorage.getItem("tct_token");
  const headers = { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const route = String(path || "").startsWith("/") ? path : `/${path}`;
  const res = await fetch(`${BASE}${route}`, { ...options, headers });
  let data = {};
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const e = new Error(data.message || `Request failed (${res.status})`);
    e.status = res.status; e.data = data;
    throw e;
  }
  return data;
}
