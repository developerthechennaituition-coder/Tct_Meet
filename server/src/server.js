import multer from "multer";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import { randomUUID } from "crypto";
import { PrismaClient } from "@prisma/client";
import { AccessToken } from "livekit-server-sdk";
import { isLmsObserver, lmsGuard, lmsGrantOverrides, registerLmsRoutes, requireLmsKey } from "./lms.js";
import { registerPresenceRoutes } from "./presence.js";
import { registerClassroomRoutes } from "./classroom.js";
import { registerFileRoutes } from "./files.js";
import { registerClassExtras } from "./classextras.js";
import { registerRecording } from "./recording.js";
import { registerCapacity, registerLmsOnly } from "./lmsonly.js";

dotenv.config();

const prisma = new PrismaClient();
const app = express();
const PORT = Number(process.env.PORT || 4000);
const JWT_SECRET = String(process.env.JWT_SECRET || "");

if (
  !JWT_SECRET ||
  ["change-me", "CHANGE_THIS_TO_A_LONG_RANDOM_SECRET"].includes(JWT_SECRET)
) {
  throw new Error("JWT_SECRET must be set to a unique secret in the environment.");
}

const CLIENT_URL = process.env.CLIENT_URL || "http://localhost:8090";
const LIVEKIT_PUBLIC_URL =
  process.env.LIVEKIT_PUBLIC_URL ||
  process.env.PUBLIC_LIVEKIT_URL ||
  process.env.LIVEKIT_URL ||
  "ws://localhost:7880";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const UPLOAD_DIR = path.resolve(__dirname, "../uploads");
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).slice(0, 20);
    cb(null, `${randomUUID()}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: 25 * 1024 * 1024,
  },
});

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "2mb" }));
// TCT LMS class accounts: no creating meetings, inviting or listing users (see lms.js).
app.use(lmsGuard(JWT_SECRET));
// LMS-only mode (LMS_ONLY_MODE=true): no Register / guest links / own meetings; see lmsonly.js. Off by default.
registerLmsOnly(app, {
  prisma,
  readRole: (req) => {
    const h = req.headers.authorization || "";
    if (!h.startsWith("Bearer ")) return null;
    try {
      return jwt.verify(h.slice(7), JWT_SECRET).role || null;
    } catch {
      return null;
    }
  },
});

function sign(user) {
  return jwt.sign(
    {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    },
    JWT_SECRET,
    { expiresIn: "7d" }
  );
}

function auth(req, res, next) {
  const h = req.headers.authorization || "";

  if (!h.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Login required." });
  }

  try {
    req.user = jwt.verify(h.slice(7), JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({
      message: "Session expired. Please login again.",
    });
  }
}

function admin(req, res, next) {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  next();
}

function cleanEmail(v) {
  return String(v || "").trim().toLowerCase();
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "TCT Meet" });
});

app.post("/api/auth/register", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");

    if (!name || !email || password.length < 6) {
      return res.status(400).json({
        message:
          "Name, email and a password of at least 6 characters are required.",
      });
    }

    const exists = await prisma.user.findUnique({ where: { email } });

    if (exists) {
      return res.status(409).json({
        message: "Email is already registered.",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await prisma.user.create({
      data: { name, email, passwordHash },
    });

    res.json({
      token: sign(user),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Registration failed." });
  }
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const email = cleanEmail(req.body.email);
    const password = String(req.body.password || "");

    const user = await prisma.user.findUnique({ where: { email } });

    if (
      !user ||
      !user.active ||
      !(await bcrypt.compare(password, user.passwordHash))
    ) {
      return res.status(401).json({
        message: "Invalid email or password.",
      });
    }

    res.json({
      token: sign(user),
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
      },
    });
  } catch (e) {
    console.error(e);
    res.status(500).json({ message: "Login failed." });
  }
});

app.get("/api/auth/me", auth, async (req, res) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user.id },
  });

  if (!user || !user.active) {
    return res.status(401).json({ message: "Account unavailable." });
  }

  res.json({
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
  });
});

app.get("/api/meetings", auth, async (req, res) => {
  try {
    const where =
      req.user.role === "ADMIN"
        ? {}
        : {
            OR: [
              { hostId: req.user.id },
              {
                participants: {
                  some: { userId: req.user.id },
                },
              },
            ],
          };

    const meetings = await prisma.meeting.findMany({
      where,
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        title: true,
        roomName: true,
        scheduledAt: true,
        status: true,
        locked: true,
        createdAt: true,
        hostId: true,
        host: {
          select: { name: true },
        },
      },
    });

    res.json(meetings);
  } catch (error) {
    console.error("Failed to load meetings:", error);
    res.status(500).json({
      message: "Unable to load meetings.",
    });
  }
});

app.get("/api/participants", auth, async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: {
        active: true,
        id: { not: req.user.id },
        role: { not: "LMS" }, // TCT LMS class accounts are not offered as participants
      },
      select: {
        id: true,
        name: true,
        email: true,
      },
      orderBy: { name: "asc" },
    });

    res.json(users);
  } catch (error) {
    console.error("Failed to load participants:", error);
    res.status(500).json({
      message: "Unable to load participants.",
    });
  }
});

app.post("/api/meetings", auth, async (req, res) => {
  try {
    const title = String(req.body.title || "").trim();

    if (!title) {
      return res.status(400).json({
        message: "Meeting name is required.",
      });
    }

    if (title.length > 100) {
      return res.status(400).json({
        message: "Meeting name must be 100 characters or fewer.",
      });
    }

    const scheduledAt = req.body.scheduledAt
      ? new Date(req.body.scheduledAt)
      : null;

    if (scheduledAt && Number.isNaN(scheduledAt.getTime())) {
      return res.status(400).json({
        message: "Invalid scheduled date.",
      });
    }

    if (scheduledAt && scheduledAt <= new Date()) {
      return res.status(400).json({
        message: "Scheduled time must be in the future.",
      });
    }

    const participantIds = Array.isArray(req.body.participantIds)
      ? [
          ...new Set(
            req.body.participantIds.filter(
              (id) => typeof id === "string" && id !== req.user.id
            )
          ),
        ]
      : [];

    if (participantIds.length > 0) {
      const validUsers = await prisma.user.findMany({
        where: {
          id: { in: participantIds },
          active: true,
        },
        select: { id: true },
      });

      if (validUsers.length !== participantIds.length) {
        return res.status(400).json({
          message: "One or more selected participants are invalid.",
        });
      }
    }

    const meeting = await prisma.meeting.create({
      data: {
        title,
        roomName: `tct-${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        scheduledAt,
        status: scheduledAt ? "SCHEDULED" : "LIVE",
        hostId: req.user.id,
        participants: {
          create: scheduledAt
            ? participantIds.map((userId) => ({
                user: { connect: { id: userId } },
              }))
            : [],
        },
      },
    });

    res.json({
      ...meeting,
      joinUrl: `${CLIENT_URL}/meet/${meeting.id}`,
    });
  } catch (error) {
    console.error("Create meeting error:", error);
    res.status(500).json({
      message: "Unable to create meeting.",
    });
  }
});

