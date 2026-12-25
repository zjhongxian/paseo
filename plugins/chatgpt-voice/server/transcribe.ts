import { z } from "zod";
import type { ChatGptLogin } from "./credentials.js";
import { DictationError } from "./errors.js";

const ENDPOINT = "https://chatgpt.com/backend-api/transcribe";
const TIMEOUT_MS = 120_000;
const responseSchema = z.object({ text: z.string() });

function describeFailure(status: number): DictationError {
  if (status === 401)
    return new DictationError(
      401,
      "ChatGPT rejected the sign-in. Open Codex once to renew it, then try again.",
    );
  if (status === 403)
    return new DictationError(
      403,
      "ChatGPT blocked the request (403). Check the network or proxy.",
    );
  if (status === 429)
    return new DictationError(429, "ChatGPT dictation is rate limited. Try again later.");
  return new DictationError(502, `ChatGPT transcription failed (HTTP ${status}).`);
}

export async function transcribe(
  login: ChatGptLogin,
  audio: File,
  language: string | undefined,
  fetchApi: typeof fetch = fetch,
): Promise<string> {
  const form = new FormData();
  form.append("file", audio, audio.name || "audio.wav");
  if (language) form.append("language", language);

  let response: Response;
  try {
    response = await fetchApi(ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${login.token}`,
        "User-Agent": "paseo-chatgpt-voice/1.0.0",
        ...(login.accountId ? { "ChatGPT-Account-Id": login.accountId } : {}),
      },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new DictationError(502, "Could not reach ChatGPT. Check the network or proxy.");
  }
  if (!response.ok) throw describeFailure(response.status);
  const body = responseSchema.safeParse(await response.json().catch(() => undefined));
  if (!body.success)
    throw new DictationError(
      502,
      "ChatGPT returned an unexpected reply. The service may have changed.",
    );
  return body.data.text;
}
