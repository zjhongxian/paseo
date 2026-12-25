import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { DictationError } from "./errors.js";

const HOST = "127.0.0.1";
const MAX_BODY_BYTES = 50 * 1024 * 1024;
const RETRY_LISTEN_MS = 5_000;

export interface DictationServerOptions {
  port: number;
  readAccessKey(): Promise<string | undefined>;
  transcribe(audio: File, language: string | undefined): Promise<string>;
}

function matches(actual: string, expected: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new DictationError(413, "The recording is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(JSON.stringify(body));
}

async function handle(request: IncomingMessage, options: DictationServerOptions): Promise<string> {
  if (request.method !== "POST" || request.url !== "/v1/audio/transcriptions")
    throw new DictationError(404, "Not found.");
  const key = await options.readAccessKey();
  if (!key || !matches(request.headers.authorization ?? "", `Bearer ${key}`))
    throw new DictationError(401, "Wrong key for the local dictation service.");

  const body = await readBody(request);
  // React Native's types, present for the client code, replace the FormData that Node returns.
  const form = (await new Response(new Uint8Array(body), {
    headers: { "Content-Type": request.headers["content-type"] ?? "" },
  })
    .formData()
    .catch(() => {
      throw new DictationError(400, "Expected a multipart form.");
    })) as unknown as { get(name: string): File | string | null };
  const audio = form.get("file");
  const language = form.get("language");
  if (audio === null || typeof audio === "string")
    throw new DictationError(400, "The form has no audio file.");
  return options.transcribe(audio, typeof language === "string" ? language : undefined);
}

/** Serves the one OpenAI route Paseo dictation calls. Returns the cleanup that frees the port. */
export function startDictationServer(options: DictationServerOptions): () => Promise<void> {
  let stopped = false;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const server = createServer((request, response) => {
    handle(request, options).then(
      (text) => sendJson(response, 200, { text }),
      (error: unknown) => {
        const known = error instanceof DictationError;
        const message = known ? error.message : "Dictation failed unexpectedly.";
        console.error(`[chatgpt-voice] ${message}`);
        // Stop reading a rejected upload instead of buffering the rest.
        response.setHeader("Connection", "close");
        sendJson(response, known ? error.status : 500, { error: { message } });
      },
    );
  });
  const listen = () => server.listen(options.port, HOST);
  server.on("listening", () => console.log(`[chatgpt-voice] Listening on ${HOST}:${options.port}`));
  server.on("error", (error: NodeJS.ErrnoException) => {
    console.error(`[chatgpt-voice] Cannot listen on port ${options.port}: ${error.code}`);
    if (!stopped) retry = setTimeout(listen, RETRY_LISTEN_MS);
  });
  listen();

  return () => {
    stopped = true;
    clearTimeout(retry);
    return new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  };
}
