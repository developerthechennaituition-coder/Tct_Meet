// Class recording (2026-12-12) – LiveKit Egress records the whole room (speaker layout) into one MP4.
//
// The TCT LMS Super Admin chooses the mode (sent with every class session, Meeting.recordingMode):
//   off    no recording
//   tutor  the tutor (host) starts and stops it with the Record button
//   auto   every class is recorded from the moment the tutor and a student are both in the room; nobody can stop it
// Everyone in the room sees a red "Recording" sign (room metadata { recording: true }).
//
//   POST /api/meetings/:id/recording/start | stop     host (mode tutor)
//   GET  /api/meetings/:id/recording                  { mode, active }
//   POST /api/lms/recording-link {recordingId, scheduleDetailsId}  (X-Lms-Key) → a playback link valid 3 hours
//   GET  /api/recordings/:id/file?t=…                 the MP4 (seekable), with that link only
// Stopped within the first seconds (before the recorder started) → CANCELLED: nothing recorded, not shown to the LMS.
// Files: RECORDINGS_DIR (default /app/recordings = the egress /out volume). Kept RECORDING_KEEP_DAYS (30) days.
// Needs the egress + redis services (docker compose --profile recording up); without them Start says so.

import fs from "fs";
import path from "path";
import jwt from "jsonwebtoken";
import {
  EgressClient,
  EgressStatus,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptionsPreset,
  RoomServiceClient,
} from "livekit-server-sdk";
import { livekitHttpUrl } from "./presence.js";
import { canSeeMeeting } from "./classroom.js";

export const RECORDING_MODES = ["off", "tutor", "auto"];
const ACTIVE = ["STARTING", "ACTIVE"];
const LINK_HOURS = 3;

export function cleanMode(value) {
  const v = String(value || "").trim().toLowerCase();
  return RECORDING_MODES.includes(v) ? v : null;
}

/** Egress status (number or name) → our status. */
export function statusOf(egressStatus) {
  const name = typeof egressStatus === "number" ? EgressStatus[egressStatus] : String(egressStatus || "");
  switch (name) {
    case "EGRESS_STARTING":
      return "STARTING";
    case "EGRESS_ACTIVE":
    case "EGRESS_ENDING":
      return "ACTIVE";
    case "EGRESS_COMPLETE":
    case "EGRESS_LIMIT_REACHED":
      return "ENDED";
    case "EGRESS_FAILED":
    case "EGRESS_ABORTED":
      return "FAILED";
    default:
      return null;
  }
}

/** Should an automatic recording start now? Tutor in the room and at least one other (visible) person. */
export function shouldAutoStart({ mode, hostId, visibleIdentities, hasActive }) {
  if (mode !== "auto" || hasActive) return false;
  const ids = new Set(visibleIdentities);
  return ids.has(hostId) && ids.size >= 2;
}

