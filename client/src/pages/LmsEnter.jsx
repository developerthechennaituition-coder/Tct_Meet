import { useEffect, useRef, useState } from "react";
import { api } from "../api";

// TCT LMS link: the LMS sends the user here with a one-time code (valid 2 minutes).
// The code is exchanged for a normal TCT Meet session, then the existing meeting room opens.
export const LAST_CLASS_KEY = "tct_lms_last_meeting";

export default function LmsEnter() {
  const [error, setError] = useState("");
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return; // React StrictMode runs effects twice in development; the code works once only
    started.current = true;

    const code = new URLSearchParams(window.location.search).get("code");
    if (!code) {
      setError("This class link is incomplete. Please go back to the LMS and click Join again.");
      return;
    }

    api("/lms/enter", { method: "POST", body: JSON.stringify({ code }) })
      .then((data) => {
        localStorage.setItem("tct_token", data.token);
        localStorage.setItem(LAST_CLASS_KEY, data.meetingId);
        // Full page load so the signed-in user is read fresh; replace() keeps the used code out of the history.
        window.location.replace(`/meet/${data.meetingId}`);
      })
      .catch((e) => setError(e.message || "Unable to open the class."));
  }, []);

  return (
    <div className="app-loading">
      <div className="loading-mark">TCT</div>
      {error ? (
        <>
          <strong>Could not open the class</strong>
          <span>{error}</span>
        </>
      ) : (
        <>
          <strong>Opening your class…</strong>
          <span>Please allow camera and microphone when your browser asks.</span>
        </>
      )}
    </div>
  );
}

// Shown to LMS class accounts instead of the TCT Meet dashboard (after Leave, or when opening the home page).
export function LmsLeftClass() {
  const lastMeeting = localStorage.getItem(LAST_CLASS_KEY);
  return (
    <div className="app-loading">
      <div className="loading-mark">TCT</div>
      <strong>You have left the class</strong>
      <span>You can close this tab. To join again, use the Join button in the LMS.</span>
      {lastMeeting && (
        <button type="button" style={{ marginTop: 16 }} onClick={() => window.location.assign(`/meet/${lastMeeting}`)}>
          Rejoin class
        </button>
      )}
    </div>
  );
}