app.get("/api/meetings/:id", auth, async (req, res) => {
  try {
    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
      include: {
        host: {
          select: { id: true, name: true },
        },
      },
    });

    if (!meeting) {
      return res.status(404).json({
        message: "Meeting not found.",
      });
    }

    if (meeting.scheduledAt) {
      const isHost = meeting.hostId === req.user.id;
      const isAdmin = req.user.role === "ADMIN";

      const participant = await prisma.meetingParticipant.findUnique({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId: req.user.id,
          },
        },
      });

      if (!isHost && !isAdmin && !participant) {
        return res.status(403).json({
          message: "You are not invited to this scheduled meeting.",
        });
      }
    }

    res.json({
      id: meeting.id,
      title: meeting.title,
      roomName: meeting.roomName,
      scheduledAt: meeting.scheduledAt,
      status: meeting.status,
      locked: meeting.locked,
      hostId: meeting.hostId,
      hostName: meeting.host.name,
    });
  } catch (error) {
    console.error("Load meeting details error:", error);
    res.status(500).json({
      message: "Unable to load meeting details.",
    });
  }
});

// Public meeting details for guests who have not logged in
app.get("/api/meetings/:id/guest-info", async (req, res) => {
  try {
    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
      include: {
        host: {
          select: { name: true },
        },
      },
    });

    if (!meeting) {
      return res.status(404).json({
        message: "Meeting not found.",
      });
    }

    if (meeting.status === "ENDED") {
      return res.status(410).json({
        message: "This meeting has ended.",
      });
    }

    res.json({
      id: meeting.id,
      title: meeting.title,
      scheduledAt: meeting.scheduledAt,
      status: meeting.status,
      locked: meeting.locked,
      hostName: meeting.host.name,
    });
  } catch (error) {
    console.error("Guest meeting info error:", error);
    res.status(500).json({
      message: "Unable to load meeting information.",
    });
  }
});

