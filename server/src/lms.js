// TCT LMS link (Phase 1, 2026-12-11).
//
// The TCT LMS decides WHO may join WHICH class and WHEN (its own login, class times, cancelled classes, roles).
// It then asks TCT Meet, server to server, for a one-time entry link:
//
//   POST /api/lms/session   header X-Lms-Key: <LMS_API_KEY>
//        { scheduleDetailsId, courseId?, recording?: "off" | "tutor" | "auto", title, role: "host" | "participant" | "observer", user: { lmsUserId, name } }
//     -> creates the room for that class the first time (one room per LMS class),
//        creates / updates a TCT Meet account for the LMS user (role LMS, no password login),
//        makes the tutor the host, lets the student in (or into the waiting room when LMS_WAITING_ROOM=true),
//        returns { url, meetingId } – the url carries a one-time code valid 2 minutes.
//
//   POST /api/lms/enter     { code }   (called by the browser from /lms-enter)
//     -> exchanges the code for a normal TCT Meet session, so the existing meeting room works unchanged.
//
// Observers (LMS staff) join hidden: no camera, microphone or chat, and not shown to the class.
// LMS accounts cannot create meetings, invite people or list TCT Meet users (lmsGuard).

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomBytes, randomUUID, timingSafeEqual } from "crypto";
import { cleanMode } from "./recording.js";

const CODE_MINUTES = 2;
const SESSION_HOURS = 4;
const ROLES = ["host", "participant", "observer"];
const SYSTEM_EMAIL = "lms-system@lms.tct.local";
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Routes an LMS account may not use (it only ever joins its own class).
const BLOCKED_FOR_LMS = [
  { method: "POST", path: /^\/api\/meetings\/?$/ },
  { method: "GET", path: /^\/api\/participants\/?$/ },
  { method: "POST", path: /^\/api\/invite\/?$/ },
];

function readSessionUser(req, jwtSecret) {
  const h = req.headers.authorization || "";
  if (!h.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(h.slice(7), jwtSecret);
  } catch {
    return null;
  }
}

export function lmsGuard(jwtSecret) {
  return (req, res, next) => {
    const blocked = BLOCKED_FOR_LMS.some((b) => b.method === req.method && b.path.test(req.path));
    if (!blocked) return next();
    const user = readSessionUser(req, jwtSecret);
    if (user?.role === "LMS") {
      return res.status(403).json({ message: "Not available for class accounts." });
    }
    next();
  };
}

/** LiveKit grants: observers watch hidden and silent; everyone else as before. */
export function lmsGrantOverrides(sessionUser, meeting) {
  return isLmsObserver(sessionUser, meeting) ? { canPublish: false, canPublishData: false, hidden: true } : {};
}

function keyMatches(given, expected) {
  const a = Buffer.from(String(given || ""));
  const b = Buffer.from(String(expected || ""));
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}

/** For other server-to-server LMS routes (presence.js): answers 503/401 itself and returns false when refused. */
export function requireLmsKey(req, res) {
  const apiKey = String(process.env.LMS_API_KEY || "");
  if (!apiKey) {
    res.status(503).json({ message: "The LMS link is not configured (LMS_API_KEY)." });
    return false;
  }
  if (!keyMatches(req.get("x-lms-key"), apiKey)) {
    res.status(401).json({ message: "Invalid LMS key." });
    return false;
  }
  return true;
}

/** True for a TCT LMS staff observer of this meeting (joins hidden; may enter a locked room). */
export function isLmsObserver(sessionUser, meeting) {
  return (
    sessionUser?.role === "LMS" && sessionUser?.lmsRole === "observer" && sessionUser?.lmsMeetingId === meeting?.id
  );
}

function cleanName(v) {
  return String(v || "").replace(/\s+/g, " ").trim().slice(0, 100);
}

async function randomPasswordHash() {
  // LMS accounts never log in with a password; this only fills the required column.
  return bcrypt.hash(randomBytes(32).toString("base64url"), 10);
}

