import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../AuthContext";

export default function Admin() {
  const { logout } = useAuth();
  const nav = useNavigate();
  const [stats, setStats] = useState({});
  const [users, setUsers] = useState([]);
  const [meetings, setMeetings] = useState([]);
  const [tab, setTab] = useState("users");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  async function load() {
    try {
      setLoading(true);
      const [s, u, m] = await Promise.all([
        api("/admin/stats"),
        api("/admin/users"),
        api("/admin/meetings"),
      ]);
      setStats(s);
      setUsers(u);
      setMeetings(m);
      setError("");
    } catch (e) {
      setError(e.message || "Unable to load administration data.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function toggle(user) {
    try {
      await api(`/admin/users/${user.id}`, {
        method: "PATCH",
        body: JSON.stringify({ active: !user.active }),
      });
      await load();
    } catch (e) {
      setError(e.message);
    }
  }

  async function remove(user) {
    if (!window.confirm(`Delete ${user.name}?`)) return;
    try {
      await api(`/admin/users/${user.id}`, { method: "DELETE" });
      await load();
    } catch (e) {
      setError(e.message);
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to="/" className="brand">
          <span className="brand-mark">TCT</span>
          <span>TCT Meet</span>
          <small>ADMIN</small>
        </Link>
        <div className="top-user">
          <Link className="ghost" to="/">User dashboard</Link>
          <button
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

      <main className="admin-page">
        <div className="admin-heading">
          <div>
            <p className="eyebrow">ADMINISTRATION</p>
            <h1>Platform overview</h1>
            <p>Manage users and review TCT Meet classrooms from one place.</p>
          </div>
        </div>

        {error && <div className="error-box dashboard-error">{error}</div>}

        <div className="stats">
          <div className="stat-card">
            <span className="stat-icon">U</span>
            <div><b>{stats.users ?? "—"}</b><span>Users</span></div>
          </div>
          <div className="stat-card">
            <span className="stat-icon">M</span>
            <div><b>{stats.meetings ?? "—"}</b><span>Meetings</span></div>
          </div>
          <div className="stat-card">
            <span className="stat-icon live-icon">●</span>
            <div><b>{stats.live ?? "—"}</b><span>Live now</span></div>
          </div>
        </div>

        <div className="tabs">
          <button className={tab === "users" ? "active" : ""} onClick={() => setTab("users")}>
            Users
          </button>
          <button className={tab === "meetings" ? "active" : ""} onClick={() => setTab("meetings")}>
            Meetings
          </button>
        </div>

        {loading ? (
          <div className="table-card table-loading">
            <div />
            <div />
            <div />
          </div>
        ) : tab === "users" ? (
          <div className="table-card">
            <div className="table-header">
              <div><h2>Users</h2><span>{users.length} accounts</span></div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Action</th></tr>
                </thead>
                <tbody>
                  {users.map((user) => (
                    <tr key={user.id}>
                      <td><strong>{user.name}</strong></td>
                      <td>{user.email}</td>
                      <td><span className="role-badge">{user.role}</span></td>
                      <td><span className={`user-status ${user.active ? "active" : "disabled"}`}>{user.active ? "Active" : "Disabled"}</span></td>
                      <td>
                        <div className="table-actions">
                          <button className="secondary small-btn" onClick={() => toggle(user)}>{user.active ? "Disable" : "Enable"}</button>
                          {user.role !== "ADMIN" && <button className="danger-btn small-btn" onClick={() => remove(user)}>Delete</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          <div className="table-card">
            <div className="table-header">
              <div><h2>Meetings</h2><span>{meetings.length} classrooms</span></div>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr><th>Meeting</th><th>Host</th><th>Status</th><th>Scheduled</th></tr>
                </thead>
                <tbody>
                  {meetings.map((meeting) => (
                    <tr key={meeting.id}>
                      <td><strong>{meeting.title}</strong></td>
                      <td>{meeting.host.name}<small>{meeting.host.email}</small></td>
                      <td><span className={`status-pill ${meeting.status.toLowerCase()}`}>{meeting.status}</span></td>
                      <td>{meeting.scheduledAt ? new Date(meeting.scheduledAt).toLocaleString() : "Instant"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