app.post("/api/meetings/:id/request-join", auth, async (req, res) => {
  const meeting = await prisma.meeting.findUnique({
    where: { id: req.params.id },
  });

  if (!meeting) {
    return res.status(404).json({ message: "Meeting not found." });
  }

  if (meeting.status === "ENDED") {
    return res.status(410).json({ message: "This meeting has ended." });
  }

  // TCT LMS staff observers (hidden) may watch a locked class, as in /join.
  if (meeting.locked && meeting.hostId !== req.user.id && !isLmsObserver(req.user, meeting)) {
    return res.status(423).json({
      message: "The host has locked this meeting.",
    });
  }

  if (
    meeting.hostId === req.user.id ||
    req.user.role === "ADMIN"
  ) {
    return res.json({ status: "APPROVED" });
  }

  // TCT LMS class accounts: the LMS already decided (admitted, waiting, or removed by the tutor) in /api/lms/session.
  // Keep that decision – resetting it to PENDING would send every student to the waiting room (fixed 2026-12-12).
  if (req.user.role === "LMS" && req.user.lmsMeetingId === meeting.id) {
    const decided = await prisma.joinRequest.findUnique({
      where: { meetingId_userId: { meetingId: meeting.id, userId: req.user.id } },
    });
    if (decided) return res.json({ status: decided.status });
  }

  if (meeting.scheduledAt) {
    const participant = await prisma.meetingParticipant.findUnique({
      where: {
        meetingId_userId: {
          meetingId: meeting.id,
          userId: req.user.id,
        },
      },
    });

    if (!participant) {
      return res.status(403).json({
        message: "You are not invited to this scheduled meeting.",
      });
    }

    // Removed by the host during the meeting (classroom.js): stays out until the host lets them back in.
    const removed = await prisma.joinRequest.findFirst({
      where: { meetingId: meeting.id, userId: req.user.id, status: "REJECTED" },
    });
    if (removed) return res.json({ status: "REJECTED" });

    return res.json({ status: "APPROVED", invited: true });
  }

  // 2026-12-13 open link: a signed-in TCT Meet user who opens the link goes straight in (no host approval).
  // Guests (no account) still wait for the host; TCT LMS class sessions keep the LMS decision above.
  // Someone the host removed (REJECTED) stays out until the host lets them back in.
  if (req.user.role !== "LMS") {
    const existing = await prisma.joinRequest.findUnique({
      where: { meetingId_userId: { meetingId: meeting.id, userId: req.user.id } },
    });
    if (existing?.status === "REJECTED") return res.json({ status: "REJECTED" });
    const admitted = existing
      ? await prisma.joinRequest.update({ where: { id: existing.id }, data: { status: "APPROVED" } })
      : await prisma.joinRequest.create({
          data: { meetingId: meeting.id, userId: req.user.id, status: "APPROVED" },
        });
    return res.json({ status: admitted.status });
  }

  const request = await prisma.joinRequest.upsert({
    where: {
      meetingId_userId: {
        meetingId: meeting.id,
        userId: req.user.id,
      },
    },
    update: { status: "PENDING" },
    create: {
      meetingId: meeting.id,
      userId: req.user.id,
      status: "PENDING",
    },
  });

  res.json({ status: request.status });
});

