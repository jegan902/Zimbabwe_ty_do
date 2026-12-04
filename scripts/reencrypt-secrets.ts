/**
 * Re-encrypts data at rest after `ENCRYPTION_KEY` changes.
 *
 * Covered columns, all AES-256-GCM:
 *  - `Supplier.apiKey` — `enc:v1:<iv>:<tag>:<data>`
 *  - `User.apiKeyEnc` — raw `<iv>:<tag>:<data>`; partner keys keep working either
 *    way (lookup goes through `apiKeyHash`), but without this step the owner can no
 *    longer read their key back and the system silently rotates it
 *  - `User.twoFactorSecretEnc`, `ProductStockItem.encryptedData`,
 *    `OrderCredential.encryptedData` — raw rows. Missing these leaves 2FA logins,
 *    warehouse purchases and already-delivered orders undecryptable, which surfaces
 *    to operators as "Unsupported state or unable to authenticate data".
 *
 * Usage — the old key is supplied explicitly, the new one is the current .env:
 *
 *   # old key was a real ENCRYPTION_KEY value
 *   OLD_ENCRYPTION_KEY=<64 hex> npm run db:reencrypt-secrets
 *
 *   # old key was derived from SESSION_SECRET (ENCRYPTION_KEY was empty)
 *   OLD_KEY_FROM_SESSION_SECRET=true npm run db:reencrypt-secrets
 *
 * Rows that already decrypt with the current key are skipped, so re-running the
 * script is harmless.
 */
import "dotenv/config";
import crypto from "node:crypto";
import { prisma } from "../src/lib/utils/db";

const PAGE_SIZE = 500;

const ALGORITHM = "aes-256-gcm";
const ENCRYPTED_PREFIX = "enc:v1:";

function keyFromSessionSecret(): Buffer {
  const secret = process.env.SESSION_SECRET ?? "";
  if (secret.length < 32) {
    throw new Error(
      "SESSION_SECRET missing or shorter than 32 chars; cannot derive the old key",
    );
  }
  return crypto.createHash("sha256").update(secret).digest();
}

