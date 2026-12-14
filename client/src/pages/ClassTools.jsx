// Polls / quick quizzes, messages to TCT staff, and the recording sign (2026-12-12).
// Server: server/src/classextras.js (polls, staff) and server/src/recording.js.
import React, { useCallback, useEffect, useState } from "react";
import { RoomEvent } from "livekit-client";
import { api } from "../api";

export const POLL_TOPIC = "tct-poll";
export const STAFF_TOPIC = "tct-staff";

/** Listens to a server data topic (no sender participant) and calls back with the parsed JSON. */
export function useServerTopic(room, topic, onMessage) {
  useEffect(() => {
    if (!room) return undefined;
    const decoder = new TextDecoder();
    const handler = (payload, participant, _kind, t) => {
      if (t !== topic || participant || !payload) return;
      try {
        onMessage(JSON.parse(decoder.decode(payload)));
      } catch {
        // ignore
      }
    };
    room.on(RoomEvent.DataReceived, handler);
    return () => room.off(RoomEvent.DataReceived, handler);
  }, [room, topic, onMessage]);
}

/** Recording sign: room metadata { recording: true } set by the server. */
export function useRecordingSign(room) {
  const read = () => {
    try {
      return Boolean(JSON.parse(room?.metadata || "{}").recording);
    } catch {
      return false;
    }
  };
  const [on, setOn] = useState(read);
  useEffect(() => {
    if (!room) return undefined;
    const update = () => setOn(read());
    update();
    room.on(RoomEvent.RoomMetadataChanged, update);
    room.on(RoomEvent.Connected, update);
    return () => {
      room.off(RoomEvent.RoomMetadataChanged, update);
      room.off(RoomEvent.Connected, update);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room]);
  return on;
}

export function RecordingSign() {
  return (
    <span className="tct-rec-sign" role="status" title="This class is being recorded">
      <i /> Recording
    </span>
  );
}

const LETTERS = "ABCDEF";

function ResultBars({ poll }) {
  const total = poll.counts?.reduce((a, b) => a + b, 0) || 0;
  return (
    <div className="tct-poll-results">
      {poll.options.map((o, i) => {
        const n = poll.counts?.[i] || 0;
        const pct = total ? Math.round((n / total) * 100) : 0;
        const right = poll.isQuiz && poll.correctIndex === i;
        const mine = poll.myChoice === i;
        return (
          <div key={i} className={`tct-poll-bar ${right ? "right" : ""} ${mine ? "mine" : ""}`}>
            <div className="tct-poll-bar-fill" style={{ width: `${pct}%` }} />
            <span className="tct-poll-bar-text">
              <b>{LETTERS[i]}</b> {o} {right && "✓"}
            </span>
            <span className="tct-poll-bar-n">
              {n} · {pct}%
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Tutor: ask a question / quiz, watch answers come in, close to show the results. */
export function PollsPanel({ meetingId, room, onClose, onToast }) {
  const [polls, setPolls] = useState([]);
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState(["", ""]);
  const [isQuiz, setIsQuiz] = useState(true);
  const [correct, setCorrect] = useState(0);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api(`/meetings/${meetingId}/polls`)
      .then((list) => setPolls(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [meetingId]);
  useEffect(load, [load]);
  useServerTopic(room, POLL_TOPIC, load);

  async function ask() {
    setBusy(true);
    try {
      await api(`/meetings/${meetingId}/polls`, {
        method: "POST",
        body: JSON.stringify({ question, options: options.filter((o) => o.trim()), correctIndex: isQuiz ? correct : null }),
      });
      setQuestion("");
      setOptions(["", ""]);
      setCorrect(0);
      load();
    } catch (e) {
      onToast?.(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function close(id) {
    try {
      await api(`/meetings/${meetingId}/polls/${id}/close`, { method: "POST", body: "{}" });
      load();
    } catch (e) {
      onToast?.(e.message);
    }
  }

  const people = room ? [...room.remoteParticipants.values()].filter((p) => !p.permissions?.hidden).length : 0;

  return (
    <aside className="tct-side-panel">
      <div className="tct-side-header">
        <div>
          <strong>Questions &amp; quizzes</strong>
          <span>Ask the class; results show when you close the question</span>
        </div>
        <button className="tct-close-button" onClick={onClose} aria-label="Close questions">
          ×
        </button>
      </div>
      <div className="tct-files-body">
        <div className="tct-poll-form">
          <textarea
            value={question}
            maxLength={500}
            rows={2}
            placeholder="Type your question…"
            onChange={(e) => setQuestion(e.target.value)}
          />
          {options.map((o, i) => (
            <div className="tct-poll-option" key={i}>
              {isQuiz && (
                <input
                  type="radio"
                  name="tct-correct"
                  checked={correct === i}
                  onChange={() => setCorrect(i)}
                  title="This is the right answer"
                  aria-label={`Answer ${LETTERS[i]} is right`}
                />
              )}
              <b>{LETTERS[i]}</b>
              <input
                value={o}
                maxLength={200}
                placeholder={`Answer ${LETTERS[i]}`}
                onChange={(e) => setOptions((list) => list.map((x, j) => (j === i ? e.target.value : x)))}
              />
              {options.length > 2 && (
                <button
                  type="button"
                  className="tct-poll-remove"
                  aria-label={`Remove answer ${LETTERS[i]}`}
                  onClick={() => {
                    setOptions((list) => list.filter((_, j) => j !== i));
                    if (correct >= i && correct > 0) setCorrect((c) => c - 1);
                  }}
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <div className="tct-poll-form-row">
            {options.length < 6 && (
              <button type="button" className="tct-host-action" onClick={() => setOptions((l) => [...l, ""])}>
                + Answer
              </button>
            )}
            <label className="tct-board-check">
              <input type="checkbox" checked={isQuiz} onChange={(e) => setIsQuiz(e.target.checked)} />
              Quiz (has a right answer)
            </label>
          </div>
          {isQuiz && <p className="tct-poll-hint">Tick the circle next to the right answer.</p>}
          <button type="button" className="primary" disabled={busy || !question.trim()} onClick={ask}>
            {busy ? "Sending…" : "Ask the class"}
          </button>
        </div>

        {polls.map((p) => (
          <div key={p.id} className="tct-poll-card">
            <div className="tct-poll-card-head">
              <strong>{p.question}</strong>
              <span className={`tct-poll-status ${p.status === "OPEN" ? "open" : ""}`}>
                {p.status === "OPEN" ? "Open" : "Closed"} {p.isQuiz ? "quiz" : "poll"}
              </span>
            </div>
            <ResultBars poll={p} />
            <div className="tct-poll-card-foot">
              <span>
                {p.answered} of {people} answered
              </span>
              {p.status === "OPEN" && (
                <button type="button" className="tct-host-action" onClick={() => close(p.id)}>
                  Close &amp; show results
                </button>
              )}
            </div>
            {p.answers?.length > 0 && (
              <details className="tct-poll-who">
                <summary>Who answered what</summary>
                {p.answers.map((a, i) => (
                  <div key={i}>
                    {a.name}: <b>{LETTERS[a.choice]}</b>
                    {p.isQuiz && (a.choice === p.correctIndex ? " ✓" : " ✗")}
                  </div>
                ))}
              </details>
            )}
          </div>
        ))}
      </div>
    </aside>
  );
}

/** Student: the open question pops up; after it closes, the result is shown until dismissed. */
export function StudentPollCard({ meetingId, room }) {
  const [poll, setPoll] = useState(null);
  const [dismissed, setDismissed] = useState(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(() => {
    api(`/meetings/${meetingId}/polls`)
      .then((list) => setPoll(Array.isArray(list) && list.length ? list[0] : null))
      .catch(() => {});
  }, [meetingId]);
  useEffect(load, [load]);
  useServerTopic(room, POLL_TOPIC, load);

  if (!poll || dismissed === `${poll.id}:${poll.status}`) return null;
  // an old result does not pop up again after a refresh (10 minutes)
  if (poll.status === "CLOSED" && poll.closedAt && Date.now() - new Date(poll.closedAt).getTime() > 10 * 60 * 1000) return null;

  async function answer(i) {
    setSending(true);
    setError("");
    try {
      await api(`/meetings/${meetingId}/polls/${poll.id}/answer`, { method: "POST", body: JSON.stringify({ choice: i }) });
      setPoll((p) => ({ ...p, myChoice: i }));
    } catch (e) {
      setError(e.message);
    } finally {
      setSending(false);
    }
  }

  const closed = poll.status === "CLOSED";
  const verdict =
    closed && poll.isQuiz && poll.myChoice !== null
      ? poll.myChoice === poll.correctIndex
        ? "✓ Correct – well done!"
        : `✗ Not quite – the right answer is ${LETTERS[poll.correctIndex]}.`
      : null;

  return (
    <div className="tct-poll-pop" role="dialog" aria-label="Question from the tutor">
      <div className="tct-poll-card-head">
        <span className="state-kicker">{poll.isQuiz ? "QUIZ" : "QUESTION"}</span>
        <button type="button" className="tct-close-button" aria-label="Hide" onClick={() => setDismissed(`${poll.id}:${poll.status}`)}>
          ×
        </button>
      </div>
      <strong className="tct-poll-question">{poll.question}</strong>
      {!closed ? (
        poll.myChoice === null ? (
          <div className="tct-poll-choices">
            {poll.options.map((o, i) => (
              <button key={i} type="button" disabled={sending} onClick={() => answer(i)}>
                <b>{LETTERS[i]}</b> {o}
              </button>
            ))}
          </div>
        ) : (
          <p className="tct-poll-wait">
            You answered <b>{LETTERS[poll.myChoice]}</b>. The tutor will show the results.
          </p>
        )
      ) : (
        <>
          <ResultBars poll={poll} />
          {verdict && <p className={`tct-poll-verdict ${poll.myChoice === poll.correctIndex ? "ok" : "bad"}`}>{verdict}</p>}
        </>
      )}
      {error && <p className="tct-poll-verdict bad">{error}</p>}
    </div>
  );
}

const QUICK = [
  "The student has not joined yet.",
  "The student's internet is very poor.",
  "I have a technical problem with the class room.",
  "I need to end the class early.",
  "Please call me.",
];

/** Tutor → TCT staff (TCT LMS classes): the coordinator / Ops person gets a class alert and can reply here. */
export function StaffPanel({ meetingId, room, onClose, onToast }) {
  const [thread, setThread] = useState([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);

  const load = useCallback(() => {
    api(`/meetings/${meetingId}/staff-messages`)
      .then((list) => setThread(Array.isArray(list) ? list : []))
      .catch(() => {});
  }, [meetingId]);
  useEffect(load, [load]);
  useServerTopic(room, STAFF_TOPIC, load);

  async function send(message) {
    const value = String(message || "").trim();
    if (!value) return;
    setSending(true);
    try {
      await api(`/meetings/${meetingId}/staff-messages`, { method: "POST", body: JSON.stringify({ text: value }) });
      setText("");
      onToast?.("Sent to the TCT team");
      load();
    } catch (e) {
      onToast?.(e.message);
    } finally {
      setSending(false);
    }
  }

  return (
    <aside className="tct-side-panel">
      <div className="tct-side-header">
        <div>
          <strong>Message TCT staff</strong>
          <span>Your coordinator / Operations person gets it within seconds</span>
        </div>
        <button className="tct-close-button" onClick={onClose} aria-label="Close staff messages">
          ×
        </button>
      </div>
      <div className="tct-files-body">
        <div className="tct-staff-quick">
          {QUICK.map((q) => (
            <button key={q} type="button" className="tct-host-action" disabled={sending} onClick={() => send(q)}>
              {q}
            </button>
          ))}
        </div>
        <div className="tct-staff-thread">
          {thread.length === 0 && <p className="tct-files-empty">No messages yet. The student does not see these messages.</p>}
          {thread.map((m) => (
            <div key={m.id} className={`tct-staff-msg ${m.direction === "OUT" ? "in" : "out"}`}>
              <span>
                {m.direction === "OUT" ? m.name : "You"} ·{" "}
                {new Date(m.createdAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
                {m.direction === "IN" && (m.seen ? " · delivered to staff" : " · sent")}
              </span>
              <p>{m.text}</p>
            </div>
          ))}
        </div>
      </div>
      <div className="tct-chat-input-area">
        <input
          value={text}
          maxLength={1000}
          placeholder="Write to the TCT team…"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && send(text)}
        />
        <button type="button" className="primary" disabled={sending || !text.trim()} onClick={() => send(text)}>
          Send
        </button>
      </div>
    </aside>
  );
}