// Guest requests to join without creating an account
app.post("/api/meetings/:id/guest-request", async (req, res) => {
  try {
    const name = String(req.body.name || "").trim();

    if (!name) {
      return res.status(400).json({ message: "Name is required." });
    }

    if (name.length > 80) {
      return res.status(400).json({
        message: "Name must be 80 characters or less.",
      });
    }

    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
    });

    if (!meeting) {
      return res.status(404).json({ message: "Meeting not found." });
    }

    if (meeting.status === "ENDED") {
      return res.status(410).json({
        message: "This meeting has ended.",
      });
    }

    if (meeting.locked) {
      return res.status(423).json({
        message: "The host has locked this meeting.",
      });
    }

    const guestToken = `guest-${randomUUID()}`;

    const request = await prisma.guestJoinRequest.create({
      data: {
        meetingId: meeting.id,
        name,
        guestToken,
        status: "PENDING",
      },
    });

    res.json({
      requestId: request.id,
      guestToken,
      status: request.status,
    });
  } catch (error) {
    console.error("Guest request error:", error);
    res.status(500).json({
      message: "Unable to request access.",
    });
  }
});

// Guest checks whether the host has approved the request
app.get("/api/meetings/:id/guest-status", async (req, res) => {
  try {
    const guestToken = String(req.query.guestToken || "").trim();

    if (!guestToken) {
      return res.status(400).json({
        message: "Guest token is required.",
      });
    }

    const request = await prisma.guestJoinRequest.findFirst({
      where: {
        meetingId: req.params.id,
        guestToken,
      },
      select: {
        id: true,
        name: true,
        status: true,
      },
    });

    if (!request) {
      return res.status(404).json({
        message: "Guest request not found.",
      });
    }

    res.json({
      requestId: request.id,
      name: request.name,
      status: request.status,
    });
  } catch (error) {
    console.error("Guest status error:", error);
    res.status(500).json({
      message: "Unable to check guest status.",
    });
  }
});

// Approved guest receives a LiveKit token
app.post("/api/meetings/:id/guest-join", async (req, res) => {
  try {
    const guestToken = String(req.body.guestToken || "").trim();

    if (!guestToken) {
      return res.status(400).json({
        message: "Guest token is required.",
      });
    }

    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
    });

    if (!meeting) {
      return res.status(404).json({
        message: "Meeting not found.",
      });
    }

    if (meeting.status === "ENDED") {
      return res.status(410).json({
        message: "This meeting has ended.",
      });
    }

    if (
  meeting.status === "SCHEDULED" &&
  meeting.scheduledAt &&
  new Date() < meeting.scheduledAt
) {
  return res.status(403).json({
    message: "This meeting has not started yet.",
    waiting: true,
  });
}


    if (meeting.locked) {
      return res.status(423).json({
        message: "The host has locked this meeting.",
      });
    }

    const request = await prisma.guestJoinRequest.findFirst({
      where: {
        meetingId: meeting.id,
        guestToken,
      },
    });

    if (!request) {
      return res.status(404).json({
        message: "Guest request not found.",
      });
    }

    if (request.status !== "APPROVED") {
      return res.status(403).json({
        message: "Waiting for host approval.",
        waiting: true,
        status: request.status,
      });
    }

    const at = new AccessToken(
      process.env.LIVEKIT_API_KEY,
      process.env.LIVEKIT_API_SECRET,
      {
        identity: guestToken,
        name: request.name,
        ttl: "2h",
      }
    );

    at.addGrant({
      roomJoin: true,
      room: meeting.roomName,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const token = await at.toJwt();

    res.json({
      token,
      serverUrl: LIVEKIT_PUBLIC_URL,
      meeting: {
        id: meeting.id,
        title: meeting.title,
        hostId: meeting.hostId,
        isHost: false,
        guestName: request.name,
      },
    });
  } catch (error) {
    console.error("Guest join error:", error);
    res.status(500).json({
      message: "Unable to join the meeting.",
    });
  }
});

