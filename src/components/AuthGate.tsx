import React, { useState } from "react";
import type { AuthUser } from "../types.ts";

interface AuthGateProps {
  hasUsers: boolean;
  onAuthenticated: (user: AuthUser, token: string) => void;
}

export function AuthGate({ hasUsers, onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<"login" | "register">(
    hasUsers ? "login" : "register"
  );
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const endpoint =
        mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const payload =
        mode === "register" ? { name, email, password } : { email, password };

      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message || "Authentication failed.");
        return;
      }
      onAuthenticated(data.user, data.token);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to reach authentication service."
      );
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-wrapper">
      <div className="auth-card">
        <h1 style={{ fontSize: 20, fontWeight: 700, marginBottom: 6 }}>
          Enterprise AI Privacy Gateway
        </h1>
        <p style={{ color: "var(--text-secondary)", margin: "0 0 20px", fontSize: 13.5 }}>
          {mode === "register"
            ? hasUsers
              ? "Create a workspace account to isolate your documents and encrypted mappings."
              : "Set up the initial administrator account for this privacy gateway."
            : "Sign in to access document anonymization, authorized restoration, and audit logs."}
        </p>

        {error && (
          <div className="alert alert-error" role="alert">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          {mode === "register" && (
            <div className="field">
              <label htmlFor="auth-name">Full Name</label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Jane Doe"
              />
            </div>
          )}

          <div className="field">
            <label htmlFor="auth-email">Work Email</label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="analyst@company.com"
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password (minimum 8 characters)</label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter a strong password"
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: "100%", marginTop: 4 }}
            disabled={loading}
          >
            {loading
              ? "Please wait..."
              : mode === "register"
              ? "Create Account & Sign In"
              : "Sign In"}
          </button>
        </form>

        <hr className="divider" />

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 13 }}>
          <span style={{ color: "var(--text-muted)" }}>
            {mode === "register" ? "Already have an account?" : "Need a separate workspace user?"}
          </span>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              setError(null);
              setMode(mode === "register" ? "login" : "register");
            }}
          >
            {mode === "register" ? "Sign In" : "Create Account"}
          </button>
        </div>
      </div>
    </div>
  );
}
