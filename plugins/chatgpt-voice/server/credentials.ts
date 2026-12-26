import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { DictationError } from "./errors.js";

const RENEW_HINT = "Open Codex once to renew the ChatGPT sign-in, then try again.";

const authSchema = z.object({
  tokens: z.object({ access_token: z.string().min(1), account_id: z.string().nullish() }),
});
const claimsSchema = z.object({ exp: z.number() });
const sttSchema = z.object({
  baseUrl: z.string().optional(),
  apiKey: z.string().min(1).optional(),
  language: z.string().min(1).optional(),
});
const configSchema = z.object({
  features: z.object({
    dictation: z.object({
      stt: sttSchema.optional(),
      chatgptVoiceAppVolume: z.number().int().min(0).max(100).optional(),
    }),
  }),
});
type DictationSettings = z.infer<typeof configSchema>["features"]["dictation"];

const DEFAULT_APP_VOLUME = 20;

export interface ChatGptLogin {
  token: string;
  accountId?: string;
}

function expiresAt(token: string): number | undefined {
  try {
    const payload = Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");
    return claimsSchema.parse(JSON.parse(payload)).exp * 1000;
  } catch {
    return undefined; // Not a readable JWT; let the service decide.
  }
}

/** Reads the Codex login on every call, so a renewed login works at once. Never writes it. */
export async function readChatGptLogin(
  codexHome = process.env.CODEX_HOME || join(homedir(), ".codex"),
): Promise<ChatGptLogin> {
  let auth: z.infer<typeof authSchema>;
  try {
    auth = authSchema.parse(JSON.parse(await readFile(join(codexHome, "auth.json"), "utf8")));
  } catch {
    // The original error is dropped on purpose: a JSON error can quote the file.
    throw new DictationError(401, `No ChatGPT sign-in found in Codex. ${RENEW_HINT}`);
  }
  const token = auth.tokens.access_token;
  const expiry = expiresAt(token);
  if (expiry !== undefined && expiry <= Date.now())
    throw new DictationError(401, `The ChatGPT sign-in has expired. ${RENEW_HINT}`);
  return { token, accountId: auth.tokens.account_id ?? undefined };
}

async function readDictationSettings(
  paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo"),
): Promise<DictationSettings> {
  try {
    const config = JSON.parse(await readFile(join(paseoHome, "config.json"), "utf8"));
    return configSchema.parse(config).features.dictation;
  } catch {
    return {}; // Dictation was never configured.
  }
}

/** The language set for dictation in the host's Voice settings. */
export async function readLanguage(paseoHome?: string): Promise<string | undefined> {
  return (await readDictationSettings(paseoHome)).stt?.language;
}

/** How loud other apps stay while dictating, in percent of their own volume. */
export async function readAppVolume(paseoHome?: string): Promise<number> {
  return (await readDictationSettings(paseoHome)).chatgptVoiceAppVolume ?? DEFAULT_APP_VOLUME;
}

/** The key Paseo sends is the one saved in its own dictation settings, so there is no second copy. */
export async function readAccessKey(port: number, paseoHome?: string): Promise<string | undefined> {
  const { baseUrl, apiKey } = (await readDictationSettings(paseoHome)).stt ?? {};
  if (!baseUrl || !URL.canParse(baseUrl)) return undefined;
  const url = new URL(baseUrl);
  // A key saved for another service must never unlock this one.
  return url.hostname === "127.0.0.1" && url.port === String(port) ? apiKey : undefined;
}