async function issueLiveKitToken(user, meeting) {
  const at = new AccessToken(
    process.env.LIVEKIT_API_KEY,
    process.env.LIVEKIT_API_SECRET,
    {
      identity: user.id,
      name: user.name,
      ttl: "2h",
    }
  );

  at.addGrant({
    roomJoin: true,
    room: meeting.roomName,
    canPublish: true,
    canSubscribe: true,
    canPublishData: true,
    // TCT LMS staff observers join hidden and silent (see lms.js).
    ...lmsGrantOverrides(user, meeting),
  });

  return at.toJwt();
}

app.post("/api/meetings/:id/join", auth, async (req, res) => {
  try {
    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
    });

    if (!meeting) {
      return res.status(404).json({ message: "Meeting not found." });
    }

    if (meeting.status === "ENDED") {
      return res.status(410).json({
        message: "This meeting has ended.",
      });
    }

    // 2026-12-13: an LMS class session opens only the class the LMS opened it for (each Join click gives a new one),
    // so a tutor changed off a class cannot get back in with a session from another class.
    if (req.user.role === "LMS" && meeting.lmsScheduleDetailsId && req.user.lmsMeetingId !== meeting.id) {
      return res.status(403).json({ message: "Please open this class from the TCT LMS." });
    }

    const isHost = meeting.hostId === req.user.id;
    const isAdmin = req.user.role === "ADMIN";
    let isInvited = false;

    if (meeting.scheduledAt && !isHost && !isAdmin) {
      const participant = await prisma.meetingParticipant.findUnique({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId: req.user.id,
          },
        },
      });

      isInvited = Boolean(participant);

      // Removed by the host during the meeting (classroom.js).
      if (isInvited) {
        const removed = await prisma.joinRequest.findFirst({
          where: { meetingId: meeting.id, userId: req.user.id, status: "REJECTED" },
        });
        if (removed) {
          return res.status(403).json({ message: "The host removed you from this meeting." });
        }
      }

      if (!isInvited) {
        return res.status(403).json({
          message: "You are not invited to this scheduled meeting.",
        });
      }
    }

    // TCT LMS staff observers (hidden) may watch a locked class.
    if (meeting.locked && !isHost && !isAdmin && !isLmsObserver(req.user, meeting)) {
      return res.status(423).json({
        message: "The host has locked this meeting.",
      });
    }

    if (!isHost && !isAdmin && !isInvited) {
      const jr = await prisma.joinRequest.findUnique({
        where: {
          meetingId_userId: {
            meetingId: meeting.id,
            userId: req.user.id,
          },
        },
      });

      if (!jr || jr.status !== "APPROVED") {
        return res.status(403).json({
          message: "Waiting for host approval.",
          waiting: true,
        });
      }
    }

    if (
      meeting.scheduledAt &&
      new Date() < meeting.scheduledAt &&
      !isHost &&
      !isAdmin
    ) {
      return res.status(403).json({
        message: "Meeting has not started yet.",
        waiting: true,
      });
    }

    const token = await issueLiveKitToken(req.user, meeting);

    if (meeting.status === "SCHEDULED" && isHost) {
      await prisma.meeting.update({
        where: { id: meeting.id },
        data: { status: "LIVE" },
      });
    }

    res.json({
      token,
      serverUrl: LIVEKIT_PUBLIC_URL,
      meeting: {
        id: meeting.id,
        title: meeting.title,
        hostId: meeting.hostId,
        isHost,
        // TCT LMS staff observer: joins hidden, cannot publish (no device check needed).
        observer: isLmsObserver(req.user, meeting),
        lms: Boolean(meeting.lmsScheduleDetailsId),
        recordingMode: meeting.recordingMode || "off",
      },
    });
  } catch (error) {
    console.error("Join meeting error:", error);
    res.status(500).json({
      message: "Unable to join the meeting.",
    });
  }
});