export function registerRecording(app, { prisma, auth, requireLmsKey, jwtSecret, clientUrl }) {
  const dir = process.env.RECORDINGS_DIR || "/app/recordings";
  const keepDays = Math.max(1, Number(process.env.RECORDING_KEEP_DAYS || 30));
  const httpUrl = livekitHttpUrl();
  const egress = new EgressClient(httpUrl, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
  const rooms = new RoomServiceClient(httpUrl, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
  const starting = new Set(); // meeting ids being started right now (two joins at the same moment)

  // The recorder (egress) runs as its own non-root user and writes into this shared folder: let it (sticky bit, like /tmp).
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.chmodSync(dir, 0o1777);
  } catch (error) {
    console.warn("Recordings folder:", String(error?.message || error));
  }

  async function setSign(meeting) {
    const active = await prisma.recording.count({ where: { meetingId: meeting.id, status: { in: ACTIVE } } });
    try {
      await rooms.updateRoomMetadata(meeting.roomName, JSON.stringify({ recording: active > 0 }));
    } catch {
      // room not open
    }
    return active > 0;
  }

  async function start(meeting, { auto, userId }) {
    if (starting.has(meeting.id)) return { error: "Already starting.", status: 409 };
    starting.add(meeting.id);
    try {
      const active = await prisma.recording.findFirst({ where: { meetingId: meeting.id, status: { in: ACTIVE } } });
      if (active) return { error: "This class is already being recorded.", status: 409 };
      const rec = await prisma.recording.create({
        data: { meetingId: meeting.id, status: "STARTING", auto, startedById: userId || null },
      });
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
      const fileName = `${meeting.id}-${stamp}.mp4`;
      try {
        const info = await egress.startRoomCompositeEgress(
          meeting.roomName,
          { file: new EncodedFileOutput({ fileType: EncodedFileType.MP4, filepath: `/out/${fileName}` }) },
          { layout: "speaker", encodingOptions: EncodingOptionsPreset.H264_720P_30 }
        );
        await prisma.recording.update({
          where: { id: rec.id },
          data: { egressId: info.egressId, fileName, status: statusOf(info.status) || "STARTING" },
        });
        await setSign(meeting);
        return { recording: { id: rec.id, status: "STARTING" } };
      } catch (error) {
        const message = String(error?.message || error);
        await prisma.recording.update({ where: { id: rec.id }, data: { status: "FAILED", error: message.slice(0, 500), endedAt: new Date() } });
        console.error("Recording start failed:", message);
        return { error: "Recording could not start – the recording service is not running. Please tell the TCT team.", status: 503 };
      }
    } finally {
      starting.delete(meeting.id);
    }
  }

  async function stop(meeting) {
    const active = await prisma.recording.findMany({ where: { meetingId: meeting.id, status: { in: ACTIVE } } });
    for (const rec of active) {
      // Stopped before the recorder really started (it takes a few seconds): nothing was recorded – not a failure.
      if (rec.status === "STARTING") {
        await prisma.recording.update({ where: { id: rec.id }, data: { status: "CANCELLED", endedAt: new Date() } });
      }
      try {
        if (rec.egressId) await egress.stopEgress(rec.egressId);
      } catch (error) {
        // already ended: the webhook brings the final state
        console.warn("Recording stop:", String(error?.message || error));
      }
    }
    await setSign(meeting);
    return active.length;
  }

  async function hostMeeting(req, res) {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) {
      res.status(403).json({ message: "Only the tutor can record." });
      return null;
    }
    return meeting;
  }

  app.get("/api/meetings/:id/recording", auth, async (req, res) => {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting) return res.status(404).json({ message: "Meeting not found." });
    // 2026-12-13: only people of this class (host, admitted students, its observers, admins) see its recording state.
    if (!(await canSeeMeeting(prisma, req.user, meeting))) return res.status(403).json({ message: "You are not in this class." });
    const active = await prisma.recording.count({ where: { meetingId: meeting.id, status: { in: ACTIVE } } });
    res.json({ mode: meeting.recordingMode, active: active > 0 });
  });

  app.post("/api/meetings/:id/recording/start", auth, async (req, res) => {
    try {
      const meeting = await hostMeeting(req, res);
      if (!meeting) return;
      if (meeting.recordingMode !== "tutor") {
        return res.status(403).json({
          message: meeting.recordingMode === "auto" ? "Every class is recorded automatically." : "Recording is switched off.",
        });
      }
      const result = await start(meeting, { auto: false, userId: req.user.id });
      if (result.error) return res.status(result.status).json({ message: result.error });
      res.json(result.recording);
    } catch (error) {
      console.error("Recording start error:", error);
      res.status(500).json({ message: "Recording could not start." });
    }
  });

  app.post("/api/meetings/:id/recording/stop", auth, async (req, res) => {
    try {
      const meeting = await hostMeeting(req, res);
      if (!meeting) return;
      if (meeting.recordingMode === "auto") return res.status(403).json({ message: "Automatic recordings cannot be stopped." });
      const stopped = await stop(meeting);
      res.json({ stopped });
    } catch (error) {
      console.error("Recording stop error:", error);
      res.status(500).json({ message: "Recording could not stop." });
    }
  });

  // ---- LiveKit webhook: egress progress, automatic start ----
  async function onEvent(event) {
    const info = event.egressInfo;
    if (info?.egressId && event.event?.startsWith("egress_")) {
      const rec = await prisma.recording.findUnique({ where: { egressId: info.egressId }, include: { meeting: true } });
      if (!rec) return;
      const status = statusOf(info.status);
      if (!status) return;
      if (rec.status === "CANCELLED") return; // stopped before it started (see stop)
      const data = { status };
      if (status === "ENDED" || status === "FAILED") {
        data.endedAt = new Date();
        const file = info.fileResults?.[0] || info.file;
        if (file) {
          if (file.filename) data.fileName = path.basename(String(file.filename));
          if (file.size !== undefined) data.size = BigInt(file.size);
          if (file.duration !== undefined) data.durationSec = Math.round(Number(file.duration) / 1e9);
        }
        if (info.error) data.error = String(info.error).slice(0, 500);
      }
      await prisma.recording.update({ where: { id: rec.id }, data });
      await setSign(rec.meeting);
      return;
    }
    if (event.event === "participant_joined" && event.room?.name && !event.participant?.permission?.hidden) {
      const meeting = await prisma.meeting.findUnique({ where: { roomName: event.room.name } });
      if (!meeting || meeting.recordingMode !== "auto") return;
      const live = await rooms.listParticipants(meeting.roomName).catch(() => []);
      const visible = live.filter((p) => !p.permission?.hidden).map((p) => p.identity);
      const hasActive = (await prisma.recording.count({ where: { meetingId: meeting.id, status: { in: ACTIVE } } })) > 0;
      if (shouldAutoStart({ mode: meeting.recordingMode, hostId: meeting.hostId, visibleIdentities: visible, hasActive })) {
        await start(meeting, { auto: true });
      } else if (hasActive) {
        await setSign(meeting); // a late joiner sees the sign (metadata is already there; refresh is cheap)
      }
    }
  }

  // ---- playback ----
  app.post("/api/lms/recording-link", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const rec = await prisma.recording.findUnique({ where: { id: String(req.body?.recordingId || "") }, include: { meeting: true } });
    const classId = String(req.body?.scheduleDetailsId || "").trim().toLowerCase();
    if (!rec || rec.meeting.lmsScheduleDetailsId !== classId) return res.status(404).json({ message: "Recording not found." });
    if (rec.status !== "ENDED" || !rec.fileName) return res.status(409).json({ message: "This recording is not ready." });
    const t = jwt.sign({ kind: "recording", rec: rec.id }, jwtSecret, { expiresIn: `${LINK_HOURS}h` });
    res.json({ url: `${clientUrl}/api/recordings/${rec.id}/file?t=${encodeURIComponent(t)}`, expiresInHours: LINK_HOURS });
  });

  app.get("/api/recordings/:id/file", async (req, res) => {
    let claims;
    try {
      claims = jwt.verify(String(req.query.t || ""), jwtSecret);
    } catch {
      return res.status(401).json({ message: "This link has expired. Open the recording from the LMS again." });
    }
    if (claims?.kind !== "recording" || claims.rec !== req.params.id) return res.status(403).json({ message: "Wrong link." });
    const rec = await prisma.recording.findUnique({ where: { id: req.params.id } });
    if (!rec || rec.status !== "ENDED" || !rec.fileName) return res.status(404).json({ message: "Recording not found." });
    const file = path.join(dir, path.basename(rec.fileName));
    if (!fs.existsSync(file)) return res.status(404).json({ message: "The recording file is missing." });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(file, { headers: { "Content-Type": "video/mp4" } }); // supports seeking (Range)
  });

  // ---- keep RECORDING_KEEP_DAYS days ----
  async function cleanup() {
    const before = new Date(Date.now() - keepDays * 24 * 60 * 60 * 1000);
    const old = await prisma.recording.findMany({ where: { status: { in: ["ENDED", "FAILED"] }, endedAt: { lt: before } } });
    for (const rec of old) {
      if (rec.fileName) await fs.promises.unlink(path.join(dir, path.basename(rec.fileName))).catch(() => {});
      // the recorder also leaves a small information file per recording (<egress id>.json)
      if (rec.egressId) await fs.promises.unlink(path.join(dir, `${path.basename(rec.egressId)}.json`)).catch(() => {});
      await prisma.recording.update({ where: { id: rec.id }, data: { status: "DELETED", deletedAt: new Date() } });
    }
    if (old.length) console.log(`Recordings: ${old.length} older than ${keepDays} days deleted.`);
  }
  setTimeout(() => cleanup().catch((e) => console.error("Recording cleanup:", e)), 60_000).unref?.();
  setInterval(() => cleanup().catch((e) => console.error("Recording cleanup:", e)), 60 * 60 * 1000).unref?.();

  return { onEvent, stop, activeCount: () => prisma.recording.count({ where: { status: { in: ACTIVE } } }) };
}
