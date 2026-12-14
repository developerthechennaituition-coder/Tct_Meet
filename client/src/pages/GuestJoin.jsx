import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import { api } from "../api";
import { CAMERA_CAPTURE, CAMERA_PUBLISH, MeetingContent, disconnectText } from "./MeetingRoom";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  VideoConference,
} from "@livekit/components-react";
import "@livekit/components-styles";
import "../styles.css";

export default function GuestJoin() {
  const { id } = useParams();

  const [meeting, setMeeting] = useState(null);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState("");
  const [guestToken, setGuestToken] = useState("");
  const [join, setJoin] = useState(null);

  // Auto-retry for the first LiveKit connection attempt.
  const MAX_CONNECT_ATTEMPTS = 3;
  const [connectAttempt, setConnectAttempt] = useState(0);
  const retryingRef = useRef(false);

  function retryConnection(reason) {
    if (connectAttempt + 1 >= MAX_CONNECT_ATTEMPTS) return false;
    console.warn("Guest connection failed, retrying...", reason);
    retryingRef.current = true;
    window.setTimeout(() => {
      retryingRef.current = false;
      setConnectAttempt((n) => n + 1); // new key => fresh <LiveKitRoom>
    }, 1000);
    return true;
  }

  useEffect(() => {
    let cancelled = false;

    async function loadMeeting() {
      try {
        const data = await api(`/meetings/${id}/guest-info`);

        if (cancelled) return;

        setMeeting(data);
        setStatus("ready");
      } catch (e) {
        if (cancelled) return;
        setError(e.message || "Unable to load this meeting.");
        setStatus("error");
      }
    }

    loadMeeting();

    return () => {
      cancelled = true;
    };
  }, [id]);

  useEffect(() => {
    if (status !== "waiting" || !guestToken) return;

    let cancelled = false;
    let timer;

    async function checkApproval() {
      try {
        const response = await api(
          `/meetings/${id}/guest-status?guestToken=${encodeURIComponent(guestToken)}`
        );

        if (cancelled) return;

        if (response.status === "REJECTED") {
          setError("The host declined your request to join.");
          setStatus("rejected");
          return;
        }

        if (response.status === "APPROVED") {
          try {
            const connection = await api(`/meetings/${id}/guest-join`, {
              method: "POST",
              body: JSON.stringify({ guestToken }),
            });

            if (cancelled) return;

            if (!connection.token || !connection.serverUrl) {
              throw new Error("Meeting connection information is missing.");
            }

            setJoin(connection);
            setStatus("connected");
            return;
          } catch (e) {
            if (cancelled) return;

            // The meeting may be scheduled for a later time.
            if (e.status === 403 && e.data?.waiting) {
              timer = window.setTimeout(checkApproval, 2000);
              return;
            }

            throw e;
          }
        }

        timer = window.setTimeout(checkApproval, 2000);
      } catch (e) {
        if (cancelled) return;
        setError(e.message || "Unable to check the waiting room.");
        setStatus("error");
      }
    }

    checkApproval();

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id, status, guestToken]);

  async function requestToJoin(event) {
    event.preventDefault();

    const guestName = name.trim();

    if (!guestName) {
      setError("Please enter your name.");
      return;
    }

    setError("");
    setStatus("requesting");

    // Ask for camera/mic permission NOW (while the guest waits for approval),
    // not at the moment LiveKit is connecting. A permission prompt during the
    // connection makes the first WebRTC connection fail; on "Try again" the
    // permission is already granted, which is why the second join worked.
    try {
      const stream = await navigator.mediaDevices?.getUserMedia({
        audio: true,
        video: true,
      });
      stream?.getTracks().forEach((track) => track.stop());
    } catch (permissionError) {
      // Guest denied or has no camera/mic: they can still join and listen.
      console.warn("Camera/microphone permission not granted:", permissionError);
    }

    try {
      const response = await api(`/meetings/${id}/guest-request`, {
        method: "POST",
        body: JSON.stringify({ name: guestName }),
      });

      if (!response.guestToken) {
        throw new Error("Guest access information was not returned.");
      }

      setGuestToken(response.guestToken);
      setStatus("waiting");
    } catch (e) {
      setError(e.message || "Unable to request to join.");
      setStatus("ready");
    }
  }

  if (status === "connected" && join?.token && join?.serverUrl) {
    return (
  <LiveKitRoom
    key={connectAttempt}
    token={join.token}
    serverUrl={join.serverUrl}
    connect={true}
    audio={false} /* 2026-12-13: guests join muted (default mute); they unmute in the class */
    video={true}
    options={{
      adaptiveStream: true,
      dynacast: true,
      videoCaptureDefaults: CAMERA_CAPTURE, // 2026-12-13: same HD camera settings as signed-in users
      publishDefaults: CAMERA_PUBLISH,
    }}
    onDisconnected={(reason) => {
      if (retryingRef.current) return; // reconnecting, not a real leave
      setJoin(null);
      setError(disconnectText(reason) || "You have left the meeting."); // 2026-12-13: say why it closed
      setStatus("error");
    }}
    onError={(e) => {
      console.error("Guest LiveKit connection error:", e);
      if (retryConnection(e)) return;
      setError(e?.message || "Unable to connect to the meeting.");
      setStatus("error");
    }}
    data-lk-theme="default"
    style={{ height: "100dvh" }}
  >
    <MeetingContent
      meetingName={join.meeting?.title || meeting?.title || "TCT Meet"}
      meetingId={id}
      isHost={false}
      hostId={join.meeting?.hostId} /* 2026-12-14: without it guests ignored the tutor's whiteboard and pins */
      onLeave={() => {
        setJoin(null);
        setError("You have left the meeting.");
        setStatus("error");
      }}
    />
    <RoomAudioRenderer />
  </LiveKitRoom>
);
  }

  if (status === "loading") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-spinner" />
          <h2>Preparing your classroom</h2>
          <p>Loading meeting information...</p>
        </div>
      </div>
    );
  }

  if (status === "waiting") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon">⏳</div>
          <span className="state-kicker">WAITING ROOM</span>
          <h2>Waiting for the host</h2>
          <p className="state-meeting-name">
            {meeting?.title || "TCT Meet"}
          </p>
          <p>
            Your request has been sent.
            <br />
            You will enter automatically after approval.
          </p>
        </div>
      </div>
    );
  }

  if (status === "error" || status === "rejected") {
    return (
      <div className="tct-full-page-message">
        <div className="meeting-state-card">
          <div className="state-icon error">!</div>
          <span className="state-kicker">MEETING STATUS</span>
          <h2>
            {status === "rejected"
              ? "Request declined"
              : "Unable to join meeting"}
          </h2>
          <p>{error || "Something went wrong."}</p>
          <button
            className="primary"
            onClick={() => window.location.reload()}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="tct-full-page-message">
      <div className="meeting-state-card">
        <div className="state-icon">🎥</div>
        <span className="state-kicker">TCT MEET</span>
        <h2>{meeting?.title || "Join Meeting"}</h2>
        <p>Enter your name to request access to this meeting.</p>

        <form onSubmit={requestToJoin}>
          <input
            type="text"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Enter your name"
            autoComplete="name"
            maxLength={80}
            disabled={status === "requesting"}
            autoFocus
          />

          {error && (
            <p style={{ color: "#dc2626", marginTop: "10px" }}>
              {error}
            </p>
          )}

          <button
            type="submit"
            className="primary"
            disabled={status === "requesting"}
          >
            {status === "requesting"
              ? "Sending request..."
              : "Request to join"}
          </button>
        </form>
      </div>
    </div>
  );
}
