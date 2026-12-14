// Class attendance for the TCT LMS (Phase 2a, 2026-12-11).
//
//   POST /api/livekit/webhook   LiveKit calls this when someone joins or leaves a room (signed with the LiveKit API key).
//                               Each connection is stored in ParticipantSession (join time, leave time).
//                               livekit.yaml must list it:  webhook: { api_key: <LIVEKIT_API_KEY>, urls: [http://server:4000/api/livekit/webhook] }
//
//   POST /api/lms/presence      header X-Lms-Key  { scheduleDetailsIds: [...] }  (at most 200)
//                               The TCT LMS reads who was in each class and when. Before answering, rooms with people
//                               still marked "in" are checked with LiveKit itself, so a lost "left" event does not
//                               leave someone in the class for ever (and a lost "joined" event is filled in).
//
// Times are UTC (ISO strings). Nothing here decides attendance: the LMS does.

//   POST /api/lms/notice        header X-Lms-Key  { scheduleDetailsId, message, toLmsUserIds? }   (Phase 2b, 2026-12-12)
//                               A class notice in the room (banner, data topic "tct-notice"); only to the listed LMS users
//                               when given. { delivered: false } when nobody is in the room – not an error.
//
//   POST /api/lms/close         header X-Lms-Key  { scheduleDetailsId }   (Phase 2b) – ends the class room for everyone
//                               (the LMS calls it HardCloseMinutesAfter the class end). The meeting is marked ended.

import express from "express";
import { DataPacket_Kind, RoomServiceClient, WebhookReceiver } from "livekit-server-sdk";

const MAX_CLASSES = 200;

function toDate(value) {
  // LiveKit sends seconds (sometimes as BigInt); 0 / missing means "not given".
  const n = Number(value || 0);
  return n > 0 ? new Date(n * 1000) : null;
}

