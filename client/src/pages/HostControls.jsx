// Host (tutor) controls in the People panel, and what the affected person sees (2026-12-12).
// Server: POST /api/meetings/:id/moderate (classroom.js). A muted person can turn their microphone / camera on again
// (browsers do not allow turning someone else's microphone ON); a removed person cannot rejoin until "Let back in".
import React, { useEffect, useState } from "react";
import { RoomEvent } from "livekit-client";
import { api } from "../api";

export const MODERATION_TOPIC = "tct-moderation";

const NOTICES = {
  "mute-mic": "The tutor turned off your microphone. You can turn it on again when you need to speak.",
  "camera-off": "The tutor turned off your camera.",
  "stop-screen": "The tutor stopped your screen sharing.",
  remove: "The tutor removed you from this class.",
  "host-changed": "Another tutor is taking this class now (changed in the TCT LMS).",
};

/** The last notice the server sent to this screen – so the "disconnected" message can say why (2026-12-13). */
export const lastServerNotice = { action: "" };

function moderate(meetingId, action, identity) {
  return api(`/meetings/${meetingId}/moderate`, {
    method: "POST",
    body: JSON.stringify({ action, ...(identity ? { identity } : {}) }),
  });
}

/** On the affected person's screen: explain, and switch the button state off to match. */
export function useModerationNotices(room, onNotice) {
  useEffect(() => {
    if (!room) return undefined;
    const decoder = new TextDecoder();
    const handler = async (payload, participant, _kind, topic) => {
      // only from the server (no sender participant)
      if (topic !== MODERATION_TOPIC || participant || !payload) return;
      let data;
      try {
        data = JSON.parse(decoder.decode(payload));
      } catch {
        return;
      }
      const text = NOTICES[data?.action];
      if (!text) return;
      lastServerNotice.action = data.action;
      onNotice(text);
      const me = room.localParticipant;
      try {
        if (data.action === "mute-mic") await me.setMicrophoneEnabled(false);
        if (data.action === "camera-off") await me.setCameraEnabled(false);
        if (data.action === "stop-screen") await me.setScreenShareEnabled(false);
      } catch {
        // the server already muted the track
      }
    };
    room.on(RoomEvent.DataReceived, handler);
    return () => room.off(RoomEvent.DataReceived, handler);
  }, [room, onNotice]);
}

/** Small buttons on each person's row (host only). */
export function HostRowActions({ meetingId, participant, onResult }) {
  const [busy, setBusy] = useState("");
  const name = participant.name || participant.identity || "this person";

  async function run(action) {
    if (action === "remove") {
      const ok = window.confirm(
        `Remove ${name} from this class?\n\nThey will not be able to join this class again unless you let them back in (People → Removed).`
      );
      if (!ok) return;
    }
    setBusy(action);
    try {
      const result = await moderate(meetingId, action, participant.identity);
      onResult?.(result?.message || "Done");
    } catch (error) {
      onResult?.(error.message || "That did not work. Please try again.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="tct-host-row-actions">
      <button
        type="button"
        className="tct-host-action"
        disabled={!participant.isMicrophoneEnabled || Boolean(busy)}
        onClick={() => run("mute-mic")}
        title={participant.isMicrophoneEnabled ? `Mute ${name}` : "Microphone is off"}
      >
        {busy === "mute-mic" ? "…" : "Mute"}
      </button>
      <button
        type="button"
        className="tct-host-action"
        disabled={!participant.isCameraEnabled || Boolean(busy)}
        onClick={() => run("camera-off")}
        title={participant.isCameraEnabled ? `Turn off ${name}'s camera` : "Camera is off"}
      >
        {busy === "camera-off" ? "…" : "Camera off"}
      </button>
      {participant.isScreenShareEnabled && (
        <button
          type="button"
          className="tct-host-action"
          disabled={Boolean(busy)}
          onClick={() => run("stop-screen")}
          title={`Stop ${name}'s screen sharing`}
        >
          {busy === "stop-screen" ? "…" : "Stop share"}
        </button>
      )}
      <button
        type="button"
        className="tct-host-action danger"
        disabled={Boolean(busy)}
        onClick={() => run("remove")}
        title={`Remove ${name} from the class`}
      >
        {busy === "remove" ? "…" : "Remove"}
      </button>
    </div>
  );
}

/** Top of the People panel (host only): mute everyone, lock the class, people removed. */
export function HostPanelTools({ meetingId, locked, onLockedChange, onResult }) {
  const [busy, setBusy] = useState("");
  const [removed, setRemoved] = useState([]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const list = await api(`/meetings/${meetingId}/removed`);
        if (active) setRemoved(Array.isArray(list) ? list : []);
      } catch {
        // keep the last list
      }
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [meetingId]);

  async function run(action, identity) {
    setBusy(action + (identity || ""));
    try {
      const result = await moderate(meetingId, action, identity);
      if (action === "lock-room" || action === "unlock-room") {
        onLockedChange?.(Boolean(result?.locked));
        onResult?.(result?.locked ? "Class locked: nobody new can join" : "Class unlocked");
      } else {
        onResult?.(result?.message || "Done");
      }
      if (action === "allow-back") setRemoved((list) => list.filter((r) => r.identity !== identity));
    } catch (error) {
      onResult?.(error.message || "That did not work. Please try again.");
    } finally {
      setBusy("");
    }
  }

  function toggleLock() {
    if (!locked) {
      const ok = window.confirm(
        "Lock this class?\n\nNobody can join while it is locked – this includes your students if their connection drops. Unlock it again when needed."
      );
      if (!ok) return;
    }
    run(locked ? "unlock-room" : "lock-room");
  }

  return (
    <section className="tct-host-tools">
      <div className="tct-host-tools-row">
        <button type="button" className="tct-host-action" disabled={Boolean(busy)} onClick={() => run("mute-all")}>
          {busy === "mute-all" ? "Muting…" : "🔇 Mute all"}
        </button>
        <button
          type="button"
          className={`tct-host-action ${locked ? "active" : ""}`}
          disabled={Boolean(busy)}
          onClick={toggleLock}
          title={locked ? "Let people join again" : "Stop anyone new from joining"}
        >
          {locked ? "🔒 Locked – unlock" : "🔓 Lock class"}
        </button>
      </div>

      {removed.length > 0 && (
        <div className="tct-host-removed">
          <strong>Removed ({removed.length})</strong>
          {removed.map((r) => (
            <div key={r.identity} className="tct-host-removed-row">
              <span>{r.name}</span>
              <button
                type="button"
                className="tct-host-action"
                disabled={Boolean(busy)}
                onClick={() => run("allow-back", r.identity)}
              >
                {busy === `allow-back${r.identity}` ? "…" : "Let back in"}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
