import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test } from "vitest";
import { readAccessKey, readChatGptLogin } from "../server/credentials.js";
import { DictationError } from "../server/errors.js";
import { startDictationServer } from "../server/http.js";
import { transcribe } from "../server/transcribe.js";

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as { port: number };
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function tempFile(name: string, content: unknown) {
  const dir = await mkdtemp(join(tmpdir(), "dictation-"));
  onTestFinished(() => rm(dir, { recursive: true }));
  await writeFile(join(dir, name), JSON.stringify(content));
  return dir;
}

const jwt = (exp: number) => `h.${Buffer.from(JSON.stringify({ exp })).toString("base64url")}.s`;
const wav = () => new File(["RIFF"], "a.wav", { type: "audio/wav" });

async function start(
  run: (audio: File, language?: string) => Promise<string>,
  key: string | undefined = "k",
) {
  const port = await freePort();
  const stop = startDictationServer({ port, readAccessKey: async () => key, transcribe: run });
  onTestFinished(stop);
  const post = (auth: string, body: FormData) =>
    fetch(`http://127.0.0.1:${port}/v1/audio/transcriptions`, {
      method: "POST",
      headers: { Authorization: auth },
      body,
    });
  return { port, stop, post };
}

function form() {
  const data = new FormData();
  data.append("file", wav());
  data.append("language", "zh");
  data.append("model", "whisper-1");
  return data;
}

test("forwards audio and language, and returns the text", async () => {
  const { post } = await start(async (audio, language) => `${await audio.text()}|${language}`);
  const response = await post("Bearer k", form());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "RIFF|zh" });
});

test("rejects a wrong key, a missing saved key, and a form without audio", async () => {
  const never = async () => assert.fail("must not transcribe");
  const { post } = await start(never);
  assert.equal((await post("Bearer wrong", form())).status, 401);
  assert.equal((await post("Bearer k", new FormData())).status, 400);
  const port = await freePort();
  onTestFinished(
    startDictationServer({ port, readAccessKey: async () => undefined, transcribe: never }),
  );
  const response = await fetch(`http://127.0.0.1:${port}/v1/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: "Bearer undefined" },
    body: form(),
  });
  assert.equal(response.status, 401);
});

test("shows known errors and hides unknown ones", async () => {
  let error: Error = new DictationError(429, "limited");
  const { post } = await start(async () => Promise.reject(error));
  const known = await post("Bearer k", form());
  assert.equal(known.status, 429);
  assert.deepEqual(await known.json(), { error: { message: "limited" } });
  error = new Error("secret");
  const unknown = await post("Bearer k", form());
  assert.equal(unknown.status, 500);
  assert.doesNotMatch(await unknown.text(), /secret/);
});

test("cleanup frees the port even during a transcription", async () => {
  let begun = () => {};
  const started = new Promise<void>((resolve) => (begun = resolve));
  const { port, stop, post } = await start(() => {
    begun();
    return new Promise(() => {});
  });
  const pending = post("Bearer k", form()).catch(() => "closed");
  await started;
  await stop();
  assert.equal(await pending, "closed");
  const next = createServer();
  await new Promise<void>((resolve, reject) => {
    next.once("error", reject);
    next.listen(port, "127.0.0.1", resolve);
  });
  await new Promise((resolve) => next.close(resolve));
});

test("reads a valid login and refuses an expired or missing one", async () => {
  const now = Math.floor(Date.now() / 1000);
  const login = (exp: number) => ({ tokens: { access_token: jwt(exp), account_id: "acc" } });
  const valid = await readChatGptLogin(await tempFile("auth.json", login(now + 60)));
  assert.equal(valid.accountId, "acc");
  const expired = await tempFile("auth.json", login(now - 60));
  await assert.rejects(readChatGptLogin(expired), /expired/);
  await assert.rejects(readChatGptLogin(join(expired, "none")), /No ChatGPT sign-in/);
});

test("uses the saved key only when it was saved for this port", async () => {
  const config = (baseUrl: string) => ({
    features: { dictation: { stt: { provider: "openai", baseUrl, apiKey: "k" } } },
  });
  const read = async (baseUrl: string) =>
    readAccessKey(8788, await tempFile("config.json", config(baseUrl)));
  assert.equal(await read("http://127.0.0.1:8788/v1"), "k");
  assert.equal(await read("https://api.openai.com/v1"), undefined);
});

test("maps upstream failures without leaking the reply", async () => {
  const reply = (status: number, body: string) => async () => new Response(body, { status });
  const run = (status: number, body: string) =>
    transcribe({ token: "t" }, wav(), "zh", reply(status, body));
  assert.equal(await run(200, '{"text":"ok"}'), "ok");
  await assert.rejects(run(401, "x"), { status: 401 });
  await assert.rejects(run(500, "private"), { status: 502, message: /HTTP 500/ });
  await assert.rejects(run(200, "<html>"), /unexpected reply/);
});
