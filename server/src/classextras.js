// Class chat history, polls / quick quizzes, and tutor ↔ staff messages (2026-12-12).
//
// Chat      POST /api/meetings/:id/chat {text}            everyone in the class except hidden observers (also sent live)
//           GET  /api/meetings/:id/chat                   the class's chat so far (late joiners, refresh)
// Polls     POST /api/meetings/:id/polls {question, options[2-6], correctIndex?}   host; correctIndex = quiz
//           POST /api/meetings/:id/polls/:pollId/answer {choice}                  students (once)
//           POST /api/meetings/:id/polls/:pollId/close                            host: results shown to everyone
//           GET  /api/meetings/:id/polls                                          host: counts + who answered what;
//                                                                                 others: own answer, results once closed
//           live updates: data topic "tct-poll"
// Staff     POST /api/meetings/:id/staff-messages {text}  the tutor (host) of a TCT LMS class → TCT staff
//           GET  /api/meetings/:id/staff-messages         the tutor's thread (messages + replies)
//   LMS (X-Lms-Key):
//           POST /api/lms/staff-messages/pending          new messages from class rooms (the LMS raises a class alert)
//           POST /api/lms/staff-messages/ack {ids}        collected
//           POST /api/lms/staff-messages/reply {messageId, text, staffName}   shown to the tutor (data topic "tct-staff")
//           POST /api/lms/class-summary {scheduleDetailsId}                    chat, files, polls, recordings, staff messages
//           POST /api/lms/quiz-results {scheduleDetailsIds}                    quiz answers per LMS user (for reports)

import { DataPacket_Kind, RoomServiceClient } from "livekit-server-sdk";
import { canSeeMeeting } from "./classroom.js";
import { isLmsObserver } from "./lms.js";
import { livekitHttpUrl } from "./presence.js";

export const LIMITS = {
  chatLength: 2000,
  chatPer10s: 20,
  question: 500,
  option: 200,
  minOptions: 2,
  maxOptions: 6,
  staffLength: 1000,
  staffPerMinute: 6,
};

/** Simple per-key rate limit (in memory). */
export function rateLimiter(max, windowMs) {
  const hits = new Map();
  return (key, now = Date.now()) => {
    const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (list.length >= max) {
      hits.set(key, list);
      return false;
    }
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000) hits.clear();
    return true;
  };
}

/** Checks a new poll. Returns { error } or { question, options, correctIndex }. */
export function cleanPoll(body) {
  const question = String(body?.question || "").replace(/\s+/g, " ").trim();
  const options = (Array.isArray(body?.options) ? body.options : [])
    .map((o) => String(o ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!question) return { error: "Type the question." };
  if (question.length > LIMITS.question) return { error: `The question is too long (at most ${LIMITS.question} characters).` };
  if (options.length < LIMITS.minOptions || options.length > LIMITS.maxOptions) {
    return { error: `Give ${LIMITS.minOptions} to ${LIMITS.maxOptions} answers.` };
  }
  if (options.some((o) => o.length > LIMITS.option)) return { error: `An answer is too long (at most ${LIMITS.option} characters).` };
  if (new Set(options.map((o) => o.toLowerCase())).size !== options.length) return { error: "Two answers are the same." };
  let correctIndex = null;
  if (body?.correctIndex !== undefined && body?.correctIndex !== null && body?.correctIndex !== "") {
    correctIndex = Number(body.correctIndex);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) {
      return { error: "Choose which answer is right." };
    }
  }
  return { question, options, correctIndex };
}

/** Results of a poll: count per option. */
export function tally(optionCount, answers) {
  const counts = new Array(optionCount).fill(0);
  for (const a of answers) if (a.choice >= 0 && a.choice < optionCount) counts[a.choice] += 1;
  return counts;
}

