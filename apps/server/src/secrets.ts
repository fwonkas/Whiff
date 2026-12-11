import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Keeps a user's secrets (the ballchasing API token) encrypted on disk with
 * AES-256-GCM. The key is a random file in the data folder (`secret.key`,
 * made on first use, readable by the service's user only). That protects the
 * token in a copy of the database or a backup of a user's folder, not against
 * someone who can read the whole data folder, which holds the key too.
 */
export class SecretBox {
  private key: Buffer | null = null;

  constructor(private readonly keyFile: string) {}

  private getKey(): Buffer {
    if (this.key) return this.key;
    if (existsSync(this.keyFile)) {
      const k = Buffer.from(readFileSync(this.keyFile, "utf8").trim(), "base64");
      if (k.length !== 32) throw new Error(`${this.keyFile} isn't a 32-byte key`);
      return (this.key = k);
    }
    mkdirSync(dirname(this.keyFile), { recursive: true });
    const k = randomBytes(32);
    const tmp = `${this.keyFile}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, k.toString("base64"), { mode: 0o600 });
    renameSync(tmp, this.keyFile);
    try {
      chmodSync(this.keyFile, 0o600);
    } catch {
      // not everywhere
    }
    return (this.key = k);
  }

  seal(text: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.getKey(), iv);
    const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
    return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), body.toString("base64")].join(".");
  }

  /** null when it isn't something this key sealed. */
  open(sealed: string): string | null {
    const [v, iv, tag, body] = sealed.trim().split(".");
    if (v !== "v1" || !iv || !tag || !body) return null;
    try {
      const d = createDecipheriv("aes-256-gcm", this.getKey(), Buffer.from(iv, "base64"));
      d.setAuthTag(Buffer.from(tag, "base64"));
      return Buffer.concat([d.update(Buffer.from(body, "base64")), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}

/** One user's ballchasing token, sealed in `<user dir>/ballchasing.token`. */
export class BallchasingTokens {
  constructor(
    private readonly box: SecretBox,
    private readonly dirOf: (userId: string) => string,
  ) {}

  private file(userId: string) {
    return join(this.dirOf(userId), "ballchasing.token");
  }

  get(userId: string): string | null {
    try {
      return this.box.open(readFileSync(this.file(userId), "utf8"));
    } catch {
      return null;
    }
  }

  has(userId: string): boolean {
    return this.get(userId) !== null;
  }

  set(userId: string, token: string): void {
    mkdirSync(this.dirOf(userId), { recursive: true });
    writeFileSync(this.file(userId), this.box.seal(token), { mode: 0o600 });
  }

  clear(userId: string): void {
    rmSync(this.file(userId), { force: true });
  }
}
