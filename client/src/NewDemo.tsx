import { useState } from "react";
import { ApiError, createDemo } from "./api";

export function NewDemo({ onCreated }: { onCreated: (id: string) => void }) {
  const [url, setUrl] = useState("");
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!url.trim()) {
      setError("Enter the app link.");
      return;
    }
    if (!loginEmail.trim() || !loginPassword) {
      setError("Enter the login email and password for the app.");
      return;
    }
    setBusy(true);
    try {
      const demo = await createDemo({
        url: url.trim(),
        loginEmail: loginEmail.trim(),
        loginPassword,
      });
      onCreated(demo.id);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not start the demo.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="new-demo-form" onSubmit={submit}>
      <div className="form-group">
        <label htmlFor="demo-url">App link</label>
        <input
          id="demo-url"
          type="text"
          inputMode="url"
          placeholder="https://app.example.com"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          autoFocus
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor="demo-login-email">Login email</label>
        <input
          id="demo-login-email"
          type="email"
          autoComplete="off"
          placeholder="you@example.com"
          value={loginEmail}
          onChange={(e) => setLoginEmail(e.target.value)}
          required
        />
      </div>
      <div className="form-group">
        <label htmlFor="demo-login-password">Login password</label>
        <input
          id="demo-login-password"
          type="password"
          autoComplete="off"
          placeholder="Password"
          value={loginPassword}
          onChange={(e) => setLoginPassword(e.target.value)}
          required
        />
      </div>
      <p className="hint">
        Login details are used only to sign in to the app for this recording. They are kept in server
        memory and are never stored in the database, files, or logs.
      </p>
      {error && (
        <p className="auth-token-error" role="alert">
          {error}
        </p>
      )}
      <div className="auth-token-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? "Starting…" : "Start"}
        </button>
      </div>
    </form>
  );
}
