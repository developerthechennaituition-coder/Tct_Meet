
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../AuthContext";

function CalendarIcon() {
  return <span aria-hidden="true">▣</span>;
}

function CopyIcon() {
  return <span aria-hidden="true">⧉</span>;
}

export default function Dashboard() {
  const { user, logout } = useAuth();
  const nav = useNavigate();

  const [meetings, setMeetings] = useState([]);
  const [title, setTitle] = useState("");
  const [scheduledAt, setScheduledAt] = useState("");
  const [showSchedule, setShowSchedule] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);

  const [inviteMeeting, setInviteMeeting] = useState(null);
  const [inviteEmails, setInviteEmails] = useState("");
  const [sendingInvite, setSendingInvite] = useState(false);
  const [notice, setNotice] = useState("");

  async function load() {
    try {
      setLoading(true);
      const result = await api("/meetings");
      setMeetings(Array.isArray(result) ? result : []);
    } catch (e) {
      setError(e.message || "Unable to load meetings.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function create(e) {
    e.preventDefault();
    setError("");
    setNotice("");

    const cleanTitle = title.trim();

    if (!cleanTitle) {
      setError("Meeting name is required.");
      return;
    }

    if (showSchedule) {
      if (!scheduledAt) {
        setError("Please select a date and time.");
        return;
      }

      if (new Date(scheduledAt).getTime() <= Date.now()) {
        setError("Please select a future date and time.");
        return;
      }
    }

    setCreating(true);

    try {
      const meeting = await api("/meetings", {
        method: "POST",
        body: JSON.stringify({
          title: cleanTitle,
          scheduledAt: showSchedule ? new Date(scheduledAt).toISOString() : null,
          participantIds: [],
        }),
      });

      setTitle("");
      setScheduledAt("");
      setShowSchedule(false);

      await load();

      if (meeting.scheduledAt) {
        setNotice("Meeting scheduled. Copy its link or invite students by email.");
        setInviteMeeting(meeting);
        setInviteEmails("");
      } else {
        nav(`/meet/${meeting.id}`);
      }
    } catch (e) {
      setError(e.message || "Unable to create meeting.");
    } finally {
      setCreating(false);
    }
  }

  async function copyLink(meetingId) {
    const link = `${window.location.origin}/meet/${meetingId}`;

    try {
      await navigator.clipboard.writeText(link);
      setError("");
      setNotice("Meeting link copied. You can now share it with students.");
    } catch {
      window.prompt("Copy this meeting link:", link);
    }
  }

  async function sendInvitations(e) {
    e.preventDefault();
    setError("");
    setNotice("");

    if (!inviteMeeting) return;

    const emails = [
      ...new Set(
        inviteEmails
          .split(/[,\s;]+/)
          .map((email) => email.trim().toLowerCase())
          .filter(Boolean)
      ),
    ];

    if (emails.length === 0) {
      setError("Enter at least one student email address.");
      return;
    }

    const invalidEmail = emails.find(
      (email) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    );

    if (invalidEmail) {
      setError(`Please check this email address: ${invalidEmail}`);
      return;
    }

    setSendingInvite(true);

    try {
      // Send one invitation per email because the existing
      // backend /api/invite endpoint accepts a single "to" address.
      for (const email of emails) {
        await api("/invite", {
          method: "POST",
          body: JSON.stringify({
  email: email,
  meetingId: inviteMeeting.id,
}),
        });
      }

      setNotice(`Invitation sent to ${emails.length} email address(es).`);
      setInviteEmails("");
    } catch (e) {
      setError(
        e.message ||
          "Unable to send invitations. Check the server's SMTP configuration."
      );
    } finally {
      setSendingInvite(false);
    }
  }

  const liveCount = useMemo(
    () => meetings.filter((meeting) => meeting.status === "LIVE").length,
    [meetings]
  );

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to="/" className="brand">
          <span className="brand-mark">TCT</span>
          <span>TCT Meet</span>
        </Link>

        <div className="top-user">
          <div className="user-chip">
            <span className="user-avatar">
              {user.name?.charAt(0)?.toUpperCase()}
            </span>
            <span>{user.name}</span>
          </div>

          {user.role === "ADMIN" && (
            <Link to="/admin" className="ghost">
              Admin
            </Link>
          )}

          <button
            type="button"
            className="ghost"
            onClick={() => {
              logout();
              nav("/login", { replace: true });
            }}
          >
            Logout
          </button>
        </div>
      </header>

      <main className="dashboard">
        <section className="dashboard-hero">
          <div className="hero-copy">
            <p className="eyebrow">ONLINE CLASSROOM</p>
            <h1>Your Classroom. Your Space.</h1>
            <p className="hero-subtitle">
              Connect, collaborate, and learn together — all in one place.
            </p>

            <div className="hero-pills">
              <span><i /> Secure classroom</span>
              <span><i /> Live video</span>
              <span><i /> Built for education</span>
            </div>
          </div>

          <div className="create-box">
            <div className="create-box-heading">
              <div>
                <span className="create-kicker">NEW CLASS</span>
                <h2>{showSchedule ? "Schedule a meeting" : "Create a meeting"}</h2>
              </div>
              <span className="create-icon">＋</span>
            </div>

            <form onSubmit={create}>
              <label className="field-label" htmlFor="meeting-title">
                Meeting name
              </label>
              <input
                id="meeting-title"
                className="app-input"
                placeholder="e.g. Mathematics — Grade 10"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                required
                maxLength={100}
              />

              {showSchedule && (
                <>
                  <label className="field-label" htmlFor="meeting-date">
                    Date &amp; time
                  </label>
                  <input
                    id="meeting-date"
                    className="app-input"
                    type="datetime-local"
                    value={scheduledAt}
                    onChange={(e) => setScheduledAt(e.target.value)}
                    min={new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
                      .toISOString()
                      .slice(0, 16)}
                    required
                  />
                  <p className="muted">
                    Students do not need to register. You can share the link
                    after scheduling.
                  </p>
                </>
              )}

              <div className="create-actions">
                <button type="submit" className="primary" disabled={creating}>
                  {creating
                    ? "Creating..."
                    : showSchedule
                      ? "Schedule meeting"
                      : "Start meeting"}
                </button>

                <button
                  type="button"
                  className={`secondary ${showSchedule ? "selected" : ""}`}
                  onClick={() => {
                    setError("");
                    setShowSchedule((value) => !value);
                    setScheduledAt("");
                  }}
                >
                  <CalendarIcon />
                  {showSchedule ? "Cancel schedule" : "Schedule"}
                </button>
              </div>
            </form>
          </div>
        </section>

        {error && (
          <div className="error-box dashboard-error" role="alert">
            {error}
          </div>
        )}

        {notice && (
          <div className="notice-box dashboard-notice" role="status">
            {notice}
          </div>
        )}

        {inviteMeeting && (
          <section className="create-box invitation-box">
            <div className="create-box-heading">
              <div>
                <span className="create-kicker">INVITATIONS</span>
                <h2>{inviteMeeting.title}</h2>
              </div>
              <button
                type="button"
                className="ghost"
                onClick={() => setInviteMeeting(null)}
              >
                Close
              </button>
            </div>

            <p className="muted">
              Share the meeting link directly or send email invitations.
              Students can join as guests without creating accounts.
            </p>

            <button
              type="button"
              className="secondary"
              onClick={() => copyLink(inviteMeeting.id)}
            >
              <CopyIcon /> Copy meeting link
            </button>

            <form onSubmit={sendInvitations}>
              <label className="field-label" htmlFor="invite-emails">
                Student email addresses
              </label>

              <textarea
                id="invite-emails"
                className="app-input"
                rows={4}
                placeholder={"student1@example.com\nstudent2@example.com"}
                value={inviteEmails}
                onChange={(e) => setInviteEmails(e.target.value)}
              />

              <p className="muted">
                Separate multiple email addresses with commas, spaces, or
                new lines.
              </p>

              <div className="create-actions">
                <button
                  type="submit"
                  className="primary"
                  disabled={sendingInvite}
                >
                  {sendingInvite ? "Sending..." : "Send invitations"}
                </button>
              </div>
            </form>
          </section>
        )}

        <section className="meetings-section">
          <div className="section-title">
            <div>
              <p className="eyebrow">YOUR CLASSROOM</p>
              <h2>Your meetings</h2>
            </div>

            <div className="meeting-summary">
              <strong>{meetings.length}</strong>
              <span>{liveCount ? `${liveCount} live now` : "classes"}</span>
            </div>
          </div>

          {loading ? (
            <div className="meeting-list-skeleton">
              <div className="skeleton-card" />
              <div className="skeleton-card" />
            </div>
          ) : meetings.length === 0 ? (
            <div className="empty-card">
              <div className="empty-icon">TCT</div>
              <h3>No meetings yet</h3>
              <p>Create your first TCT Meet classroom above.</p>
            </div>
          ) : (
            <div className="meeting-list">
              {meetings.map((meeting) => (
                <article className="meeting-card" key={meeting.id}>
                  <div className="meeting-card-main">
                    <div className="meeting-status-line">
                      <span
                        className={`status-dot ${
                          meeting.status === "LIVE" ? "live" : "scheduled"
                        }`}
                      />
                      {meeting.status === "LIVE" ? "LIVE" : "SCHEDULED"}
                    </div>

                    <h3>{meeting.title}</h3>

                    <p className="muted">
                      {meeting.scheduledAt
                        ? new Date(meeting.scheduledAt).toLocaleString()
                        : "Instant meeting"}
                    </p>
                  </div>

                  <div className="meeting-card-actions">
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => copyLink(meeting.id)}
                    >
                      <CopyIcon /> Copy link
                    </button>

                    {meeting.status === "SCHEDULED" && (
                      <button
                        type="button"
                        className="secondary"
                        onClick={() => {
                          setInviteMeeting(meeting);
                          setInviteEmails("");
                          setError("");
                          setNotice("");
                        }}
                      >
                        Invite
                      </button>
                    )}

                    <Link className="primary" to={`/meet/${meeting.id}`}>
                      {meeting.status === "SCHEDULED" ? "Open" : "Join"}
                    </Link>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
