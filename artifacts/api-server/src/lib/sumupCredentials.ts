import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "crypto";
import { eq } from "drizzle-orm";
import { appSettingsTable, db } from "@workspace/db";
import { logger } from "./logger";
import { createSingleFlightCache } from "./singleFlightCache";

const SETTING_KEY = "sumup_api_key";
const ENCRYPTION_SALT = "umsatz-monitor-sumup-api-key";

function encryptionKey(): Buffer {
  const secret = process.env["SESSION_SECRET"];
  if (!secret) {
    throw new Error("SESSION_SECRET is required to encrypt the SumUp API key");
  }
  return scryptSync(secret, ENCRYPTION_SALT, 32);
}

export function encrypt(value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [
    "v1",
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ciphertext.toString("base64"),
  ].join(".");
}

export function decrypt(value: string): string {
  const [version, iv, authTag, ciphertext] = value.split(".");
  if (version !== "v1" || !iv || !authTag || !ciphertext) {
    throw new Error("Unsupported encrypted SumUp API key format");
  }
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

export function isAdminPasswordValid(candidate: string): boolean {
  const expected = process.env["ADMIN_SETTINGS_PASSWORD"];
  if (!expected) return false;
  const candidateHash = createHash("sha256").update(candidate).digest();
  const expectedHash = createHash("sha256").update(expected).digest();
  return timingSafeEqual(candidateHash, expectedHash);
}

export async function getEncryptedSetting(settingKey: string, fallback: string | null = null): Promise<string | null> {
  if (process.env["DISABLE_STORED_APP_SETTINGS"] === "1") return fallback;
  try {
    const [setting] = await db
      .select({ encryptedValue: appSettingsTable.encryptedValue })
      .from(appSettingsTable)
      .where(eq(appSettingsTable.key, settingKey))
      .limit(1);
    if (setting) {
      try {
        return decrypt(setting.encryptedValue);
      } catch (err) {
        if (!process.env["SESSION_SECRET"]) {
          logger.error({ err, settingKey }, "Could not decrypt application setting because SESSION_SECRET is missing");
          return fallback;
        }
        await db.delete(appSettingsTable).where(eq(appSettingsTable.key, settingKey));
        logger.warn(
          { settingKey },
          "Removed application setting that could no longer be decrypted",
        );
        return fallback;
      }
    }
  } catch (err) {
    logger.error({ err, settingKey }, "Could not read encrypted application setting");
  }
  return fallback;
}

export async function saveEncryptedSetting(settingKey: string, value: string): Promise<Date> {
  const updatedAt = new Date();
  const encryptedValue = encrypt(value);
  await db
    .insert(appSettingsTable)
    .values({ key: settingKey, encryptedValue, updatedAt })
    .onConflictDoUpdate({
      target: appSettingsTable.key,
      set: { encryptedValue, updatedAt },
    });
  return updatedAt;
}

export async function deleteEncryptedSetting(settingKey: string): Promise<void> {
  await db.delete(appSettingsTable).where(eq(appSettingsTable.key, settingKey));
}

export async function readStoredSumupApiKey(
  database: Pick<typeof db, "select"> = db,
): Promise<string | null> {
  if (process.env["DISABLE_STORED_APP_SETTINGS"] === "1") return process.env["SUMUP_API_KEY"] ?? null;
  const [setting] = await database.select({ encryptedValue: appSettingsTable.encryptedValue })
    .from(appSettingsTable).where(eq(appSettingsTable.key, SETTING_KEY)).limit(1);
  // Missing storage is different from unavailable/unreadable storage. Never
  // switch credentials or delete a value because a database read failed.
  return setting ? decrypt(setting.encryptedValue) : process.env["SUMUP_API_KEY"] ?? null;
}
const sumupKeyCache = createSingleFlightCache(readStoredSumupApiKey);

export const invalidateSumupApiKeyCache = () => sumupKeyCache.clear();

export async function getSumupApiKey(): Promise<string | null> {
  return sumupKeyCache.get();
}

export async function saveSumupApiKey(apiKey: string): Promise<Date> {
  const updatedAt = await saveEncryptedSetting(SETTING_KEY, apiKey);
  sumupKeyCache.set(apiKey);
  return updatedAt;
}