import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SAMPLE_RATE } from "../shared/live.js";
import { joinSpeech } from "../shared/live-text.js";
import type { ChatGptLogin } from "./credentials.js";
import { DictationError } from "./errors.js";

const ENDPOINT =
  "wss://chatgpt.com/backend-api/dictation/stream?dictation_surface=composer&client_type=desktop";
const START_TIMEOUT_MS = 10_000;
const FINISH_TIMEOUT_MS = 8_000;

const messageSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("session.started") }),
  z.object({ type: z.literal("session.updated"), session: z.object({ status: z.string() }) }),
  z.object({ type: z.literal("transcript.segment"), utterance_id: z.string(), text: z.string() }),
  z.object({ type: z.literal("transcript.final"), utterance_id: z.string(), text: z.string() }),
  z.object({ type: z.literal("transcript.failed") }),
  z.object({ type: z.literal("session.error"), fatal: z.boolean().optional() }),
]);

/** The part of WebSocket this module uses. Node accepts `headers`, which its types omit. */
export interface Socket {
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "error" | "close", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
}
export type OpenSocket = (url: string, headers: Record<string, string>) => Socket;

const openWebSocket: OpenSocket = (url, headers) => {
  const NodeWebSocket = WebSocket as unknown as new (
    url: string,
    options: { protocols: string[]; headers: Record<string, string> },
  ) => Socket;
  return new NodeWebSocket(url, { protocols: ["chatgpt-dictation"], headers });
};

export interface LiveSessionOptions {
  login: ChatGptLogin;
  language?: string;
  onText(text: string): void;
  onFailed(error: DictationError): void;
}

/** One ChatGPT dictation stream: audio in, the whole text so far out. */
export class LiveSession {
  private readonly socket: Socket;
  private readonly utterances = new Map<string, string>();
  private state: "starting" | "active" | "done" = "starting";
  private pending: string[] = [];
  private finishing?: { resolve(text: string): void; timer: ReturnType<typeof setTimeout> };
  private readonly startTimer: ReturnType<typeof setTimeout>;

  constructor(
    private readonly options: LiveSessionOptions,
    open: OpenSocket = openWebSocket,
  ) {
    const { login } = options;
    this.socket = open(ENDPOINT, {
      Authorization: `Bearer ${login.token}`,
      "User-Agent": "paseo-chatgpt-voice/1.0.0",
      ...(login.accountId ? { "ChatGPT-Account-Id": login.accountId } : {}),
    });
    const unreachable = () =>
      this.fail(
        "Could not connect to ChatGPT dictation. Check the network, or open Codex once to renew the sign-in.",
      );
    this.startTimer = setTimeout(unreachable, START_TIMEOUT_MS);
    this.socket.addEventListener("open", () => this.start());
    this.socket.addEventListener("message", (event) => this.receive(event.data));
    this.socket.addEventListener("error", () => this.disconnected(unreachable));
    this.socket.addEventListener("close", () => this.disconnected(unreachable));
  }

  append(audio: string): void {
    if (this.state === "starting") this.pending.push(audio);
    else if (this.state === "active") this.send({ type: "audio.append", audio });
  }

  /** Waits for the last words. Resolves with the text so far when ChatGPT is slow. */
  finish(): Promise<string> {
    if (this.state === "done") return Promise.resolve(this.text());
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.end(), FINISH_TIMEOUT_MS);
      this.finishing = { resolve, timer };
      if (this.state === "active") this.send({ type: "session.close" });
    });
  }

  close(): void {
    this.end();
  }

  private text(): string {
    return [...this.utterances.values()].map((text) => text.trim()).reduce(joinSpeech, "");
  }

  private start(): void {
    this.send({
      type: "session.start",
      dictation_session_id: randomUUID(),
      config: {
        ...(this.options.language ? { language: this.options.language } : {}),
        input_audio_format: "pcm16",
        sample_rate_hz: SAMPLE_RATE,
        num_channels: 1,
        max_buffer_size_bytes: 4_194_304,
        max_utterance_duration_ms: 30_000,
        session_ttl_ms: 300_000,
        provider_mode: "streaming_sse",
        transcript_delivery_mode: "segment",
        vad: {
          type: "server_vad",
          threshold: 0.5,
          prefix_padding_ms: 300,
          silence_duration_ms: 500,
        },
      },
    });
  }

  private receive(data: unknown): void {
    if (this.state === "done" || typeof data !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      return;
    }
    const parsed = messageSchema.safeParse(json);
    if (!parsed.success) return; // Other events carry nothing the text needs.
    const message = parsed.data;
    switch (message.type) {
      case "session.started":
        clearTimeout(this.startTimer);
        this.state = "active";
        for (const audio of this.pending) this.send({ type: "audio.append", audio });
        this.pending = [];
        if (this.finishing) this.send({ type: "session.close" });
        return;
      case "transcript.segment":
      case "transcript.final":
        this.utterances.set(message.utterance_id, message.text);
        this.options.onText(this.text());
        return;
      case "session.updated":
        if (message.session.status === "closed") this.disconnected(() => this.interrupted());
        return;
      case "transcript.failed":
        this.fail("ChatGPT could not transcribe the recording.");
        return;
      case "session.error":
        if (message.fatal) this.fail("ChatGPT ended the dictation with an error.");
    }
  }

  private interrupted(): void {
    this.fail("The connection to ChatGPT dictation was lost.");
  }

  private disconnected(beforeStart: () => void): void {
    if (this.state === "done") return;
    if (this.state === "starting") beforeStart();
    else if (this.finishing) this.end();
    else this.interrupted();
  }

  private fail(message: string): void {
    if (this.state === "done") return;
    this.end();
    this.options.onFailed(new DictationError(502, message));
  }

  private end(): void {
    if (this.state === "done") return;
    this.state = "done";
    this.pending = [];
    clearTimeout(this.startTimer);
    clearTimeout(this.finishing?.timer);
    this.finishing?.resolve(this.text());
    this.socket.close();
  }

  private send(message: unknown): void {
    this.socket.send(JSON.stringify(message));
  }
}