function resolveNewKey(): Buffer {
  const hex = (process.env.ENCRYPTION_KEY ?? "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  if (hex) throw new Error("ENCRYPTION_KEY is not 64 hex characters");
  console.warn(
    "[reencrypt] ENCRYPTION_KEY is empty: falling back to the SESSION_SECRET-derived key.",
  );
  return keyFromSessionSecret();
}

function resolveOldKey(): Buffer {
  const hex = (process.env.OLD_ENCRYPTION_KEY ?? "").trim();
  if (/^[0-9a-fA-F]{64}$/.test(hex)) return Buffer.from(hex, "hex");
  if (hex) throw new Error("OLD_ENCRYPTION_KEY is not 64 hex characters");

  const fromSecret = (
    process.env.OLD_KEY_FROM_SESSION_SECRET ?? ""
  ).toLowerCase();
  if (["1", "true", "yes"].includes(fromSecret)) return keyFromSessionSecret();

  throw new Error(
    "Missing old key: set OLD_ENCRYPTION_KEY=<64 hex> or OLD_KEY_FROM_SESSION_SECRET=true",
  );
}

function decryptWith(payload: string, key: Buffer): string | null {
  const parts = payload.split(":");
  if (parts.length !== 3) return null;

  try {
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = crypto.createDecipheriv(
      ALGORITHM,
      key,
      Buffer.from(ivHex, "hex"),
    );
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));
    return Buffer.concat([
      decipher.update(Buffer.from(dataHex, "hex")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}

function encryptWith(plaintext: string, key: Buffer): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return `${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${encrypted.toString("hex")}`;
}

type Outcome = "rotated" | "alreadyCurrent" | "unreadable";

function rotate(
  stored: string,
  oldKey: Buffer,
  newKey: Buffer,
  stripPrefix: boolean,
): { outcome: Outcome; value?: string } {
  const payload = stripPrefix ? stored.slice(ENCRYPTED_PREFIX.length) : stored;

  const plaintext = decryptWith(payload, oldKey);
  if (plaintext !== null) {
    const data = encryptWith(plaintext, newKey);
    return {
      outcome: "rotated",
      value: stripPrefix ? `${ENCRYPTED_PREFIX}${data}` : data,
    };
  }

  // Already rotated by an earlier run (or written with the new key).
  if (decryptWith(payload, newKey) !== null)
    return { outcome: "alreadyCurrent" };
  return { outcome: "unreadable" };
}

async function main() {
  const newKey = resolveNewKey();
  const oldKey = resolveOldKey();

  if (oldKey.equals(newKey)) {
    console.log("[reencrypt] old key equals the current key: nothing to do");
    return;
  }

  const summary = {
    suppliersRotated: 0,
    suppliersSkipped: 0,
    suppliersUnreadable: [] as string[],
    apiKeysRotated: 0,
    apiKeysSkipped: 0,
    apiKeysUnreadable: [] as string[],
    twoFactorRotated: 0,
    twoFactorUnreadable: [] as string[],
    stockRotated: 0,
    stockSkipped: 0,
    stockUnreadable: 0,
    orderCredentialsRotated: 0,
    orderCredentialsSkipped: 0,
    orderCredentialsUnreadable: 0,
  };

  const suppliers = await prisma.supplier.findMany({
    select: { id: true, name: true, apiKey: true },
  });

  for (const supplier of suppliers) {
    const stored = supplier.apiKey ?? "";
    if (!stored) continue;

    if (!stored.startsWith(ENCRYPTED_PREFIX)) {
      // Written before encryption existed: encrypt it with the current key.
      await prisma.supplier.update({
        where: { id: supplier.id },
        data: { apiKey: `${ENCRYPTED_PREFIX}${encryptWith(stored, newKey)}` },
      });
      summary.suppliersRotated += 1;
      continue;
    }

    const { outcome, value } = rotate(stored, oldKey, newKey, true);
    if (outcome === "rotated" && value) {
      await prisma.supplier.update({
        where: { id: supplier.id },
        data: { apiKey: value },
      });
      summary.suppliersRotated += 1;
    } else if (outcome === "alreadyCurrent") {
      summary.suppliersSkipped += 1;
    } else {
      summary.suppliersUnreadable.push(supplier.name);
    }
  }

  const users = await prisma.user.findMany({
    where: {
      OR: [{ apiKeyEnc: { not: null } }, { twoFactorSecretEnc: { not: null } }],
    },
    select: {
      id: true,
      email: true,
      apiKeyEnc: true,
      twoFactorSecretEnc: true,
    },
  });

  for (const user of users) {
    if (user.apiKeyEnc) {
      const { outcome, value } = rotate(user.apiKeyEnc, oldKey, newKey, false);
      if (outcome === "rotated" && value) {
        await prisma.user.update({
          where: { id: user.id },
          data: { apiKeyEnc: value },
        });
        summary.apiKeysRotated += 1;
      } else if (outcome === "alreadyCurrent") {
        summary.apiKeysSkipped += 1;
      } else {
        summary.apiKeysUnreadable.push(user.email);
      }
    }

    if (user.twoFactorSecretEnc) {
      const { outcome, value } = rotate(
        user.twoFactorSecretEnc,
        oldKey,
        newKey,
        false,
      );
      if (outcome === "rotated" && value) {
        await prisma.user.update({
          where: { id: user.id },
          data: { twoFactorSecretEnc: value },
        });
        summary.twoFactorRotated += 1;
      } else if (outcome === "unreadable") {
        // The 2FA secret can only be re-enrolled, it cannot be rebuilt from a hash.
        summary.twoFactorUnreadable.push(user.email);
      }
    }
  }

  /**
   * Warehouse rows and delivered credentials grow without bound, so they are paged
   * instead of loaded at once. Rows that already decrypt with the new key are
   * skipped, which keeps a re-run harmless.
   */
  async function rotateTable(
    fetchPage: (
      skip: number,
    ) => Promise<Array<{ id: string; encryptedData: string }>>,
    update: (id: string, value: string) => Promise<unknown>,
  ): Promise<{ rotated: number; skipped: number; unreadable: number }> {
    const result = { rotated: 0, skipped: 0, unreadable: 0 };

    for (let skip = 0; ; skip += PAGE_SIZE) {
      const page = await fetchPage(skip);

      for (const row of page) {
        const { outcome, value } = rotate(
          row.encryptedData,
          oldKey,
          newKey,
          false,
        );
        if (outcome === "rotated" && value) {
          await update(row.id, value);
          result.rotated += 1;
        } else if (outcome === "alreadyCurrent") {
          result.skipped += 1;
        } else {
          result.unreadable += 1;
        }
      }

      if (page.length < PAGE_SIZE) break;
    }

    return result;
  }

  const stock = await rotateTable(
    (skip) =>
      prisma.productStockItem.findMany({
        select: { id: true, encryptedData: true },
        orderBy: { id: "asc" },
        skip,
        take: PAGE_SIZE,
      }),
    (id, value) =>
      prisma.productStockItem.update({
        where: { id },
        data: { encryptedData: value },
      }),
  );
  summary.stockRotated = stock.rotated;
  summary.stockSkipped = stock.skipped;
  summary.stockUnreadable = stock.unreadable;

  const orderCredentials = await rotateTable(
    (skip) =>
      prisma.orderCredential.findMany({
        select: { id: true, encryptedData: true },
        orderBy: { id: "asc" },
        skip,
        take: PAGE_SIZE,
      }),
    (id, value) =>
      prisma.orderCredential.update({
        where: { id },
        data: { encryptedData: value },
      }),
  );
  summary.orderCredentialsRotated = orderCredentials.rotated;
  summary.orderCredentialsSkipped = orderCredentials.skipped;
  summary.orderCredentialsUnreadable = orderCredentials.unreadable;

  console.log(JSON.stringify(summary, null, 2));

  if (
    summary.suppliersUnreadable.length > 0 ||
    summary.apiKeysUnreadable.length > 0 ||
    summary.twoFactorUnreadable.length > 0 ||
    summary.stockUnreadable > 0 ||
    summary.orderCredentialsUnreadable > 0
  ) {
    console.error(
      "[reencrypt] Some rows decrypt with neither key. Their credentials must be re-entered (supplier), re-imported (stock) or re-enrolled (2FA); partner API keys are rotated on next read.",
    );
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
