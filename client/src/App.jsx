import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import Login from "./pages/Login";
import Register from "./pages/Register";
import Dashboard from "./pages/Dashboard";
import MeetingRoom from "./pages/MeetingRoom";
import Admin from "./pages/Admin";
import GuestJoin from "./pages/GuestJoin";
import Whiteboard from "./pages/Whiteboard";
import LmsEnter, { LmsLeftClass } from "./pages/LmsEnter";

function Protected({ children, adminOnly = false }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-mark">TCT</div>
        <strong>Loading TCT Meet</strong>
        <span>Preparing your classroom…</span>
      </div>
    );
  }

  if (!user) {
    return (
      <Navigate
        to="/login"
        replace
        state={{ from: `${location.pathname}${location.search}` }}
      />
    );
  }

  // TCT LMS class accounts only use their class: no dashboard or admin pages.
  if (user.role === "LMS") {
    return <LmsLeftClass />;
  }

  if (adminOnly && user.role !== "ADMIN") {
    return <Navigate to="/" replace />;
  }

  return children;
}

function MeetingEntry() {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-mark">TCT</div>
        <strong>Loading TCT Meet</strong>
        <span>Preparing your classroom…</span>
      </div>
    );
  }

  if (user) {
    return <MeetingRoom />;
  }

  return <GuestJoin />;
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/admin-login" element={<Login adminMode />} />
      <Route path="/register" element={<Register />} />
      <Route path="/lms-enter" element={<LmsEnter />} />

      <Route
        path="/"
        element={
          <Protected>
            <Dashboard />
          </Protected>
        }
      />

      <Route path="/meet/:id" element={<MeetingEntry />} />
      <Route path="/meet/:id/whiteboard" element={<Whiteboard />} />

      <Route
        path="/admin"
        element={
          <Protected adminOnly>
            <Admin />
          </Protected>
        }
      />

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