app.get("/api/meetings/:id/join-status", auth, async (req, res) => {
  const jr = await prisma.joinRequest.findUnique({
    where: {
      meetingId_userId: {
        meetingId: req.params.id,
        userId: req.user.id,
      },
    },
  });

  res.json({ status: jr?.status || "PENDING" });
});

app.get("/api/meetings/:id/requests", auth, async (req, res) => {
  try {
    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
    });

    if (!meeting || meeting.hostId !== req.user.id) {
      return res.status(403).json({
        message: "Host access required.",
      });
    }

    const [userRequests, guestRequests] = await Promise.all([
      prisma.joinRequest.findMany({
        where: {
          meetingId: meeting.id,
          status: "PENDING",
        },
        include: {
          user: {
            select: { id: true, name: true, email: true },
          },
        },
        orderBy: { createdAt: "asc" },
      }),

      prisma.guestJoinRequest.findMany({
        where: {
          meetingId: meeting.id,
          status: "PENDING",
        },
        orderBy: { createdAt: "asc" },
      }),
    ]);

    const requests = [
      ...userRequests.map((r) => ({
        id: r.id,
        type: "USER",
        name: r.user?.name || "Registered user",
        email: r.user?.email || "",
        status: r.status,
        createdAt: r.createdAt,
      })),

      ...guestRequests.map((r) => ({
        id: r.id,
        type: "GUEST",
        name: r.name,
        email: "",
        status: r.status,
        createdAt: r.createdAt,
      })),
    ].sort(
      (a, b) =>
        new Date(a.createdAt).getTime() -
        new Date(b.createdAt).getTime()
    );

    res.json(requests);
  } catch (error) {
    console.error("Load meeting requests error:", error);
    res.status(500).json({
      message: "Unable to load meeting requests.",
    });
  }
});

app.post("/api/meetings/:id/requests/:requestId", auth, async (req, res) => {
  try {
    const meeting = await prisma.meeting.findUnique({
      where: { id: req.params.id },
    });

    if (!meeting || meeting.hostId !== req.user.id) {
      return res.status(403).json({
        message: "Host access required.",
      });
    }

    const status =
      req.body.status === "APPROVED" ? "APPROVED" : "REJECTED";

    const userRequest = await prisma.joinRequest.findFirst({
      where: {
        id: req.params.requestId,
        meetingId: meeting.id,
      },
    });

    if (userRequest) {
      const updated = await prisma.joinRequest.update({
        where: { id: userRequest.id },
        data: { status },
      });

      return res.json({
        type: "USER",
        request: updated,
      });
    }

    const guestRequest = await prisma.guestJoinRequest.findUnique({
      where: { id: req.params.requestId },
    });

    if (guestRequest && guestRequest.meetingId === meeting.id) {
      const updated = await prisma.guestJoinRequest.update({
        where: { id: req.params.requestId },
        data: { status },
      });

      return res.json({
        type: "GUEST",
        request: updated,
      });
    }

    return res.status(404).json({
      message: "Join request not found.",
    });
  } catch (error) {
    console.error("Update join request error:", error);
    res.status(500).json({
      message: "Unable to update join request.",
    });
  }
});

