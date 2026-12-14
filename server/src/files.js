// Class files (2026-12-12): worksheets, notes, homework photos shared in the class room.
//
//   GET    /api/meetings/:id/files                     everyone allowed in the meeting
//          -> this class's files, then files of earlier classes of the same TCT LMS course (fromEarlierClass: true)
//   POST   /api/meetings/:id/files   (multipart "file") tutor and students; not hidden observers; max 25 MB, documents/pictures/audio only
//   GET    /api/meetings/:id/files/:fileId/download    everyone allowed in the meeting (also files of earlier classes of the course)
//   DELETE /api/meetings/:id/files/:fileId             the host, or the person who shared it (in this class)
//
// After an upload or delete the room is told (data topic "tct-files") so open file lists refresh.
// Replaces the older routes in server.js, which let any signed-in user list or download any meeting's files.

import fs from "fs";
import path from "path";
import multer from "multer";
import { randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import { DataPacket_Kind, RoomServiceClient } from "livekit-server-sdk";
import { canSeeMeeting } from "./classroom.js";
import { isLmsObserver } from "./lms.js";
import { livekitHttpUrl } from "./presence.js";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES_PER_CLASS = 100;
export const ALLOWED_EXTENSIONS = [
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx", ".txt", ".csv", ".rtf", ".odt", ".ods", ".odp",
  ".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".heif",
  ".mp3", ".m4a", ".wav", ".ogg",
];

/** A readable, safe file name (multer hands over UTF-8 names as latin1 text). */
export function cleanFileName(raw) {
  let name = String(raw || "");
  try {
    const decoded = Buffer.from(name, "latin1").toString("utf8");
    if (!decoded.includes("�")) name = decoded;
  } catch {
    // keep as given
  }
  name = name.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, " ").replace(/\s+/g, " ").trim();
  if (!name || name === "." || name === "..") name = "file";
  if (name.length > 150) {
    const ext = path.extname(name).slice(0, 10);
    name = name.slice(0, 150 - ext.length) + ext;
  }
  return name;
}

export function allowedFile(name) {
  return ALLOWED_EXTENSIONS.includes(path.extname(String(name || "")).toLowerCase());
}

