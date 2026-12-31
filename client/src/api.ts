/**
 * Demo API client.
 *
 * Base URL: VITE_API_URL when set, relative "/api" in dev (Vite proxy),
 * same-origin "/api" in production builds.
 */
const viteEnv = import.meta.env;
const rawBase = (viteEnv.VITE_API_URL as string | undefined)?.trim() || "";
const API_BASE = rawBase.replace(/\/+$/, "").replace(/\/api$/, "");
const BASE = `${API_BASE}/api`;
const FETCH_CREDENTIALS: RequestCredentials = "include";

export interface SessionUser {
  id: string;
  email: string;
  createdAt: string;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

type SessionExpiredListener = () => void;
const sessionExpiredListeners = new Set<SessionExpiredListener>();

export function onSessionExpired(listener: SessionExpiredListener): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

export const healthUrl = `${BASE}/health`;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    credentials: FETCH_CREDENTIALS,
    headers: { "Content-Type": "application/json", ...((options?.headers as Record<string, string>) || {}) },
    ...options,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: undefined as string | undefined }));
    if (res.status === 401) {
      if (!path.startsWith("/auth/")) {
        for (const l of sessionExpiredListeners) l();
      }
      const specific =
        body.error && body.error !== "Authentication required"
          ? body.error
          : "Authentication required — please sign in";
      throw new ApiError(401, specific);
    }
    throw new ApiError(res.status, body.error || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// ── Auth ───────────────────────────────────────────────────────────────────

export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    const res = await fetch(`${BASE}/auth/me`, { credentials: FETCH_CREDENTIALS });
    if (res.status === 401) return null;
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    const body = (await res.json()) as { user?: SessionUser };
    return body.user ?? null;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, "The Demo server could not be reached");
  }
}

export async function login(email: string, password: string): Promise<SessionUser> {
  const { user } = await request<{ user: SessionUser }>("/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return user;
}

export async function signup(email: string, password: string): Promise<SessionUser> {
  const { user } = await request<{ user: SessionUser }>("/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return user;
}

export async function logout(): Promise<void> {
  await request("/auth/logout", { method: "POST" });
}

// ── Demo types ─────────────────────────────────────────────────────────────

export type DemoStatus =
  | "queued"
  | "planning"
  | "awaiting_approval"
  | "running"
  | "rendering"
  | "done"
  | "failed";

export type StepAction = "click" | "type" | "select" | "wait" | "scroll";

export interface DemoStep {
  id: string;
  label: string;
  action: StepAction;
  target: string;
  value: string | null;
  verify: string | null;
  ok: boolean | null;
  note: string | null;
  startedAt: string | null;
  endedAt: string | null;
}

export interface VideoEdits {
  captions: Record<string, string>;
  removedStepIds: string[];
  trimStart: number;
  trimEnd: number | null;
}

export interface VideoInfo {
  key: string | null;
  duration: number | null;
  edits: VideoEdits;
  replayKey: string | null;
  replayDurationMs: number | null;
  recordFromMs: number | null;
  updatedAt: string | null;
}

export interface Demo {
  id: string;
  url: string;
  goal: string;
  status: DemoStatus;
  dismissPopups: boolean;
  steps: DemoStep[];
  video: VideoInfo;
  error: string | null;
  createdAt: string;
  updatedAt: string;
  loginInMemory?: boolean;
}

export interface CreateDemoInput {
  url: string;
  loginEmail: string;
  loginPassword: string;
}

export interface SSEEvent {
  type: string;
  demoId: string;
  data: Record<string, unknown>;
  timestamp: string;
}

// ── Demo API ───────────────────────────────────────────────────────────────

export function listDemos(): Promise<Demo[]> {
  return request("/demos");
}

export function createDemo(input: CreateDemoInput): Promise<Demo> {
  return request("/demos", { method: "POST", body: JSON.stringify(input) });
}

export function getDemo(id: string): Promise<Demo> {
  return request(`/demos/${encodeURIComponent(id)}`);
}

export function saveSteps(
  id: string,
  steps: Array<Pick<DemoStep, "id" | "label" | "action" | "target" | "value" | "verify">>
): Promise<Demo> {
  return request(`/demos/${encodeURIComponent(id)}/steps`, {
    method: "PATCH",
    body: JSON.stringify({ steps }),
  });
}

export function approveDemo(id: string): Promise<Demo> {
  return request(`/demos/${encodeURIComponent(id)}/approve`, { method: "POST" });
}

export function saveEdits(id: string, edits: VideoEdits): Promise<Demo> {
  return request(`/demos/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ edits }),
  });
}

export function rerenderDemo(id: string): Promise<Demo> {
  return request(`/demos/${encodeURIComponent(id)}/render`, { method: "POST" });
}

export async function deleteDemo(id: string): Promise<void> {
  await request<{ ok: boolean }>(`/demos/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export function videoUrl(id: string, opts?: { download?: boolean; cacheBust?: string }): string {
  const q = new URLSearchParams();
  if (opts?.download) q.set("download", "1");
  if (opts?.cacheBust) q.set("v", opts.cacheBust);
  const qs = q.toString();
  return `${BASE}/demos/${encodeURIComponent(id)}/video${qs ? `?${qs}` : ""}`;
}

/** Subscribe to demo SSE events via fetch streaming. Returns a cleanup function. */
export function subscribeToEvents(
  demoId: string,
  onEvent: (event: SSEEvent) => void,
  onConnectionChange?: (connected: boolean) => void
): () => void {
  let closed = false;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const connect = async () => {
    if (closed) return;
    controller = new AbortController();
    try {
      const res = await fetch(`${BASE}/demos/${encodeURIComponent(demoId)}/events`, {
        credentials: FETCH_CREDENTIALS,
        headers: { Accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      onConnectionChange?.(true);
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buffer.indexOf("\n\n")) !== -1) {
          const frame = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of frame.split("\n")) {
            const trimmed = line.trim();
            if (!trimmed.startsWith("data:")) continue;
            try {
              onEvent(JSON.parse(trimmed.slice(5).trim()) as SSEEvent);
            } catch {
              /* ignore malformed frame */
            }
          }
        }
      }
    } catch {
      /* stream ended or aborted */
    }
    onConnectionChange?.(false);
    if (!closed) {
      retryTimer = setTimeout(() => void connect(), 2000);
    }
  };
  void connect();

  return () => {
    closed = true;
    if (retryTimer) clearTimeout(retryTimer);
    controller?.abort();
  };
}