app.post("/api/meetings/:id/moderate", auth, async (req, res) => {
  const meeting = await prisma.meeting.findUnique({
    where: { id: req.params.id },
  });

  if (!meeting || meeting.hostId !== req.user.id) {
    return res.status(403).json({
      message: "Host access required.",
    });
  }

  const action = String(req.body.action || "");

  if (action === "lock-room" || action === "unlock-room") {
    const locked = action === "lock-room";

    const updated = await prisma.meeting.update({
      where: { id: meeting.id },
      data: { locked },
    });

    return res.json({ locked: updated.locked });
  }

  // Tutor controls on people (mute, camera off, stop screen share, remove, mute all, allow back): classroom.js.
  try {
    const [status, body] = await classroom.moderate(meeting, action, req.body.identity);
    return res.status(status).json(body);
  } catch (error) {
    console.error("Moderation error:", error);
    return res.status(500).json({ message: "That did not work. Please try again." });
  }
});

app.post("/api/meetings/:id/end", auth, async (req, res) => {
  const meeting = await prisma.meeting.findUnique({
    where: { id: req.params.id },
  });

  if (!meeting || meeting.hostId !== req.user.id) {
    return res.status(403).json({
      message: "Host access required.",
    });
  }

  await prisma.meeting.update({
    where: { id: meeting.id },
    data: { status: "ENDED" },
  });

  res.json({ ok: true });
});

// ============================================
// ADMIN ROUTES
// ============================================

app.get("/api/admin/stats", auth, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  try {
    const [users, meetings, liveMeetings] = await Promise.all([
      prisma.user.count(),
      prisma.meeting.count(),
      prisma.meeting.count({
        where: { status: "LIVE" },
      }),
    ]);

    res.json({ users, meetings, liveMeetings });
  } catch (error) {
    console.error("Admin stats error:", error);
    res.status(500).json({ message: "Unable to load admin stats." });
  }
});

app.get("/api/admin/users", auth, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  try {
    const users = await prisma.user.findMany({
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
    });

    res.json(users);
  } catch (error) {
    console.error("Admin users error:", error);
    res.status(500).json({ message: "Unable to load users." });
  }
});

app.patch("/api/admin/users/:id", auth, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  try {
    const data = {};

    if (req.body.name !== undefined) {
      data.name = String(req.body.name).trim();
    }

    if (req.body.role !== undefined) {
      if (!["USER", "ADMIN"].includes(req.body.role)) {
        return res.status(400).json({ message: "Invalid role." });
      }

      data.role = req.body.role;
    }

    const user = await prisma.user.update({
      where: { id: req.params.id },
      data,
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
      },
    });

    res.json(user);
  } catch (error) {
    console.error("Admin update user error:", error);
    res.status(500).json({ message: "Unable to update user." });
  }
});

app.delete("/api/admin/users/:id", auth, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  if (req.params.id === req.user.id) {
    return res.status(400).json({
      message: "You cannot delete your own account.",
    });
  }

  try {
    await prisma.user.delete({
      where: { id: req.params.id },
    });

    res.json({ ok: true });
  } catch (error) {
    console.error("Admin delete user error:", error);
    res.status(500).json({ message: "Unable to delete user." });
  }
});

app.get("/api/admin/meetings", auth, async (req, res) => {
  if (req.user.role !== "ADMIN") {
    return res.status(403).json({ message: "Admin access required." });
  }

  try {
    const meetings = await prisma.meeting.findMany({
      include: {
        host: {
          select: {
            id: true,
            name: true,
            email: true,
          },
        },
      },
      orderBy: { createdAt: "desc" },
    });

    res.json(meetings);
  } catch (error) {
    console.error("Admin meetings error:", error);
    res.status(500).json({ message: "Unable to load meetings." });
  }
});

// ============================================
// SEND MEETING INVITATION EMAIL
// ============================================

