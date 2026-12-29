import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  approveDemo,
  getDemo,
  rerenderDemo,
  saveEdits,
  saveSteps,
  subscribeToEvents,
  videoUrl,
  type Demo,
  type DemoStep,
  type VideoEdits,
} from "./api";

interface LiveMessage {
  at: string;
  text: string;
}

function emptyEdits(): VideoEdits {
  return { captions: {}, removedStepIds: [], trimStart: 0, trimEnd: null };
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function stepDuration(step: DemoStep): string | null {
  if (!step.startedAt || !step.endedAt) return null;
  const ms = Date.parse(step.endedAt) - Date.parse(step.startedAt);
  if (!Number.isFinite(ms) || ms < 0) return null;
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function DemoView({ demoId, onBack }: { demoId: string; onBack: () => void }) {
  const [demo, setDemo] = useState<Demo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [connected, setConnected] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [editableSteps, setEditableSteps] = useState<DemoStep[]>([]);
  const [stepsDirty, setStepsDirty] = useState(false);
  const [savingSteps, setSavingSteps] = useState(false);
  const [approving, setApproving] = useState(false);
  const [edits, setEdits] = useState<VideoEdits>(emptyEdits());
  const [savingEdits, setSavingEdits] = useState(false);
  const [renderBusy, setRenderBusy] = useState(false);
  const demoRef = useRef<Demo | null>(null);

  const refresh = useCallback(async () => {
    try {
      const d = await getDemo(demoId);
      setDemo(d);
      demoRef.current = d;
      setLoadError(null);
      return d;
    } catch (err) {
      setLoadError(err instanceof ApiError ? err.message : "Could not load the demo.");
      return null;
    }
  }, [demoId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Sync editable steps + edits when a fresh demo arrives (and the user is not
  // currently editing steps).
  useEffect(() => {
    if (!demo) return;
    if (demo.status !== "awaiting_approval" || !stepsDirty) {
      setEditableSteps(demo.steps.map((s) => ({ ...s })));
      if (!stepsDirty) setStepsDirty(false);
    }
    if (demo.video?.edits && demo.status !== "rendering") {
      setEdits({
        captions: { ...demo.video.edits.captions },
        removedStepIds: [...demo.video.edits.removedStepIds],
        trimStart: demo.video.edits.trimStart,
        trimEnd: demo.video.edits.trimEnd,
      });
    }
  }, [demo, stepsDirty]);

  // SSE progress. Any event triggers a refresh so the view matches the server.
  useEffect(() => {
    const unsubscribe = subscribeToEvents(
      demoId,
      (event) => {
        if (event.type === "progress" && typeof event.data.message === "string") {
          setMessages((prev) => [...prev.slice(-5), { at: event.timestamp, text: event.data.message as string }]);
        }
        void refresh();
      },
      setConnected
    );
    return unsubscribe;
  }, [demoId, refresh]);

  // Safety-net polling while work is in progress.
  const status = demo?.status;
  useEffect(() => {
    if (status !== "planning" && status !== "running" && status !== "rendering") return;
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [status, refresh]);

  const plannedSteps = demo?.steps ?? [];
  const resultSteps = demo?.steps ?? [];

  const updateStep = (id: string, patch: Partial<DemoStep>) => {
    setEditableSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));
    setStepsDirty(true);
  };

  const removeStep = (id: string) => {
    setEditableSteps((prev) => prev.filter((s) => s.id !== id));
    setStepsDirty(true);
  };

  const handleSaveSteps = async () => {
    if (!demo) return;
    setActionError(null);
    if (editableSteps.length === 0) {
      setActionError("Keep at least one step.");
      return;
    }
    if (editableSteps.some((s) => !s.label.trim())) {
      setActionError("Every step needs a label.");
      return;
    }
    setSavingSteps(true);
    try {
      const updated = await saveSteps(
        demo.id,
        editableSteps.map((s) => ({
          id: s.id,
          label: s.label.trim(),
          action: s.action,
          target: s.target,
          value: s.value,
          verify: s.verify,
        }))
      );
      setDemo(updated);
      setEditableSteps(updated.steps.map((s) => ({ ...s })));
      setStepsDirty(false);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not save the steps.");
    } finally {
      setSavingSteps(false);
    }
  };

  const handleApprove = async () => {
    if (!demo) return;
    setActionError(null);
    setApproving(true);
    try {
      // Save any pending step edits first so the run uses exactly what is shown.
      if (stepsDirty) {
        if (editableSteps.length === 0) throw new Error("Keep at least one step.");
        if (editableSteps.some((s) => !s.label.trim())) throw new Error("Every step needs a label.");
        await saveSteps(
          demo.id,
          editableSteps.map((s) => ({
            id: s.id,
            label: s.label.trim(),
            action: s.action,
            target: s.target,
            value: s.value,
            verify: s.verify,
          }))
        );
        setStepsDirty(false);
      }
      const updated = await approveDemo(demo.id);
      setDemo(updated);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Could not start the run.");
    } finally {
      setApproving(false);
    }
  };

  const editVideo = (patch: Partial<VideoEdits>) => setEdits((prev) => ({ ...prev, ...patch }));

  const persistEdits = async (): Promise<boolean> => {
    if (!demo) return false;
    setActionError(null);
    setSavingEdits(true);
    try {
      const updated = await saveEdits(demo.id, {
        captions: edits.captions,
        removedStepIds: edits.removedStepIds,
        trimStart: Number.isFinite(edits.trimStart) ? edits.trimStart : 0,
        trimEnd: edits.trimEnd === null || !Number.isFinite(edits.trimEnd) ? null : edits.trimEnd,
      });
      setDemo(updated);
      return true;
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not save the video edits.");
      return false;
    } finally {
      setSavingEdits(false);
    }
  };

  const handleSaveEdits = async () => {
    await persistEdits();
  };

  const handleRerender = async () => {
    if (!demo) return;
    setRenderBusy(true);
    try {
      const saved = await persistEdits();
      if (!saved) return;
      const updated = await rerenderDemo(demo.id);
      setDemo(updated);
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : "Could not start the re-render.");
    } finally {
      setRenderBusy(false);
    }
  };

  const canEditVideo = !!demo?.video?.replayKey && (demo.status === "done" || demo.status === "failed");
  const videoSrc = useMemo(
    () => (demo?.video?.key ? videoUrl(demo.id, { cacheBust: demo.video.updatedAt ?? String(Date.now()) }) : null),
    [demo]
  );

  if (loadError && !demo) {
    return (
      <div className="card" role="alert">
        <p className="error-text">{loadError}</p>
        <button className="btn btn-secondary" onClick={onBack}>
          Back to demos
        </button>
      </div>
    );
  }
  if (!demo) {
    return (
      <div className="card">
        <div className="loading">Loading demo…</div>
      </div>
    );
  }

  return (
    <div>
      <div className="demo-header">
        <button className="btn btn-secondary" onClick={onBack}>
          ← Back
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2 className="demo-goal">{hostOf(demo.url)}</h2>
          <a className="muted small demo-url" href={demo.url} target="_blank" rel="noreferrer noopener">
            {demo.url}
          </a>
        </div>
        <span className={`status-pill status-${demo.status}`}>{demo.status.replace("_", " ")}</span>
      </div>

      {demo.error && (
        <div className="card error-box" role="alert">
          <strong>Something went wrong</strong>
          <p>{demo.error}</p>
        </div>
      )}
      {actionError && (
        <div className="card error-box" role="alert">
          <p>{actionError}</p>
        </div>
      )}

      {(demo.status === "planning" || demo.status === "running" || demo.status === "rendering") && (
        <div className="card live-card">
          <div className="live-head">
            <span className="spinner" aria-hidden="true" />
            <strong>
              {demo.status === "planning"
                ? "Opening the app, signing in, and planning steps…"
                : demo.status === "running"
                  ? "Signing in, then recording the core flow from the dashboard…"
                  : "Rendering the video…"}
            </strong>
            <span className="muted small">{connected ? "Live" : "Reconnecting…"}</span>
          </div>
          {messages.length > 0 && (
            <ul className="live-log">
              {messages.map((m, i) => (
                <li key={`${m.at}-${i}`}>{m.text}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {demo.status === "awaiting_approval" && (
        <div className="card">
          <div className="card-header">
            <h3>Proposed steps</h3>
            <span className="muted small">Edit labels, delete steps, then approve once to run.</span>
          </div>
          <p className="hint">
            The recorder signs in, closes the cookie banner and email prompt, and starts the video at the
            dashboard.
          </p>
          <div className="steps-editor">
            {editableSteps.map((step, i) => (
              <div key={step.id} className="step-edit-row">
                <div className="step-index">{i + 1}</div>
                <div className="step-edit-main">
                  <input
                    className="step-label-input"
                    value={step.label}
                    maxLength={200}
                    onChange={(e) => updateStep(step.id, { label: e.target.value })}
                    aria-label={`Caption for step ${i + 1}`}
                  />
                  <div className="step-meta muted small">
                    <span className="action-badge">{step.action}</span>
                    <code>{step.target}</code>
                    {step.value !== null && <span>value: {step.value}</span>}
                    {step.verify && <span>expect: “{step.verify}”</span>}
                  </div>
                </div>
                <button
                  className="btn btn-danger-ghost"
                  onClick={() => removeStep(step.id)}
                  disabled={editableSteps.length <= 1}
                  title="Delete this step"
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
          <div className="actions-row">
            <button className="btn btn-secondary" onClick={() => void handleSaveSteps()} disabled={savingSteps || !stepsDirty}>
              {savingSteps ? "Saving…" : stepsDirty ? "Save changes" : "Saved"}
            </button>
            <button className="btn btn-primary" onClick={() => void handleApprove()} disabled={approving}>
              {approving ? "Starting…" : "Approve and run"}
            </button>
          </div>
        </div>
      )}

      {plannedSteps.length > 0 && demo.status !== "awaiting_approval" && (
        <div className="card">
          <div className="card-header">
            <h3>Steps</h3>
            <span className="muted small">
              {demo.status === "done"
                ? `${resultSteps.filter((s) => s.ok).length} of ${resultSteps.length} verified`
                : `${resultSteps.length} steps`}
            </span>
          </div>
          <ol className="steps-list">
            {resultSteps.map((step, i) => {
              const running = !!step.startedAt && !step.endedAt;
              return (
                <li key={step.id} className={`step-result ${step.ok === false ? "step-bad" : step.ok ? "step-good" : ""}`}>
                  <span className="step-num">{i + 1}</span>
                  <div className="step-result-main">
                    <div className="step-result-label">{step.label}</div>
                    <div className="step-meta muted small">
                      <span className="action-badge">{step.action}</span>
                      <code>{step.target}</code>
                      {step.value !== null && <span>value: {step.value}</span>}
                      {stepDuration(step) && <span>{stepDuration(step)}</span>}
                    </div>
                    {step.note && <div className="step-note small">{step.note}</div>}
                  </div>
                  <span className="step-state" aria-label={running ? "running" : step.ok === true ? "verified" : step.ok === false ? "failed" : "pending"}>
                    {running ? <span className="spinner" /> : step.ok === true ? "✓" : step.ok === false ? "✗" : "·"}
                  </span>
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {demo.video.key && demo.status !== "rendering" && (
        <div className="card video-card">
          <div className="card-header">
            <h3>Demo video</h3>
            <span className="muted small">
              {demo.video.duration ? `${demo.video.duration.toFixed(1)}s · 1920×1080 · 30 fps` : "MP4"}
            </span>
          </div>
          <video key={videoSrc} className="video-player" src={videoSrc!} controls preload="metadata" />
          <div className="actions-row">
            <a className="btn btn-secondary" href={videoUrl(demo.id, { download: true, cacheBust: demo.video.updatedAt ?? "" })}>
              Download MP4
            </a>
          </div>
        </div>
      )}

      {canEditVideo && (
        <div className="card">
          <div className="card-header">
            <h3>Edit and re-render</h3>
            <span className="muted small">Uses the saved replay — the browser does not run again.</span>
          </div>
          <div className="edits-grid">
            <div>
              <h4>Captions per step</h4>
              {demo.steps.map((step, i) => (
                <div key={step.id} className="edit-caption-row">
                  <span className="step-num">{i + 1}</span>
                  <input
                    type="text"
                    value={edits.captions[step.id] ?? ""}
                    placeholder={step.label}
                    maxLength={200}
                    onChange={(e) => {
                      const text = e.target.value;
                      const captions = { ...edits.captions };
                      if (text === "") delete captions[step.id];
                      else captions[step.id] = text;
                      editVideo({ captions });
                    }}
                    aria-label={`Caption for step ${i + 1}`}
                  />
                  <label className="checkbox-row compact">
                    <input
                      type="checkbox"
                      checked={edits.removedStepIds.includes(step.id)}
                      onChange={(e) => {
                        const removed = e.target.checked
                          ? Array.from(new Set([...edits.removedStepIds, step.id]))
                          : edits.removedStepIds.filter((id) => id !== step.id);
                        editVideo({ removedStepIds: removed });
                      }}
                    />
                    Remove step
                  </label>
                </div>
              ))}
            </div>
            <div>
              <h4>Trim</h4>
              <div className="form-group">
                <label htmlFor="trim-start">Trim from start (seconds)</label>
                <input
                  id="trim-start"
                  type="number"
                  min={0}
                  step={0.1}
                  value={edits.trimStart}
                  onChange={(e) => editVideo({ trimStart: Math.max(0, Number(e.target.value) || 0) })}
                />
              </div>
              <div className="form-group">
                <label htmlFor="trim-end">Trim from end (seconds, empty = none)</label>
                <input
                  id="trim-end"
                  type="number"
                  min={0}
                  step={0.1}
                  value={edits.trimEnd === null ? "" : edits.trimEnd}
                  onChange={(e) =>
                    editVideo({
                      trimEnd: e.target.value === "" ? null : Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                />
              </div>
              <p className="hint">
                Trim is measured from the start and end of the recorded run. Removing a step cuts its time
                from the video. Re-rendering never runs the browser again.
              </p>
            </div>
          </div>
          <div className="actions-row">
            <button className="btn btn-secondary" onClick={() => void handleSaveEdits()} disabled={savingEdits || renderBusy}>
              {savingEdits ? "Saving…" : "Save edits"}
            </button>
            <button className="btn btn-primary" onClick={() => void handleRerender()} disabled={renderBusy || savingEdits}>
              {renderBusy ? "Starting…" : "Save edits and re-render"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
