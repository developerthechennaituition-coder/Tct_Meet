// LMS-only mode and server capacity (2026-12-12).
//
// LMS_ONLY_MODE=true → TCT Meet is only for TCT LMS classes: Register, guest links, creating meetings and invitations
// stop, and only ADMIN accounts can log in with a password (to /admin). Class links from the LMS keep working.
// Off by default. GET /api/config tells the web page which mode is on.
//
// POST /api/lms/capacity (X-Lms-Key) → rooms and people live now, recordings running, server load – for the LMS.

import os from "os";
import { RoomServiceClient } from "livekit-server-sdk";
import { livekitHttpUrl } from "./presence.js";

const BLOCKED = [
  { method: "POST", path: /^\/api\/auth\/register\/?$/ },
  { method: "GET", path: /^\/api\/meetings\/[^/]+\/guest-info\/?$/ },
  { method: "POST", path: /^\/api\/meetings\/[^/]+\/guest-request\/?$/ },
  { method: "GET", path: /^\/api\/meetings\/[^/]+\/guest-status\/?$/ },
  { method: "POST", path: /^\/api\/meetings\/[^/]+\/guest-join\/?$/ },
  { method: "POST", path: /^\/api\/invite\/?$/ },
];

export function lmsOnlyEnabled() {
  return String(process.env.LMS_ONLY_MODE || "").toLowerCase() === "true";
}

/** True when this request is refused in LMS-only mode (creating meetings: only admins). */
export function blockedInLmsOnly(method, urlPath, role) {
  if (BLOCKED.some((b) => b.method === method && b.path.test(urlPath))) return true;
  if (method === "POST" && /^\/api\/meetings\/?$/.test(urlPath) && role !== "ADMIN") return true;
  return false;
}

export function registerLmsOnly(app, { prisma, readRole }) {
  app.get("/api/config", (_req, res) => res.json({ lmsOnly: lmsOnlyEnabled() }));

  app.use(async (req, res, next) => {
    if (!lmsOnlyEnabled()) return next();
    try {
      if (req.method === "POST" && /^\/api\/auth\/login\/?$/.test(req.path)) {
        const email = String(req.body?.email || "").trim().toLowerCase();
        const user = email ? await prisma.user.findUnique({ where: { email }, select: { role: true } }) : null;
        // Same answer for unknown e-mails, so nobody can test which accounts exist; only admins go on to the password check.
        if (!user || user.role !== "ADMIN") {
          return res.status(403).json({ message: "TCT Meet is used through the TCT LMS. Please open your class from the LMS." });
        }
        return next();
      }
      if (blockedInLmsOnly(req.method, req.path, readRole(req))) {
        return res.status(403).json({ message: "TCT Meet is used through the TCT LMS. Please open your class from the LMS." });
      }
      next();
    } catch (error) {
      next(error);
    }
  });
}

export function registerCapacity(app, { requireLmsKey, recordingsActive }) {
  const rooms = new RoomServiceClient(livekitHttpUrl(), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
  app.post("/api/lms/capacity", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    let list = [];
    let livekitUp = true;
    try {
      list = await rooms.listRooms();
    } catch {
      livekitUp = false;
    }
    const cpus = os.cpus().length || 1;
    const load = os.loadavg()[0];
    res.json({
      livekitUp,
      rooms: list.filter((r) => r.numParticipants > 0).length,
      participants: list.reduce((n, r) => n + (r.numParticipants || 0), 0),
      publishers: list.reduce((n, r) => n + (r.numPublishers || 0), 0),
      recordingsActive: await recordingsActive().catch(() => 0),
      cpus,
      load1m: Math.round(load * 100) / 100,
      loadPercent: Math.round((load / cpus) * 100),
      memTotalMb: Math.round(os.totalmem() / 1048576),
      memFreeMb: Math.round(os.freemem() / 1048576),
      at: new Date().toISOString(),
    });
  });
}