app.post("/api/invite", auth, async (req, res) => {
  try {
    const { meetingId, email } = req.body;

    if (!meetingId || !email) {
      return res.status(400).json({
        message: "Meeting ID and email are required.",
      });
    }

    const meeting = await prisma.meeting.findUnique({
      where: { id: meetingId },
    });

    if (!meeting) {
      return res.status(404).json({ message: "Meeting not found." });
    }

    if (meeting.hostId !== req.user.id) {
      return res.status(403).json({
        message: "Only the meeting host can send invitations.",
      });
    }

    const meetingUrl =
      `${process.env.APP_URL || "http://localhost:3000"}/meet/${meeting.id}`;

    const scheduledTime = meeting.scheduledAt
      ? new Date(meeting.scheduledAt).toLocaleString("en-IN", {
          dateStyle: "medium",
          timeStyle: "short",
        })
      : "Join at the time arranged by your host";

    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: String(process.env.SMTP_SECURE) === "true",
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
      },
    });

    await transporter.sendMail({
      from: process.env.SMTP_FROM || process.env.SMTP_USER,
      to: email,
      subject: `Meeting invitation: ${meeting.title}`,
      text: [
        `You are invited to "${meeting.title}" on TCT Meet.`,
        "",
        `Meeting time: ${scheduledTime}`,
        "",
        "You do not need to create an account to request access.",
        "Open the meeting link, enter your name, and request to join.",
        "The host must approve your request before you can enter.",
        "",
        `Join meeting: ${meetingUrl}`,
      ].join("\n"),
      html: `
        <h2>You're invited to TCT Meet</h2>
        <p>You have been invited to join <strong>${meeting.title}</strong>.</p>
        <p><strong>Meeting time:</strong> ${scheduledTime}</p>
        <p>You do not need to create an account.</p>
        <ol>
          <li>Open the meeting link.</li>
          <li>Enter your name.</li>
          <li>Request to join.</li>
          <li>Wait for the host to approve your request.</li>
        </ol>
        <p>
          <a href="${meetingUrl}">Join meeting</a>
        </p>
      `,
    });

    res.json({ ok: true, message: "Invitation sent successfully." });
  } catch (error) {
    console.error("Send invitation error:", error);
    res.status(500).json({
      message: "Unable to send invitation. Check your SMTP configuration.",
    });
  }
});

// ============================================
// MEETING FILE UPLOAD / DOWNLOAD / LIST
// ============================================

// Class files: routes in files.js (access checks, allowed file types, files of earlier classes of the course).

// TCT LMS link: /api/lms/session (LMS server, X-Lms-Key) and /api/lms/enter (browser one-time code).
registerLmsRoutes(app, { prisma, jwtSecret: JWT_SECRET, clientUrl: CLIENT_URL });
// Class recording (mode from the TCT LMS Super Admin switch) – needs the egress service; see recording.js.
const recording = registerRecording(app, { prisma, auth, requireLmsKey, jwtSecret: JWT_SECRET, clientUrl: CLIENT_URL });
// Class attendance: LiveKit webhook + /api/lms/presence for the TCT LMS (+ recording events).
registerPresenceRoutes(app, { prisma, requireLmsKey, onEvent: [recording.onEvent] });
// Chat history, polls / quizzes, tutor ↔ staff messages, class summary for the LMS.
registerClassExtras(app, { prisma, auth, requireLmsKey });
// Live rooms / people / recordings / server load for the LMS.
registerCapacity(app, { requireLmsKey, recordingsActive: recording.activeCount });
// Shared whiteboard storage + host controls (mute, camera off, stop sharing, remove, mute all).
const classroom = registerClassroomRoutes(app, { prisma, auth });
// Class files (worksheets, notes, homework photos) – replaces the old open file routes.
registerFileRoutes(app, { prisma, auth, uploadDir: UPLOAD_DIR, requireLmsKey, jwtSecret: JWT_SECRET, clientUrl: CLIENT_URL });

// ============================================
// SERVER STARTUP
// ============================================



const server = app.listen(PORT, "0.0.0.0", async () => {
  console.log(`TCT Meet API listening on port ${PORT}`);

  try {
    const userCount = await prisma.user.count();
    console.log(`Database connected. Users: ${userCount}`);
  } catch (error) {
    console.error("Database connection check failed:", error);
  }
});

async function shutdown() {
  console.log("Shutting down TCT Meet API...");

  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);