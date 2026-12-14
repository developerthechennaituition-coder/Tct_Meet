import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../AuthContext";
import { api } from "../api";

export function AuthLayout({ title, subtitle, children, adminMode = false }) {
  return (
    <div className="auth-page">
      <div className="auth-shell">
        <section className="auth-brand">
          <div className="auth-brand-content">
            <Link to="/login" className="auth-logo">
              <span className="auth-logo-mark">TCT</span>
              <span>TCT Meet</span>
            </Link>

            <div className="auth-brand-copy">
              <div className="auth-kicker">E-LEARNING</div>
              <h1>
                Learn. Grow.
                <br />
                <span>Succeed.</span>
              </h1>
              <p className="auth-brand-description">
                Interactive learning, made simple.
              </p>
            </div>

            <div className="auth-brand-footer">
              <span className="auth-status-dot" />
              Quality learning. Anywhere.
            </div>
          </div>

          <div className="auth-orb auth-orb-one" />
          <div className="auth-orb auth-orb-two" />
          <div className="auth-brand-card">
            <strong>TCT</strong>
            <span>{adminMode ? "Administration" : "TCT Meet"}</span>
          </div>
        </section>

        <section className="auth-panel">
          <div className="auth-card">
            <div className="auth-card-header">
              <div className="auth-mobile-logo">TCT</div>
              <div>
                <div className="auth-card-eyebrow">
                  {adminMode ? "PLATFORM ADMINISTRATION" : "TCT MEET"}
                </div>
                <h2>{title}</h2>
                <p>{subtitle}</p>
              </div>
            </div>

            {children}
          </div>
        </section>
      </div>
    </div>
  );
}

export default function Login({ adminMode = false }) {
  const { login, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  // LMS-only mode (server LMS_ONLY_MODE): no "Create an account"; classes are opened from the TCT LMS.
  const [lmsOnly, setLmsOnly] = useState(false);
  useEffect(() => {
    api("/config")
      .then((c) => setLmsOnly(Boolean(c?.lmsOnly)))
      .catch(() => {});
  }, []);

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);

    try {
      const u = await login(email, password);

      if (!adminMode && u.role === "ADMIN") {
        logout();
        setError("Administrator accounts must use Admin Login.");
        return;
      }

      if (adminMode && u.role !== "ADMIN") {
        logout();
        setError("This account does not have administrator access.");
        return;
      }

      const destination = location.state?.from;

      navigate(
        destination || (u.role === "ADMIN" ? "/admin" : "/"),
        { replace: true }
      );
    } catch (e) {
      setError(e.message || "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout
      adminMode={adminMode}
      title={adminMode ? "Admin Login" : "Welcome back"}
      subtitle={
        adminMode
          ? "Sign in to manage your TCT Meet platform."
          : "Sign in to continue to your online classroom."
      }
    >
      <form
  onSubmit={submit}
  className="auth-form"
  autoComplete="off"
>
        {error && <div className="error-box">{error}</div>}

        <label>
          Email
          <input
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            placeholder="Enter your email"
            required
            autoComplete="off"
          />
        </label>


<label>
  Password
  <div className="password-input-wrap">
    <input
      value={password}
      onChange={(e) => setPassword(e.target.value)}
      type={showPassword ? "text" : "password"}
      placeholder="Enter your password"
      required
      autoComplete="current-password"
    />
    <button
      type="button"
      className="password-toggle"
      onClick={() => setShowPassword((prev) => !prev)}
      aria-label={showPassword ? "Hide password" : "Show password"}
      aria-pressed={showPassword}
    >
      {showPassword ? (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true">
    <path d="M3 3l18 18" />
    <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8" />
    <path d="M9.9 5.2A11 11 0 0 1 12 5c5 0 9 5 10 7a13 13 0 0 1-3 3.8" />
    <path d="M6.6 6.6C4.1 8.1 2.5 10.5 2 12c1 2 5 7 10 7 1.2 0 2.3-.3 3.3-.8" />
  </svg>
) : (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true">
    <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)}
    </button>
  </div>
</label>


        <button type="submit" className="primary wide" disabled={busy}>
          {busy ? "Signing in…" : adminMode ? "Admin Sign in" : "Sign in"}
        </button>

        {!adminMode ? (
          <>
            {lmsOnly ? (
              <p className="auth-foot">Students and tutors: please open your class from the TCT LMS.</p>
            ) : (
              <p className="auth-foot">
                New to TCT Meet? <Link to="/register">Create an account</Link>
              </p>
            )}
            <p className="auth-foot">
              <Link to="/admin-login">Admin Login</Link>
            </p>
          </>
        ) : (
          <p className="auth-foot">
            <Link to="/login">← Back to User Login</Link>
          </p>
        )}
      </form>
    </AuthLayout>
  );
}
