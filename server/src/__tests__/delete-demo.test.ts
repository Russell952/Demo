import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import type { Demo } from "@demo/shared";

// Anonymous mode gives every request the same owner id ("anonymous"), so a demo
// owned by another id can be used to check the owner guard.
process.env.DEMO_ALLOW_ANONYMOUS = "true";

let base = "";
let server: Server;
let dataDir = "";
let store: typeof import("../store/index.js");
let artifact: typeof import("../artifact/index.js");
let pipeline: typeof import("../pipeline/index.js");

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "demo-delete-test-"));
  artifact = await import("../artifact/index.js");
  artifact.setArtifactStore(new artifact.LocalArtifactStore(dataDir));
  store = await import("../store/index.js");
  pipeline = await import("../pipeline/index.js");
  const { buildApp } = await import("../app.js");
  await new Promise<void>((resolve) => {
    server = buildApp().listen(0, "127.0.0.1", () => resolve());
  });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

beforeEach(() => {
  store.__resetStoreForTests();
});

afterAll(async () => {
  artifact.setArtifactStore(null);
  await rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function addDemo(ownerId: string, status: Demo["status"] = "done"): Demo {
  const demo = store.createDemo({ url: "https://app.example.test/", goal: "Test goal", ownerId });
  return store.updateDemo(demo.id, { status });
}

async function del(id: string) {
  const res = await fetch(`${base}/api/demos/${encodeURIComponent(id)}`, { method: "DELETE" });
  const body = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
  return { status: res.status, body };
}

describe("DELETE /api/demos/:id", () => {
  it("returns 404 for an unknown id and for another owner's demo", async () => {
    const other = addDemo("other-owner");
    const res = await del(other.id);
    expect(res.status).toBe(404);
    expect(res.body.error).toBe("Demo not found");
    expect(store.getDemo(other.id)).toBeDefined();

    const missing = await del("demo_does_not_exist");
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe("Demo not found");
  });

  it("refuses while the demo is planning or running, and keeps the demo", async () => {
    const planning = addDemo("anonymous", "planning");
    const running = addDemo("anonymous", "running");

    for (const demo of [planning, running]) {
      const res = await del(demo.id);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe("This demo is still in progress. Wait for it to finish, then delete it.");
      expect(store.getDemo(demo.id)).toBeDefined();
    }
  });

  it("deletes the demo, its artifacts and its in-memory login details", async () => {
    const demo = addDemo("anonymous", "done");
    const videoKey = `demos/${demo.id}/video-1.mp4`;
    const replayKey = `demos/${demo.id}/replay.ndjson`;
    await artifact.getArtifactStore().save(videoKey, "video-bytes", "video/mp4");
    await artifact.getArtifactStore().save(replayKey, "replay-bytes", "application/x-ndjson");
    store.updateDemo(demo.id, { video: { ...demo.video, key: videoKey, replayKey } });
    pipeline.setLoginCredentials(demo.id, { email: "user@example.com", password: "secret" });

    const keep = addDemo("anonymous", "done");
    const res = await del(demo.id);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(store.getDemo(demo.id)).toBeUndefined();
    expect(pipeline.hasLoginCredentials(demo.id)).toBe(false);
    expect(await artifact.getArtifactStore().read(videoKey)).toBeNull();
    expect(await artifact.getArtifactStore().read(replayKey)).toBeNull();

    // Listing still works and shows only the remaining demo.
    const listRes = await fetch(`${base}/api/demos`);
    const list = (await listRes.json()) as Demo[];
    expect(list.map((d) => d.id)).toEqual([keep.id]);
  });
});
