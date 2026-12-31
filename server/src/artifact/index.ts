/**
 * Artifact store — where video and replay BYTES live.
 *
 *   LocalArtifactStore — <DEMO_DATA_DIR>/<key> (dev/tests; default server/data)
 *   S3ArtifactStore    — S3-compatible private bucket (B2, R2, AWS S3)
 *
 * Keys are server-generated: `demos/<demoId>/replay.ndjson` and
 * `demos/<demoId>/<videoId>.mp4`. Reads always go through the API after an
 * ownership check; no public ACLs or presigned URLs are used.
 */
import { mkdir, readFile, rm, writeFile } from "fs/promises";
import { dirname, join, normalize, sep } from "path";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { config, isB2Configured } from "../config/index.js";

export interface ArtifactStore {
  readonly kind: "local" | "s3";
  save(key: string, content: Buffer | string, contentType: string): Promise<void>;
  read(key: string): Promise<Buffer | null>;
  /** Remove one artifact. A missing artifact is not an error. */
  remove(key: string): Promise<void>;
}

/** Keys are strict: generated ids and simple file names only, no traversal. */
export function assertSafeKey(key: string): void {
  if (!/^[A-Za-z0-9_-]+(\/[A-Za-z0-9_.-]+)*$/.test(key) || key.split("/").some((p) => p === ".." || p === ".")) {
    throw new Error(`Invalid artifact key: ${key}`);
  }
}

export class LocalArtifactStore implements ArtifactStore {
  readonly kind = "local" as const;

  constructor(private readonly root: string) {}

  private pathFor(key: string): string {
    assertSafeKey(key);
    const full = normalize(join(this.root, key));
    if (!full.startsWith(normalize(this.root) + sep)) throw new Error("Invalid artifact key");
    return full;
  }

  async save(key: string, content: Buffer | string, _contentType: string): Promise<void> {
    const filePath = this.pathFor(key);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8"));
  }

  async read(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pathFor(key));
    } catch {
      return null;
    }
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true }).catch(() => undefined);
  }
}

export class S3ArtifactStore implements ArtifactStore {
  readonly kind = "s3" as const;
  private client: S3Client;

  constructor(
    private readonly bucketName: string,
    endpoint: string,
    region: string,
    keyId: string,
    secretKey: string
  ) {
    this.client = new S3Client({
      endpoint,
      region,
      credentials: { accessKeyId: keyId, secretAccessKey: secretKey },
      forcePathStyle: true,
      maxAttempts: 2,
      requestHandler: { requestTimeout: 60_000 },
    } as ConstructorParameters<typeof S3Client>[0] & Record<string, unknown>);
  }

  async save(key: string, content: Buffer | string, contentType: string): Promise<void> {
    assertSafeKey(key);
    const body = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf-8");
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucketName,
        Key: key,
        Body: body,
        ContentType: contentType,
        ACL: "private",
      })
    );
  }

  async read(key: string): Promise<Buffer | null> {
    assertSafeKey(key);
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucketName, Key: key })
      );
      const bytes = await res.Body?.transformToByteArray();
      return bytes ? Buffer.from(bytes) : null;
    } catch (err) {
      const name = (err as { name?: string; Code?: string; code?: string }) ?? {};
      const code = name.Code ?? name.code ?? name.name ?? "";
      if (code === "NoSuchKey" || code === "NotFound" || code === "ENOENT") return null;
      throw err;
    }
  }

  async remove(key: string): Promise<void> {
    assertSafeKey(key);
    try {
      await this.client.send(new DeleteObjectCommand({ Bucket: this.bucketName, Key: key }));
    } catch (err) {
      const name = (err as { name?: string; Code?: string; code?: string }) ?? {};
      const code = name.Code ?? name.code ?? name.name ?? "";
      if (code === "NoSuchKey" || code === "NotFound" || code === "ENOENT") return;
      throw err;
    }
  }
}

let artifactStore: ArtifactStore | null = null;

export function getArtifactStore(): ArtifactStore {
  if (!artifactStore) {
    artifactStore = isB2Configured()
      ? new S3ArtifactStore(
          config.b2BucketName,
          config.b2Endpoint,
          config.b2Region,
          config.b2KeyId,
          config.b2ApplicationKey
        )
      : new LocalArtifactStore(config.dataDir);
  }
  return artifactStore;
}

export function setArtifactStore(store: ArtifactStore | null): void {
  artifactStore = store;
}