export function livekitHttpUrl() {
  const url = process.env.LIVEKIT_INTERNAL_URL || process.env.LIVEKIT_URL || "ws://localhost:7880";
  return url.replace(/^ws(s?):\/\//i, "http$1://");
}

export function registerPresenceRoutes(app, { prisma, requireLmsKey, onEvent = [] }) {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const receiver = new WebhookReceiver(apiKey, apiSecret);
  const rooms = new RoomServiceClient(livekitHttpUrl(), apiKey, apiSecret);

  async function context(roomName, identity) {
    const [meeting, user] = await Promise.all([
      roomName ? prisma.meeting.findUnique({ where: { roomName }, select: { id: true } }) : null,
      identity ? prisma.user.findUnique({ where: { id: identity }, select: { lmsUserId: true } }) : null,
    ]);
    return { meetingId: meeting?.id ?? null, lmsUserId: user?.lmsUserId ?? null };
  }

  async function opened(roomName, p, at) {
    const ctx = await context(roomName, p.identity);
    const joinedAt = toDate(p.joinedAt) || at;
    await prisma.participantSession.upsert({
      where: { sid: p.sid },
      create: {
        sid: p.sid,
        roomName,
        meetingId: ctx.meetingId,
        identity: p.identity,
        lmsUserId: ctx.lmsUserId,
        name: p.name || null,
        hidden: Boolean(p.permission?.hidden),
        joinedAt,
      },
      update: {},
    });
  }

  async function closed(roomName, p, at) {
    const existing = await prisma.participantSession.findUnique({ where: { sid: p.sid } });
    if (!existing) await opened(roomName, p, toDate(p.joinedAt) || at);
    await prisma.participantSession.updateMany({ where: { sid: p.sid, leftAt: null }, data: { leftAt: at } });
  }

  // Raw body: the signature covers the exact bytes LiveKit sent.
  app.post("/api/livekit/webhook", express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    let event;
    try {
      const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
      event = await receiver.receive(body, req.get("authorization"));
    } catch {
      return res.status(401).json({ message: "Invalid webhook signature." });
    }

    try {
      const at = toDate(event.createdAt) || new Date();
      const roomName = event.room?.name;
      const p = event.participant;
      if (event.event === "participant_joined" && p?.sid && roomName) await opened(roomName, p, at);
      else if (event.event === "participant_left" && p?.sid && roomName) await closed(roomName, p, at);
      else if (event.event === "room_finished" && roomName) {
        await prisma.participantSession.updateMany({ where: { roomName, leftAt: null }, data: { leftAt: at } });
      }
      // Other modules (recording: egress events, automatic start) – 2026-12-12. Their errors never fail the webhook.
      for (const listener of onEvent) {
        try {
          await listener(event);
        } catch (error) {
          console.error("Webhook listener error:", error);
        }
      }
      res.json({ ok: true });
    } catch (error) {
      console.error("LiveKit webhook error:", error);
      res.status(500).json({ message: "Webhook not stored." });
    }
  });

  // Rooms with someone still marked "in": compare with LiveKit's own list.
  async function reconcile(roomNames) {
    const now = new Date();
    for (const roomName of roomNames) {
      let live;
      try {
        live = await rooms.listParticipants(roomName);
      } catch (error) {
        // Room no longer exists in LiveKit = nobody is in it. Any other error: leave the records alone.
        const notFound = /not.?found|does not exist/i.test(String(error?.message || error));
        if (!notFound) continue;
        live = [];
      }
      const liveSids = new Set(live.map((p) => p.sid));
      await prisma.participantSession.updateMany({
        where: { roomName, leftAt: null, sid: { notIn: [...liveSids] } },
        data: { leftAt: now },
      });
      for (const p of live) await opened(roomName, p, now);
    }
  }

  async function classMeeting(req) {
    const id = String(req.body?.scheduleDetailsId || "").trim().toLowerCase();
    if (!id) return null;
    return prisma.meeting.findUnique({ where: { lmsScheduleDetailsId: id } });
  }

  app.post("/api/lms/notice", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    try {
      const message = String(req.body?.message || "").trim().slice(0, 500);
      if (!message) return res.status(400).json({ message: "Message is required." });
      const meeting = await classMeeting(req);
      if (!meeting) return res.json({ delivered: false, reason: "No room for this class yet." });

      const lmsIds = (Array.isArray(req.body?.toLmsUserIds) ? req.body.toLmsUserIds : [])
        .map((id) => String(id || "").trim().toLowerCase())
        .filter(Boolean);
      let destinationIdentities;
      if (lmsIds.length) {
        const users = await prisma.user.findMany({ where: { lmsUserId: { in: lmsIds } }, select: { id: true } });
        destinationIdentities = users.map((u) => u.id);
        if (!destinationIdentities.length) return res.json({ delivered: false, reason: "Those people have never joined." });
      }

      try {
        await rooms.sendData(meeting.roomName, new TextEncoder().encode(message), DataPacket_Kind.RELIABLE, {
          topic: "tct-notice",
          ...(destinationIdentities ? { destinationIdentities } : {}),
        });
      } catch (error) {
        // Nobody in the room (LiveKit has no such room): nothing to show.
        return res.json({ delivered: false, reason: "Nobody is in the class room." });
      }
      res.json({ delivered: true });
    } catch (error) {
      console.error("LMS notice error:", error);
      res.status(500).json({ message: "Notice not sent." });
    }
  });

  app.post("/api/lms/close", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    try {
      const meeting = await classMeeting(req);
      if (!meeting) return res.json({ closed: false, reason: "No room for this class." });
      let roomRemoved = true;
      try {
        await rooms.deleteRoom(meeting.roomName);
      } catch {
        roomRemoved = false; // already gone
      }
      await prisma.meeting.update({ where: { id: meeting.id }, data: { status: "ENDED" } });
      await prisma.participantSession.updateMany({ where: { roomName: meeting.roomName, leftAt: null }, data: { leftAt: new Date() } });
      res.json({ closed: true, roomRemoved });
    } catch (error) {
      console.error("LMS close error:", error);
      res.status(500).json({ message: "Room not closed." });
    }
  });

  app.post("/api/lms/presence", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    try {
      const ids = [
        ...new Set(
          (Array.isArray(req.body?.scheduleDetailsIds) ? req.body.scheduleDetailsIds : [])
            .map((id) => String(id || "").trim().toLowerCase())
            .filter(Boolean)
        ),
      ];
      if (ids.length > MAX_CLASSES) {
        return res.status(400).json({ message: `At most ${MAX_CLASSES} classes per request.` });
      }
      if (ids.length === 0) return res.json({ classes: [] });

      const meetings = await prisma.meeting.findMany({
        where: { lmsScheduleDetailsId: { in: ids } },
        select: { id: true, roomName: true, lmsScheduleDetailsId: true },
      });
      const roomNames = meetings.map((m) => m.roomName);

      const stillIn = await prisma.participantSession.findMany({
        where: { roomName: { in: roomNames }, leftAt: null },
        select: { roomName: true },
        distinct: ["roomName"],
      });
      await reconcile(stillIn.map((s) => s.roomName));

      const sessions = await prisma.participantSession.findMany({
        where: { roomName: { in: roomNames } },
        orderBy: { joinedAt: "asc" },
        select: { roomName: true, lmsUserId: true, name: true, hidden: true, joinedAt: true, leftAt: true },
      });
      const byRoom = new Map();
      for (const s of sessions) {
        if (!byRoom.has(s.roomName)) byRoom.set(s.roomName, []);
        byRoom.get(s.roomName).push({
          lmsUserId: s.lmsUserId,
          name: s.name,
          hidden: s.hidden,
          joinedAt: s.joinedAt.toISOString(),
          leftAt: s.leftAt ? s.leftAt.toISOString() : null,
        });
      }

      res.json({
        serverTime: new Date().toISOString(),
        classes: meetings.map((m) => ({
          scheduleDetailsId: m.lmsScheduleDetailsId,
          meetingId: m.id,
          sessions: byRoom.get(m.roomName) || [],
        })),
      });
    } catch (error) {
      console.error("LMS presence error:", error);
      res.status(500).json({ message: "Unable to read class attendance." });
    }
  });
}
