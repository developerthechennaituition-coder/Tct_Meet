import { createContext, useContext, useEffect, useState } from "react";
import { api } from "./api";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!localStorage.getItem("tct_token")) { setLoading(false); return; }
    api("/auth/me").then(setUser).catch(() => localStorage.removeItem("tct_token")).finally(() => setLoading(false));
  }, []);

  async function login(email, password) {
    const data = await api("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
    localStorage.setItem("tct_token", data.token); setUser(data.user); return data.user;
  }

  async function register(name, email, password) {
    const data = await api("/auth/register", { method: "POST", body: JSON.stringify({ name, email, password }) });
    localStorage.setItem("tct_token", data.token); setUser(data.user); return data.user;
  }

  function logout() {
    localStorage.removeItem("tct_token"); setUser(null);
  }

  return <AuthContext.Provider value={{ user, loading, login, register, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth() { return useContext(AuthContext); }