export function registerClassExtras(app, { prisma, auth, requireLmsKey }) {
  const rooms = new RoomServiceClient(livekitHttpUrl(), process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
  const chatLimit = rateLimiter(LIMITS.chatPer10s, 10_000);
  const staffLimit = rateLimiter(LIMITS.staffPerMinute, 60_000);

  async function send(meeting, topic, payload, to) {
    try {
      await rooms.sendData(meeting.roomName, new TextEncoder().encode(JSON.stringify(payload)), DataPacket_Kind.RELIABLE, {
        topic,
        ...(to ? { destinationIdentities: to } : {}),
      });
    } catch {
      // nobody in the room
    }
  }

  async function inClass(req, res) {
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

  // 2026-12-13: once the class is closed (LMS close / ended) nothing new is added to it – it stays readable.
  function refuseIfEnded(meeting, res) {
    if (meeting?.status !== "ENDED") return false;
    res.status(410).json({ message: "This class has ended." });
    return true;
  }

  const wrap = (name, fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (error) {
      console.error(`${name} error:`, error);
      if (!res.headersSent) res.status(500).json({ message: "Something went wrong. Please try again." });
    }
  };

  // ---------------- chat ----------------

  app.post("/api/meetings/:id/chat", auth, wrap("Chat save", async (req, res) => {
    const meeting = await inClass(req, res);
    if (!meeting) return;
    if (isLmsObserver(req.user, meeting)) return res.status(403).json({ message: "Observers cannot chat." });
    if (refuseIfEnded(meeting, res)) return;
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ message: "Empty message." });
    if (text.length > LIMITS.chatLength) return res.status(400).json({ message: "The message is too long." });
    if (!chatLimit(req.user.id)) return res.status(429).json({ message: "Too many messages – wait a moment." });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true } });
    const saved = await prisma.chatMessage.create({
      data: { meetingId: meeting.id, userId: req.user.id, name: user?.name || req.user.name || "Participant", text },
    });
    res.status(201).json({ id: saved.id, createdAt: saved.createdAt });
  }));

  app.get("/api/meetings/:id/chat", auth, wrap("Chat load", async (req, res) => {
    const meeting = await inClass(req, res);
    if (!meeting) return;
    const rows = await prisma.chatMessage.findMany({
      where: { meetingId: meeting.id },
      orderBy: { createdAt: "desc" },
      take: 300,
    });
    res.json(rows.reverse().map((m) => ({ id: m.id, userId: m.userId, name: m.name, text: m.text, createdAt: m.createdAt })));
  }));

  // ---------------- polls / quizzes ----------------

  function pollView(poll, { host, userId }) {
    const options = JSON.parse(poll.options);
    const answers = poll.answers || [];
    const mine = answers.find((a) => a.userId === userId);
    const closed = poll.status === "CLOSED";
    const base = {
      id: poll.id,
      question: poll.question,
      options,
      isQuiz: poll.correctIndex !== null,
      status: poll.status,
      createdAt: poll.createdAt,
      closedAt: poll.closedAt,
      answered: answers.length,
      myChoice: mine ? mine.choice : null,
    };
    if (host || closed) {
      base.counts = tally(options.length, answers);
      base.correctIndex = poll.correctIndex;
    }
    if (host) base.answers = answers.map((a) => ({ name: a.name, choice: a.choice }));
    return base;
  }

  app.post("/api/meetings/:id/polls", auth, wrap("Poll create", async (req, res) => {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) return res.status(403).json({ message: "Only the tutor can ask a question." });
    if (refuseIfEnded(meeting, res)) return;
    const poll = cleanPoll(req.body);
    if (poll.error) return res.status(400).json({ message: poll.error });
    // one question at a time: an open one is closed (its results are shown)
    const open = await prisma.poll.findMany({ where: { meetingId: meeting.id, status: "OPEN" }, select: { id: true } });
    if (open.length) {
      await prisma.poll.updateMany({ where: { id: { in: open.map((p) => p.id) } }, data: { status: "CLOSED", closedAt: new Date() } });
      for (const p of open) await send(meeting, "tct-poll", { t: "closed", id: p.id });
    }
    const saved = await prisma.poll.create({
      data: {
        meetingId: meeting.id,
        createdById: req.user.id,
        question: poll.question,
        options: JSON.stringify(poll.options),
        correctIndex: poll.correctIndex,
      },
      include: { answers: true },
    });
    await send(meeting, "tct-poll", { t: "open", id: saved.id });
    res.status(201).json(pollView(saved, { host: true, userId: req.user.id }));
  }));

  app.post("/api/meetings/:id/polls/:pollId/answer", auth, wrap("Poll answer", async (req, res) => {
    const meeting = await inClass(req, res);
    if (!meeting) return;
    if (meeting.hostId === req.user.id) return res.status(400).json({ message: "The tutor does not answer." });
    if (isLmsObserver(req.user, meeting)) return res.status(403).json({ message: "Observers do not answer." });
    if (refuseIfEnded(meeting, res)) return;
    const poll = await prisma.poll.findFirst({ where: { id: req.params.pollId, meetingId: meeting.id } });
    if (!poll) return res.status(404).json({ message: "Question not found." });
    if (poll.status !== "OPEN") return res.status(409).json({ message: "This question is closed." });
    const choice = Number(req.body?.choice);
    const optionCount = JSON.parse(poll.options).length;
    if (!Number.isInteger(choice) || choice < 0 || choice >= optionCount) return res.status(400).json({ message: "Choose an answer." });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true, lmsUserId: true } });
    try {
      await prisma.pollAnswer.create({
        data: { pollId: poll.id, userId: req.user.id, lmsUserId: user?.lmsUserId || null, name: user?.name || "Participant", choice },
      });
    } catch (e) {
      if (e?.code === "P2002") return res.status(409).json({ message: "You have already answered." });
      throw e;
    }
    const count = await prisma.pollAnswer.count({ where: { pollId: poll.id } });
    await send(meeting, "tct-poll", { t: "answer", id: poll.id, answered: count }, [meeting.hostId]);
    res.status(201).json({ saved: true });
  }));

  app.post("/api/meetings/:id/polls/:pollId/close", auth, wrap("Poll close", async (req, res) => {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) return res.status(403).json({ message: "Only the tutor can close a question." });
    const updated = await prisma.poll.updateMany({
      where: { id: req.params.pollId, meetingId: meeting.id, status: "OPEN" },
      data: { status: "CLOSED", closedAt: new Date() },
    });
    if (updated.count) await send(meeting, "tct-poll", { t: "closed", id: req.params.pollId });
    res.json({ closed: true });
  }));

  app.get("/api/meetings/:id/polls", auth, wrap("Poll list", async (req, res) => {
    const meeting = await inClass(req, res);
    if (!meeting) return;
    const host = meeting.hostId === req.user.id;
    const polls = await prisma.poll.findMany({
      where: { meetingId: meeting.id },
      include: { answers: true },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    res.json(polls.map((p) => pollView(p, { host, userId: req.user.id })));
  }));

  // ---------------- tutor ↔ staff ----------------

  app.post("/api/meetings/:id/staff-messages", auth, wrap("Staff message", async (req, res) => {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) return res.status(403).json({ message: "Only the tutor can message the staff." });
    if (!meeting.lmsScheduleDetailsId) return res.status(400).json({ message: "Messages to staff work in TCT LMS classes only." });
    const text = String(req.body?.text || "").trim();
    if (!text) return res.status(400).json({ message: "Type a message." });
    if (text.length > LIMITS.staffLength) return res.status(400).json({ message: "The message is too long." });
    if (!staffLimit(req.user.id)) return res.status(429).json({ message: "Too many messages – wait a minute." });
    const user = await prisma.user.findUnique({ where: { id: req.user.id }, select: { name: true } });
    const saved = await prisma.staffMessage.create({
      data: { meetingId: meeting.id, direction: "IN", userId: req.user.id, name: user?.name || "Tutor", text },
    });
    res.status(201).json({ id: saved.id, createdAt: saved.createdAt });
  }));

  app.get("/api/meetings/:id/staff-messages", auth, wrap("Staff thread", async (req, res) => {
    const meeting = await prisma.meeting.findUnique({ where: { id: req.params.id } });
    if (!meeting || meeting.hostId !== req.user.id) return res.status(403).json({ message: "Only the tutor sees staff messages." });
    const rows = await prisma.staffMessage.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "asc" }, take: 200 });
    res.json(rows.map((m) => ({ id: m.id, direction: m.direction, name: m.name, text: m.text, createdAt: m.createdAt, seen: Boolean(m.deliveredAt) })));
  }));

  app.post("/api/lms/staff-messages/pending", wrap("LMS staff pending", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const rows = await prisma.staffMessage.findMany({
      where: { direction: "IN", deliveredAt: null },
      include: { meeting: { select: { lmsScheduleDetailsId: true } } },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    const userIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))];
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, lmsUserId: true } });
    const lmsOf = new Map(users.map((u) => [u.id, u.lmsUserId]));
    res.json({
      messages: rows
        .filter((r) => r.meeting?.lmsScheduleDetailsId)
        .map((r) => ({
          id: r.id,
          scheduleDetailsId: r.meeting.lmsScheduleDetailsId,
          lmsUserId: lmsOf.get(r.userId) || null,
          name: r.name,
          text: r.text,
          createdAt: r.createdAt.toISOString(),
        })),
    });
  }));

  app.post("/api/lms/staff-messages/ack", wrap("LMS staff ack", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(String).slice(0, 500);
    const done = ids.length
      ? await prisma.staffMessage.updateMany({ where: { id: { in: ids }, direction: "IN", deliveredAt: null }, data: { deliveredAt: new Date() } })
      : { count: 0 };
    res.json({ acknowledged: done.count });
  }));

  app.post("/api/lms/staff-messages/reply", wrap("LMS staff reply", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const text = String(req.body?.text || "").trim().slice(0, LIMITS.staffLength);
    const staffName = String(req.body?.staffName || "TCT staff").trim().slice(0, 100) || "TCT staff";
    if (!text) return res.status(400).json({ message: "Empty reply." });
    const original = await prisma.staffMessage.findUnique({ where: { id: String(req.body?.messageId || "") }, include: { meeting: true } });
    if (!original || original.direction !== "IN") return res.status(404).json({ message: "Message not found." });
    const saved = await prisma.staffMessage.create({
      data: { meetingId: original.meetingId, direction: "OUT", name: staffName, text, replyToId: original.id, deliveredAt: new Date() },
    });
    await send(original.meeting, "tct-staff", { t: "reply", id: saved.id, name: staffName, text }, [original.meeting.hostId]);
    res.json({ sent: true });
  }));

  // ---------------- for the LMS: class summary, quiz results ----------------

  async function lmsMeeting(scheduleDetailsId) {
    const id = String(scheduleDetailsId || "").trim().toLowerCase();
    return id ? prisma.meeting.findUnique({ where: { lmsScheduleDetailsId: id } }) : null;
  }

  app.post("/api/lms/class-summary", wrap("LMS class summary", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const meeting = await lmsMeeting(req.body?.scheduleDetailsId);
    if (!meeting) return res.json({ found: false });
    const [chat, files, polls, recordings, staff] = await Promise.all([
      prisma.chatMessage.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "asc" }, take: 1000 }),
      prisma.meetingFile.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "asc" } }),
      prisma.poll.findMany({ where: { meetingId: meeting.id }, include: { answers: true }, orderBy: { createdAt: "asc" } }),
      prisma.recording.findMany({ where: { meetingId: meeting.id, status: { not: "CANCELLED" } }, orderBy: { startedAt: "asc" } }),
      prisma.staffMessage.findMany({ where: { meetingId: meeting.id }, orderBy: { createdAt: "asc" } }),
    ]);
    res.json({
      found: true,
      meetingId: meeting.id,
      chat: chat.map((m) => ({ name: m.name, text: m.text, at: m.createdAt })),
      files: files.map((f) => ({ id: f.id, name: f.originalName, size: f.size, by: f.uploadedByName, at: f.createdAt })),
      polls: polls.map((p) => {
        const options = JSON.parse(p.options);
        return {
          id: p.id,
          question: p.question,
          options,
          correctIndex: p.correctIndex,
          isQuiz: p.correctIndex !== null,
          status: p.status,
          at: p.createdAt,
          counts: tally(options.length, p.answers),
          answers: p.answers.map((a) => ({
            lmsUserId: a.lmsUserId,
            name: a.name,
            choice: a.choice,
            correct: p.correctIndex === null ? null : a.choice === p.correctIndex,
          })),
        };
      }),
      recordings: recordings.map((r) => ({
        id: r.id,
        status: r.status,
        auto: r.auto,
        startedAt: r.startedAt,
        endedAt: r.endedAt,
        durationSec: r.durationSec,
        sizeBytes: r.size === null ? null : Number(r.size),
      })),
      staffMessages: staff.map((m) => ({ direction: m.direction, name: m.name, text: m.text, at: m.createdAt })),
    });
  }));

  app.post("/api/lms/quiz-results", wrap("LMS quiz results", async (req, res) => {
    if (!requireLmsKey(req, res)) return;
    const ids = [...new Set((Array.isArray(req.body?.scheduleDetailsIds) ? req.body.scheduleDetailsIds : [])
      .map((id) => String(id || "").trim().toLowerCase()).filter(Boolean))].slice(0, 200);
    if (!ids.length) return res.json({ classes: [] });
    const meetings = await prisma.meeting.findMany({
      where: { lmsScheduleDetailsId: { in: ids } },
      select: { id: true, lmsScheduleDetailsId: true },
    });
    const polls = await prisma.poll.findMany({
      where: { meetingId: { in: meetings.map((m) => m.id) }, correctIndex: { not: null }, status: "CLOSED" },
      include: { answers: true },
    });
    res.json({
      classes: meetings.map((m) => ({
        scheduleDetailsId: m.lmsScheduleDetailsId,
        quizzes: polls
          .filter((p) => p.meetingId === m.id)
          .map((p) => ({
            pollId: p.id,
            question: p.question,
            closedAt: p.closedAt,
            answers: p.answers.filter((a) => a.lmsUserId).map((a) => ({ lmsUserId: a.lmsUserId, correct: a.choice === p.correctIndex })),
          })),
      })),
    });
  }));
}