/** The "TCT LMS" account that holds an LMS class room while its tutor is not (or no longer) in charge. */
export async function systemHostOf(prisma) {
  const existing = await prisma.user.findUnique({ where: { email: SYSTEM_EMAIL } });
  if (existing) return existing;
  try {
    return await prisma.user.create({
      data: {
        name: "TCT LMS",
        email: SYSTEM_EMAIL,
        passwordHash: await randomPasswordHash(),
        role: "LMS",
        active: false,
      },
    });
  } catch (e) {
    if (e?.code === "P2002") return prisma.user.findUnique({ where: { email: SYSTEM_EMAIL } });
    throw e;
  }
}

export function registerLmsRoutes(app, { prisma, jwtSecret, clientUrl }) {
  const apiKey = String(process.env.LMS_API_KEY || "");
  const waitingRoom = String(process.env.LMS_WAITING_ROOM || "").toLowerCase() === "true";

  const systemHost = () => systemHostOf(prisma);

  async function lmsAccount(lmsUserId, name) {
    const existing = await prisma.user.findUnique({ where: { lmsUserId } });
    if (existing) {
      if (existing.name !== name || !existing.active) {
        return prisma.user.update({ where: { id: existing.id }, data: { name, active: true } });
      }
      return existing;
    }
    try {
      return await prisma.user.create({
        data: {
          name,
          email: `lms-${lmsUserId.toLowerCase()}@lms.tct.local`,
          passwordHash: await randomPasswordHash(),
          role: "LMS",
          lmsUserId,
        },
      });
    } catch (e) {
      if (e?.code === "P2002") return prisma.user.findUnique({ where: { lmsUserId } });
      throw e;
    }
  }

  async function classRoom(scheduleDetailsId, title, firstHostId, courseId, recordingMode) {
    const existing = await prisma.meeting.findUnique({ where: { lmsScheduleDetailsId: scheduleDetailsId } });
    if (existing) {
      const data = {};
      if (title && existing.title !== title) data.title = title;
      if (courseId && existing.lmsCourseId !== courseId) data.lmsCourseId = courseId;
      if (recordingMode && existing.recordingMode !== recordingMode) data.recordingMode = recordingMode;
      if (Object.keys(data).length) return prisma.meeting.update({ where: { id: existing.id }, data });
      return existing;
    }
    try {
      return await prisma.meeting.create({
        data: {
          title: title || "TCT class",
          roomName: `tct-${randomUUID().replaceAll("-", "").slice(0, 20)}`,
          status: "LIVE",
          hostId: firstHostId,
          lmsScheduleDetailsId: scheduleDetailsId,
          lmsCourseId: courseId || null,
          recordingMode: recordingMode || "off",
        },
      });
    } catch (e) {
      // Tutor and student clicked Join at the same moment: the other request created the room.
      if (e?.code === "P2002") return prisma.meeting.findUnique({ where: { lmsScheduleDetailsId: scheduleDetailsId } });
      throw e;
    }
  }

  app.post("/api/lms/session", async (req, res) => {
    if (!apiKey) {
      return res.status(503).json({ message: "The LMS link is not configured (LMS_API_KEY)." });
    }
    if (!keyMatches(req.get("x-lms-key"), apiKey)) {
      return res.status(401).json({ message: "Invalid LMS key." });
    }

    try {
      const scheduleDetailsId = String(req.body?.scheduleDetailsId || "").trim().toLowerCase();
      const lmsUserId = String(req.body?.user?.lmsUserId || "").trim().toLowerCase();
      const name = cleanName(req.body?.user?.name) || "TCT user";
      const role = String(req.body?.role || "").trim().toLowerCase();
      const title = cleanName(req.body?.title);
      // optional: the LMS course (SalesDetails.Id), so class files carry over to the next classes of the course
      const courseRaw = String(req.body?.courseId || "").trim().toLowerCase();
      const courseId = GUID.test(courseRaw) ? courseRaw : null;
      // optional: recording mode from the LMS Super Admin switch (off / tutor / auto)
      const recordingMode = cleanMode(req.body?.recording);

      if (!GUID.test(scheduleDetailsId) || !GUID.test(lmsUserId) || !ROLES.includes(role)) {
        return res.status(400).json({ message: "scheduleDetailsId, user.lmsUserId and role are required." });
      }

      const user = await lmsAccount(lmsUserId, name);
      const firstHost = role === "host" ? user : await systemHost();
      let meeting = await classRoom(scheduleDetailsId, title, firstHost.id, courseId, recordingMode);

      if (role === "host") {
        // The class tutor is the host (also after a tutor change). The LMS controls the class window, so a class
        // the tutor ended by mistake opens again when the tutor comes back.
        const data = {};
        if (meeting.hostId !== user.id) data.hostId = user.id;
        if (meeting.status === "ENDED") data.status = "LIVE";
        if (Object.keys(data).length) meeting = await prisma.meeting.update({ where: { id: meeting.id }, data });
      } else {
        // Student: admitted directly (default) or waits for the tutor (LMS_WAITING_ROOM=true).
        // Observer: always admitted (joins hidden). A request the tutor already decided is left as it is.
        // A student the tutor removed from this class (REJECTED, see classroom.js) stays out until the tutor lets them back in.
        const status = role === "participant" && waitingRoom ? "PENDING" : "APPROVED";
        const existing = await prisma.joinRequest.findUnique({
          where: { meetingId_userId: { meetingId: meeting.id, userId: user.id } },
        });
        if (!existing) {
          try {
            await prisma.joinRequest.create({ data: { meetingId: meeting.id, userId: user.id, status } });
          } catch (e) {
            if (e?.code !== "P2002") throw e; // a second Join click at the same moment created it
          }
        } else if (!waitingRoom && existing.status === "PENDING") {
          await prisma.joinRequest.update({ where: { id: existing.id }, data: { status: "APPROVED" } });
        } else if (role === "observer" && existing.status !== "APPROVED") {
          await prisma.joinRequest.update({ where: { id: existing.id }, data: { status: "APPROVED" } });
        }
      }

      const code = randomBytes(32).toString("base64url");
      await prisma.lmsEntryCode.create({
        data: {
          code,
          userId: user.id,
          meetingId: meeting.id,
          lmsRole: role,
          expiresAt: new Date(Date.now() + CODE_MINUTES * 60 * 1000),
        },
      });

      // Old codes are of no use: remove those older than a day (cheap, indexed).
      prisma.lmsEntryCode
        .deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - 24 * 60 * 60 * 1000) } } })
        .catch(() => {});

      res.json({
        url: `${clientUrl}/lms-enter?code=${encodeURIComponent(code)}`,
        meetingId: meeting.id,
        expiresInSeconds: CODE_MINUTES * 60,
      });
    } catch (error) {
      console.error("LMS session error:", error);
      res.status(500).json({ message: "Unable to prepare the class." });
    }
  });

  app.post("/api/lms/enter", async (req, res) => {
    try {
      const code = String(req.body?.code || "").trim();
      if (!code) return res.status(400).json({ message: "Entry code is required." });

      // Used once: only the first request marks it used.
      const claimed = await prisma.lmsEntryCode.updateMany({
        where: { code, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date() },
      });
      if (claimed.count !== 1) {
        return res.status(410).json({
          message: "This class link has expired or was already used. Please go back to the LMS and click Join again.",
        });
      }

      const entry = await prisma.lmsEntryCode.findUnique({ where: { code } });
      const user = await prisma.user.findUnique({ where: { id: entry.userId } });
      if (!user || !user.active || user.role !== "LMS") {
        return res.status(403).json({ message: "Account unavailable." });
      }

      const token = jwt.sign(
        {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          lmsRole: entry.lmsRole,
          lmsMeetingId: entry.meetingId,
        },
        jwtSecret,
        { expiresIn: `${SESSION_HOURS}h` }
      );

      res.json({
        token,
        meetingId: entry.meetingId,
        user: { id: user.id, name: user.name, email: user.email, role: user.role },
      });
    } catch (error) {
      console.error("LMS enter error:", error);
      res.status(500).json({ message: "Unable to open the class." });
    }
  });
}