export function registerFileRoutes(app, { prisma, auth, uploadDir, requireLmsKey, jwtSecret, clientUrl }) {
  fs.mkdirSync(uploadDir, { recursive: true });
  const rooms = new RoomServiceClient(livekitHttpUrl(), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, uploadDir),
      filename: (_req, file, cb) => cb(null, `${randomUUID()}${path.extname(cleanFileName(file.originalname)).toLowerCase().slice(0, 10)}`),
    }),
    limits: { fileSize: MAX_FILE_BYTES, files: 1 },
    fileFilter: (_req, file, cb) => cb(null, allowedFile(cleanFileName(file.originalname))),
  });

  async function tellRoom(meeting, payload) {
    try {
      await rooms.sendData(meeting.roomName, new TextEncoder().encode(JSON.stringify(payload)), DataPacket_Kind.RELIABLE, {
        topic: "tct-files",
      });
    } catch {
      // nobody in the room
    }
  }

  async function meetingFor(req, res) {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting) {
      res.status(404).json({ message: "Meeting not found." });
      return null;
    }
    if (!(await canSeeMeeting(prisma, req.user, meeting))) {
      res.status(403).json({ message: "You are not in this class." });
      return null;
    }
    return meeting;
  }

  function view(file, meeting, current) {
    return {
      id: file.id,
      name: file.originalName,
      size: file.size,
      mimeType: file.mimeType,
      uploadedById: file.uploadedById,
      uploadedByName: file.uploadedByName || "",
      createdAt: file.createdAt,
      fromEarlierClass: meeting.id !== current.id,
      classTitle: meeting.title,
      classDate: meeting.createdAt,
    };
  }

  app.get("/api/meetings/:id/files", auth, async (req, res) => {
    try {
      const meeting = await meetingFor(req, res);
      if (!meeting) return;
      const mine = await prisma.meetingFile.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "desc" } });
      let earlier = [];
      if (meeting.lmsCourseId) {
        const others = await prisma.meeting.findMany({
          where: { lmsCourseId: meeting.lmsCourseId, id: { not: meeting.id } },
          select: { id: true, title: true, createdAt: true },
        });
        const byId = new Map(others.map((m) => [m.id, m]));
        if (others.length) {
          const files = await prisma.meetingFile.findMany({
            where: { meetingId: { in: others.map((m) => m.id) } },
            orderBy: { createdAt: "desc" },
            take: 200,
          });
          earlier = files.map((f) => view(f, byId.get(f.meetingId), meeting));
        }
      }
      res.json([...mine.map((f) => view(f, meeting, meeting)), ...earlier]);
    } catch (error) {
      console.error("List class files error:", error);
      res.status(500).json({ message: "Unable to load the class files." });
    }
  });

  app.post("/api/meetings/:id/files", auth, async (req, res) => {
    try {
      const meeting = await meetingFor(req, res);
      if (!meeting) return;
      if (isLmsObserver(req.user, meeting)) {
        return res.status(403).json({ message: "Observers can view and download files, not share them." });
      }
      // 2026-12-13: a closed class takes no new files (its files stay downloadable).
      if (meeting.status === "ENDED") return res.status(410).json({ message: "This class has ended." });
      if ((await prisma.meetingFile.count({ where: { meetingId: meeting.id } })) >= MAX_FILES_PER_CLASS) {
        return res.status(400).json({ message: `A class can have at most ${MAX_FILES_PER_CLASS} files.` });
      }
    } catch (error) {
      console.error("Upload check error:", error);
      return res.status(500).json({ message: "Unable to upload the file." });
    }

    upload.single("file")(req, res, async (err) => {
      try {
        if (err?.code === "LIMIT_FILE_SIZE") {
          return res.status(413).json({ message: `The file is too large (at most ${MAX_FILE_BYTES / 1024 / 1024} MB).` });
        }
        if (err) return res.status(400).json({ message: "The file could not be uploaded." });
        if (!req.file) {
          return res.status(400).json({
            message: "This kind of file cannot be shared. Use PDF, Word, Excel, PowerPoint, text, pictures or audio.",
          });
        }
        const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
        const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true } });
        const name = cleanFileName(req.file.originalname);
        const file = await prisma.meetingFile.create({
          data: {
            meetingId: meeting.id,
            uploadedById: req.user.id,
            uploadedByName: user?.name || req.user.name || null,
            originalName: name,
            storedName: req.file.filename,
            mimeType: String(req.file.mimetype || "application/octet-stream").slice(0, 100),
            size: req.file.size,
          },
        });
        await tellRoom(meeting, { t: "added", id: file.id, name, by: file.uploadedByName || "" });
        res.status(201).json(view(file, meeting, meeting));
      } catch (error) {
        console.error("Upload class file error:", error);
        if (req.file?.path) fs.promises.unlink(req.file.path).catch(() => {});
        res.status(500).json({ message: "Unable to upload the file." });
      }
    });
  });

  async function findFile(meeting, fileId) {
    const file = await prisma.meetingFile.findUnique({ where: { id: fileId }, include: { meeting: true } });
    if (!file) return null;
    if (file.meetingId === meeting.id) return file;
    // a file of an earlier class of the same course
    if (meeting.lmsCourseId && file.meeting?.lmsCourseId === meeting.lmsCourseId) return file;
    return null;
  }

  app.get("/api/meetings/:id/files/:fileId/download", auth, async (req, res) => {
    try {
      const meeting = await meetingFor(req, res);
      if (!meeting) return;
      const file = await findFile(meeting, req.params.fileId);
      if (!file) return res.status(404).json({ message: "File not found." });
      const filePath = path.join(uploadDir, path.basename(file.storedName));
      if (!fs.existsSync(filePath)) return res.status(404).json({ message: "The file is missing from storage." });
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.download(filePath, file.originalName);
    } catch (error) {
      console.error("Download class file error:", error);
      res.status(500).json({ message: "Unable to download the file." });
    }
  });

  // For the TCT LMS class summary: a download link valid 3 hours (the LMS checked who may see the class).
  //   POST /api/lms/file-link {scheduleDetailsId, fileId}  (X-Lms-Key)  →  { url }
  //   GET  /api/files/:fileId/signed?t=…
  if (requireLmsKey && jwtSecret) {
    app.post("/api/lms/file-link", async (req, res) => {
      if (!requireLmsKey(req, res)) return;
      try {
        const classId = String(req.body?.scheduleDetailsId || "").trim().toLowerCase();
        const file = await prisma.meetingFile.findUnique({ where: { id: String(req.body?.fileId || "") }, include: { meeting: true } });
        if (!file || file.meeting?.lmsScheduleDetailsId !== classId) return res.status(404).json({ message: "File not found." });
        const t = jwt.sign({ kind: "file", file: file.id }, jwtSecret, { expiresIn: "3h" });
        res.json({ url: `${clientUrl}/api/files/${file.id}/signed?t=${encodeURIComponent(t)}`, name: file.originalName });
      } catch (error) {
        console.error("LMS file link error:", error);
        res.status(500).json({ message: "Unable to prepare the file." });
      }
    });

    app.get("/api/files/:fileId/signed", async (req, res) => {
      let claims;
      try {
        claims = jwt.verify(String(req.query.t || ""), jwtSecret);
      } catch {
        return res.status(401).json({ message: "This link has expired. Open the file from the LMS again." });
      }
      if (claims?.kind !== "file" || claims.file !== req.params.fileId) return res.status(403).json({ message: "Wrong link." });
      const file = await prisma.meetingFile.findUnique({ where: { id: req.params.fileId } });
      if (!file) return res.status(404).json({ message: "File not found." });
      const filePath = path.join(uploadDir, path.basename(file.storedName));
      if (!fs.existsSync(filePath)) return res.status(404).json({ message: "The file is missing from storage." });
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.download(filePath, file.originalName);
    });
  }

  app.delete("/api/meetings/:id/files/:fileId", auth, async (req, res) => {
    try {
      const meeting = await meetingFor(req, res);
      if (!meeting) return;
      const file = await prisma.meetingFile.findFirst({ where: { id: req.params.fileId, meetingId: meeting.id } });
      if (!file) return res.status(404).json({ message: "File not found in this class." });
      const may = meeting.hostId === req.user.id || req.user.role === "ADMIN" || file.uploadedById === req.user.id;
      if (!may) return res.status(403).json({ message: "Only the tutor or the person who shared it can delete this file." });
      await prisma.meetingFile.delete({ where: { id: file.id } });
      fs.promises.unlink(path.join(uploadDir, path.basename(file.storedName))).catch(() => {});
      await tellRoom(meeting, { t: "deleted", id: file.id });
      res.json({ deleted: true });
    } catch (error) {
      console.error("Delete class file error:", error);
      res.status(500).json({ message: "Unable to delete the file." });
    }
  });
}
