// Class room tools (2026-12-12): shared whiteboard storage and host (tutor) controls.
//
//   GET  /api/meetings/:id/whiteboard   anyone allowed in the meeting  -> { data: "<json text>" | null, updatedAt }
//   PUT  /api/meetings/:id/whiteboard   host only, body = the board as JSON text (Content-Type: text/plain, max 8 MB)
//        The board itself travels live between browsers on the LiveKit data channel (topic "tct-wb");
//        the saved copy is only for people who join late or refresh the page.
//
//   POST /api/meetings/:id/moderate     host only  { action, identity? }   (lock-room / unlock-room stay in server.js)
//        mute-mic | camera-off | stop-screen   one person (their track is muted by LiveKit; they may turn it on again)
//        mute-all                               every microphone except the host's
//        remove                                 out of the room; cannot come back to this meeting until allow-back
//        allow-back                             lets a removed person join again
//   GET  /api/meetings/:id/removed      host only  -> people removed from this meeting
//
// Hidden participants (TCT LMS staff observers) and the host cannot be targeted.
// The person affected gets a short message (data topic "tct-moderation") so their screen explains what happened.

import express from "express";
import { DataPacket_Kind, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { isLmsObserver, requireLmsKey, systemHostOf } from "./lms.js";
import { livekitHttpUrl } from "./presence.js";

export const WHITEBOARD_MAX_BYTES = 8 * 1024 * 1024;

const TRACK_ACTIONS = {
  "mute-mic": { sources: [TrackSource.MICROPHONE], done: "Microphone turned off.", none: "Microphone was already off." },
  "camera-off": { sources: [TrackSource.CAMERA], done: "Camera turned off.", none: "Camera was already off." },
  "stop-screen": {
    sources: [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    done: "Screen sharing stopped.",
    none: "They are not sharing their screen.",
  },
};

/** May this signed-in user see this meeting's room content (whiteboard)? Mirrors who may join it. */
export async function canSeeMeeting(prisma, user, meeting) {
  if (!user || !meeting) return false;
  if (meeting.hostId === user.id || user.role === "ADMIN" || isLmsObserver(user, meeting)) return true;
  const [request, invited] = await Promise.all([
    prisma.joinRequest.findUnique({ where: { meetingId_userId: { meetingId: meeting.id, userId: user.id } } }),
    prisma.meetingParticipant.findUnique({ where: { meetingId_userId: { meetingId: meeting.id, userId: user.id } } }),
  ]);
  if (request?.status === "REJECTED") return false;
  return request?.status === "APPROVED" || Boolean(invited);
}

/** Checks a whiteboard saved by the browser: JSON text of { v: 1, ... } within the size limit. Returns an error text or "". */
export function whiteboardProblem(text) {
  if (typeof text !== "string" || !text.length) return "The whiteboard is empty.";
  if (Buffer.byteLength(text, "utf8") > WHITEBOARD_MAX_BYTES) return "The whiteboard is too large to save.";
  try {
    const data = JSON.parse(text);
    if (!data || typeof data !== "object" || data.v !== 1 || !Array.isArray(data.strokes)) {
      return "Not a whiteboard.";
    }
  } catch {
    return "Not a whiteboard.";
  }
  return "";
}

export function registerClassroomRoutes(app, { prisma, auth }) {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const rooms = new RoomServiceClient(livekitHttpUrl(), apiKey, apiSecret);

  async function hostMeeting(req, res) {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) {
      res.status(403).json({ message: "Host access required." });
      return null;
    }
    return meeting;
  }

  // ---------- whiteboard ----------

  app.get("/api/meetings/:id/whiteboard", auth, async (req, res) => {
    try {
      const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
      if (!meeting) return res.status(404).json({ message: "Meeting not found." });
      if (!(await canSeeMeeting(prisma, req.user, meeting))) {
        return res.status(403).json({ message: "You are not in this meeting." });
      }
      const board = await prisma.meetingWhiteboard.findUnique({ where: { meetingId: meeting.id } });
      res.json({ data: board?.data ?? null, updatedAt: board?.updatedAt ?? null });
    } catch (error) {
      console.error("Load whiteboard error:", error);
      res.status(500).json({ message: "Unable to load the whiteboard." });
    }
  });

  // Plain text body: the global JSON parser (2 MB) does not touch it, and the board is stored exactly as sent.
  app.put(
    "/api/meetings/:id/whiteboard",
    auth,
    express.text({ type: "text/plain", limit: WHITEBOARD_MAX_BYTES }),
    async (req, res) => {
      try {
        const meeting = await hostMeeting(req, res);
        if (!meeting) return;
        const problem = whiteboardProblem(req.body);
        if (problem) return res.status(400).json({ message: problem });
        await prisma.meetingWhiteboard.upsert({
          where: { meetingId: meeting.id },
          create: { meetingId: meeting.id, data: req.body },
          update: { data: req.body },
        });
        res.json({ saved: true });
      } catch (error) {
        console.error("Save whiteboard error:", error);
        res.status(500).json({ message: "Unable to save the whiteboard." });
      }
    }
  );

  // ---------- host controls ----------

  async function tell(roomName, identity, payload) {
    try {
      await rooms.sendData(roomName, new TextEncoder().encode(JSON.stringify(payload)), DataPacket_Kind.RELIABLE, {
        topic: "tct-moderation",
        destinationIdentities: [identity],
      });
    } catch {
      // only an explanation for the person; the action itself already happened
    }
  }

  /** The person in the room, or null (not there, or a hidden observer – never shown, never targeted). */
  async function visibleParticipant(roomName, identity) {
    try {
      const p = await rooms.getParticipant(roomName, identity);
      return p && !p.permission?.hidden ? p : null;
    } catch {
      return null;
    }
  }

  async function muteSources(roomName, participant, sources) {
    let changed = 0;
    for (const track of participant.tracks || []) {
      if (!sources.includes(track.source) || track.muted) continue;
      await rooms.mutePublishedTrack(roomName, participant.identity, track.sid, true);
      changed += 1;
    }
    return changed;
  }

  /** Blocks (or unblocks) a person from this meeting: their join request (users, LMS accounts) or guest request. */
  async function setAccess(meeting, identity, status) {
    const users = await prisma.joinRequest.updateMany({
      where: { meetingId: meeting.id, userId: identity },
      data: { status },
    });
    const guests = await prisma.guestJoinRequest.updateMany({
      where: { meetingId: meeting.id, guestToken: identity },
      data: { status },
    });
    if (users.count + guests.count > 0 || status !== "REJECTED") return;
    // Invited users join without a request: record one so the block holds.
    const user = await prisma.user.findUnique({ where: { id: identity }, select: { id: true } });
    if (user) {
      await prisma.joinRequest.create({ data: { meetingId: meeting.id, userId: identity, status } });
    }
  }

  /** Handles every action except lock-room / unlock-room. Returns [httpStatus, body]. */
  async function moderate(meeting, action, identityRaw) {
    const identity = String(identityRaw || "").trim();

    if (action === "mute-all") {
      let participants = [];
      try {
        participants = await rooms.listParticipants(meeting.roomName);
      } catch {
        return [200, { changed: 0, message: "Nobody is in the room." }];
      }
      let changed = 0;
      for (const p of participants) {
        if (p.identity === meeting.hostId || p.permission?.hidden) continue;
        const n = await muteSources(meeting.roomName, p, [TrackSource.MICROPHONE]);
        if (n) {
          changed += 1;
          await tell(meeting.roomName, p.identity, { action: "mute-mic" });
        }
      }
      return [200, { changed, message: changed ? `Muted ${changed} microphone${changed === 1 ? "" : "s"}.` : "All microphones were already off." }];
    }

    if (action === "allow-back") {
      if (!identity) return [400, { message: "Who should be let back in?" }];
      await prisma.joinRequest.updateMany({
        where: { meetingId: meeting.id, userId: identity, status: "REJECTED" },
        data: { status: "APPROVED" },
      });
      await prisma.guestJoinRequest.updateMany({
        where: { meetingId: meeting.id, guestToken: identity, status: "REJECTED" },
        data: { status: "APPROVED" },
      });
      return [200, { message: "They can join again." }];
    }

    if (!TRACK_ACTIONS[action] && action !== "remove") {
      return [400, { message: "Unknown action.", action }];
    }
    if (!identity) return [400, { message: "Choose a person." }];
    if (identity === meeting.hostId) return [400, { message: "This cannot be done to the host." }];

    const participant = await visibleParticipant(meeting.roomName, identity);

    if (action === "remove") {
      // Block first: even if they are no longer connected, they cannot come back.
      await setAccess(meeting, identity, "REJECTED");
      if (participant) {
        await tell(meeting.roomName, identity, { action: "remove" });
        try {
          await rooms.removeParticipant(meeting.roomName, identity);
        } catch {
          // left at the same moment
        }
      }
      return [200, { message: "Removed. They cannot join this class again unless you let them back in." }];
    }

    if (!participant) return [404, { message: "This person is no longer in the room." }];
    const rule = TRACK_ACTIONS[action];
    const changed = await muteSources(meeting.roomName, participant, rule.sources);
    if (changed) await tell(meeting.roomName, identity, { action });
    return [200, { changed, message: changed ? rule.done : rule.none }];
  }

  app.get("/api/meetings/:id/removed", auth, async (req, res) => {
    try {
      const meeting = await hostMeeting(req, res);
      if (!meeting) return;
      // Only people who were actually in the room (a declined waiting-room request is not a removal).
      const [users, guests] = await Promise.all([
        prisma.joinRequest.findMany({
          where: { meetingId: meeting.id, status: "REJECTED" },
          include: { user: { select: { name: true } } },
          orderBy: { updatedAt: "desc" },
        }),
        prisma.guestJoinRequest.findMany({
          where: { meetingId: meeting.id, status: "REJECTED", guestToken: { not: null } },
          orderBy: { updatedAt: "desc" },
        }),
      ]);
      const identities = [...users.map((u) => u.userId), ...guests.map((g) => g.guestToken)];
      const seen = identities.length
        ? await prisma.participantSession.findMany({
            where: { roomName: meeting.roomName, identity: { in: identities } },
            select: { identity: true },
            distinct: ["identity"],
          })
        : [];
      const wasIn = new Set(seen.map((s) => s.identity));
      res.json([
        ...users
          .filter((u) => wasIn.has(u.userId))
          .map((u) => ({ identity: u.userId, name: u.user?.name || "Participant", at: u.updatedAt })),
        ...guests
          .filter((g) => wasIn.has(g.guestToken))
          .map((g) => ({ identity: g.guestToken, name: g.name || "Guest", at: g.updatedAt })),
      ]);
    } catch (error) {
      console.error("Load removed people error:", error);
      res.status(500).json({ message: "Unable to load removed people." });
    }
  });

  // ---------- tutor changed in the LMS (2026-12-13) ----------
  //   POST /api/lms/hosts  (X-Lms-Key)  { classes: [{ scheduleDetailsId, tutorLmsUserId }] }  (at most 200)
  //   The LMS sends the current tutor of each class that is open now. A room still held by another tutor (the class got a
  //   substitute or a new tutor) is taken from them at once: the room goes to the "TCT LMS" account until the new tutor
  //   joins (who then becomes host, see lms.js), and the old tutor is told and taken out of the room.
  //   A room held by nobody yet (the "TCT LMS" account) is left alone.  -> { changed: [scheduleDetailsId, ...] }
  app.post("/api/lms/hosts", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    try {
      const list = Array.isArray(req.body?.classes) ? req.body.classes : [];
      if (list.length > 200) return res.status(400).json({ message: "At most 200 classes per request." });
      const wanted = new Map();
      for (const c of list) {
        const id = String(c?.scheduleDetailsId || "").trim().toLowerCase();
        const tutor = String(c?.tutorLmsUserId || "").trim().toLowerCase();
        if (id && tutor) wanted.set(id, tutor);
      }
      if (!wanted.size) return res.json({ changed: [] });
      const meetings = await prisma.meeting.findMany({
        where: { lmsScheduleDetailsId: { in: [...wanted.keys()] }, status: { not: "ENDED" } },
        include: { host: { select: { id: true, lmsUserId: true } } },
      });
      const system = await systemHostOf(prisma);
      const changed = [];
      for (const m of meetings) {
        const hostLms = m.host?.lmsUserId ? m.host.lmsUserId.toLowerCase() : null;
        if (m.hostId === system.id || !hostLms || hostLms === wanted.get(m.lmsScheduleDetailsId)) continue;
        // only if still held by that tutor (the new tutor may have joined at this very moment)
        const done = await prisma.meeting.updateMany({ where: { id: m.id, hostId: m.hostId }, data: { hostId: system.id } });
        if (!done.count) continue;
        changed.push(m.lmsScheduleDetailsId);
        if (await visibleParticipant(m.roomName, m.hostId)) {
          await tell(m.roomName, m.hostId, { action: "host-changed" });
          try {
            await rooms.removeParticipant(m.roomName, m.hostId);
          } catch {
            // left at the same moment
          }
        }
      }
      res.json({ changed });
    } catch (error) {
      console.error("LMS hosts error:", error);
      res.status(500).json({ message: "Unable to check the class tutors." });
    }
  });

  return { moderate };
}
