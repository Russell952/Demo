import { useState, useEffect, useCallback } from "react";
import { NewDemo } from "./NewDemo";
import { DemoView } from "./DemoView";
import { AuthScreen, authStateFromProbe, authStateFromError, type AuthState } from "./AuthGate";
import {
  ApiError,
  getSessionUser,
  logout,
  healthUrl,
  listDemos,
  deleteDemo,
  onSessionExpired,
  type Demo,
  type SessionUser,
} from "./api";

type Route = { page: "home" } | { page: "demo"; id: string };

function parseRoute(): Route {
  const hash = window.location.hash.slice(1);
  if (hash.startsWith("/demo/")) {
    return { page: "demo", id: hash.split("/")[2] || "" };
  }
  return { page: "home" };
}

export function App() {
  const [route, setRoute] = useState<Route>(parseRoute);
  const [health, setHealth] = useState<{ status: string } | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);
  const [auth, setAuth] = useState<AuthState>({ kind: "checking" });

  useEffect(() => {
    const handler = () => setRoute(parseRoute());
    window.addEventListener("hashchange", handler);
    return () => window.removeEventListener("hashchange", handler);
  }, []);

  useEffect(() => {
    fetch(healthUrl)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })
      .then((d) => setHealth(d))
      .catch((e) => setHealthError(e instanceof Error ? e.message : "offline"));
  }, []);

  const refreshUser = useCallback(async () => {
    setAuth({ kind: "checking" });
    try {
      setAuth(authStateFromProbe(await getSessionUser()));
    } catch (err) {
      setAuth(authStateFromError(err));
    }
  }, []);

  useEffect(() => {
    void refreshUser();
  }, [refreshUser]);

  useEffect(() => {
    return onSessionExpired(() => setAuth({ kind: "unauthenticated" }));
  }, []);

  const navigate = (path: string) => {
    window.location.hash = path;
  };

  const handleSignOut = async () => {
    try {
      await logout();
    } finally {
      setAuth({ kind: "unauthenticated" });
    }
  };

  return (
    <div className="app">
      <header className="header">
        <h1 style={{ cursor: "pointer" }} onClick={() => navigate("/")}>
          🎬 Demo <span>Turn an app link into a demo video</span>
        </h1>
        <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          {healthError && (
            <span className="conn-badge conn-offline">
              <span className="conn-dot conn-dot-danger" aria-hidden="true" /> Server offline
            </span>
          )}
          {health && (
            <span className="conn-badge conn-online">
              <span className="conn-dot conn-dot-ok" aria-hidden="true" /> Connected
            </span>
          )}
          {auth.kind === "authenticated" && (
            <>
              <span className="conn-user-email" title={auth.user.email}>
                {auth.user.email}
              </span>
              <button className="btn btn-secondary conn-token-btn" onClick={() => void handleSignOut()}>
                Sign out
              </button>
            </>
          )}
        </div>
      </header>
      <main className="main">
        {auth.kind === "checking" ? (
          <div className="card auth-gate-card">
            <div className="loading">Checking your session…</div>
          </div>
        ) : auth.kind === "unauthenticated" ? (
          <AuthScreen onAuthenticated={() => void refreshUser()} />
        ) : auth.kind === "server-error" ? (
          <div className="card auth-gate-card" role="alert">
            <h2>Demo server unavailable</h2>
            <p className="auth-gate-note">{auth.message}</p>
            <button className="btn btn-primary" onClick={() => void refreshUser()}>
              Retry
            </button>
          </div>
        ) : route.page === "home" ? (
          <HomeView onSelectDemo={(id) => navigate(`/demo/${id}`)} />
        ) : (
          <DemoView demoId={route.id} onBack={() => navigate("/")} />
        )}
      </main>
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function HomeView({ onSelectDemo }: { onSelectDemo: (id: string) => void }) {
  const [demos, setDemos] = useState<Demo[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  useEffect(() => {
    listDemos()
      .then(setDemos)
      .catch((e) => setLoadError(e instanceof Error ? e.message : "Failed to load demos"))
      .finally(() => setLoading(false));
  }, []);

  const handleDelete = async (id: string) => {
    const ok = window.confirm("Delete this demo? Its video will be removed too.");
    if (!ok) return;
    setDeleteError(null);
    setDeletingId(id);
    try {
      await deleteDemo(id);
      setDemos((prev) => prev.filter((d) => d.id !== id));
    } catch (err) {
      setDeleteError(
        err instanceof ApiError && err.status === 409
          ? err.message
          : "Could not delete this demo. Check your network and try again."
      );
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div>
      <div className="card">
        <div className="card-header">
          <h2>Demos</h2>
          <button className="btn btn-primary" onClick={() => setShowNew(!showNew)}>
            {showNew ? "Cancel" : "+ New demo"}
          </button>
        </div>
        {showNew && (
          <NewDemo
            onCreated={(id) => {
              setShowNew(false);
              onSelectDemo(id);
            }}
          />
        )}
        {!showNew && (
          <>
            {loading && <div className="loading">Loading…</div>}
            {!loading && loadError && (
              <div className="empty-state">
                <p className="error-text">{loadError}</p>
              </div>
            )}
            {!loading && !loadError && demos.length === 0 && (
              <div className="empty-state">
                <p>No demos yet. Enter an app link and login to make your first demo video.</p>
                <button className="btn btn-primary" onClick={() => setShowNew(true)}>
                  Create your first demo
                </button>
              </div>
            )}
            {deleteError && (
              <p className="error-text" role="alert">
                {deleteError}
              </p>
            )}
            {!loading && demos.length > 0 && (
              <div className="demo-list">
                {demos.map((d) => (
                  <div key={d.id} className="demo-item" onClick={() => onSelectDemo(d.id)}>
                    <div className="demo-item-top">
                      <span className={`status-pill status-${d.status}`}>{d.status.replace("_", " ")}</span>
                      <span className="muted small">{new Date(d.createdAt).toLocaleString()}</span>
                    </div>
                    <p className="demo-item-goal">{hostOf(d.url)}</p>
                    <div className="muted small demo-item-url">{d.url}</div>
                    <div style={{ marginTop: "10px" }}>
                      <button
                        className="btn btn-secondary"
                        disabled={deletingId === d.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(d.id);
                        }}
                      >
                        {deletingId === d.id ? "Deleting…" : "Delete"}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
