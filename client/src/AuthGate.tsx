import { useState } from "react";
import { ApiError, login, signup, type SessionUser } from "./api";

const MIN_PASSWORD_LENGTH = 8;

export type AuthState =
  | { kind: "checking" }
  | { kind: "authenticated"; user: SessionUser }
  | { kind: "unauthenticated" }
  | { kind: "server-error"; message: string };

export function authStateFromProbe(session: SessionUser | null): AuthState {
  return session ? { kind: "authenticated", user: session } : { kind: "unauthenticated" };
}

export function authStateFromError(err: unknown): AuthState {
  if (err instanceof ApiError && err.status === 401) return { kind: "unauthenticated" };
  if (err instanceof ApiError) {
    return {
      kind: "server-error",
      message:
        err.status === 0
          ? "The Demo server could not be reached. Check your connection and try again."
          : `The Demo server returned an error (HTTP ${err.status}).`,
    };
  }
  return { kind: "server-error", message: "Something went wrong while checking your session." };
}

type Mode = "login" | "signup";

export function AuthScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [mode, setMode] = useState<Mode>("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setPassword("");
    setConfirm("");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const trimmedEmail = email.trim().toLowerCase();
    if (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setError("Enter a valid email address.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    if (mode === "signup" && password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "signup") await signup(trimmedEmail, password);
      else await login(trimmedEmail, password);
      onAuthenticated();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reach the Demo server. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card auth-gate-card">
      <h2>{mode === "login" ? "Sign in to Demo" : "Create your Demo account"}</h2>
      <p className="auth-gate-note">
        {mode === "login"
          ? "Sign in to record and edit app demo videos."
          : "Create an account to record app demo videos. Your demos are private to your account."}
      </p>
      <form onSubmit={handleSubmit} className="auth-token-form">
        <div className="form-group">
          <label htmlFor="auth-email">Email</label>
          <input
            id="auth-email"
            type="email"
            autoComplete="email"
            placeholder="you@example.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus
            required
          />
        </div>
        <div className="form-group">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            placeholder={mode === "signup" ? `At least ${MIN_PASSWORD_LENGTH} characters` : "Password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={MIN_PASSWORD_LENGTH}
          />
        </div>
        {mode === "signup" && (
          <div className="form-group">
            <label htmlFor="auth-confirm">Confirm password</label>
            <input
              id="auth-confirm"
              type="password"
              autoComplete="new-password"
              placeholder="Repeat your password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />
          </div>
        )}
        {error && (
          <p className="auth-token-error" role="alert">
            {error}
          </p>
        )}
        <div className="auth-token-actions">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? "Please wait…" : mode === "login" ? "Sign in" : "Create account"}
          </button>
        </div>
      </form>
      <p className="auth-switch">
        {mode === "login" ? (
          <>
            Don&rsquo;t have an account?{" "}
            <button type="button" className="auth-link" onClick={() => switchMode("signup")}>
              Create account
            </button>
          </>
        ) : (
          <>
            Already have an account?{" "}
            <button type="button" className="auth-link" onClick={() => switchMode("login")}>
              Sign in
            </button>
          </>
        )}
      </p>
    </div>
  );
}
