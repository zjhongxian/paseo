import assert from "node:assert/strict";
import { test } from "vitest";
import type { DictationError } from "../server/errors.js";
import { LiveSession, type Socket } from "../server/live-session.js";
import { joinSpeech, LiveText } from "../shared/live-text.js";

class FakeSocket implements Socket {
  sent: { type: string; audio?: string }[] = [];
  closed = false;
  private listeners = new Map<string, ((event: never) => void)[]>();
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  addEventListener(type: string, listener: (event: never) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  emit(type: string, message?: object) {
    const event = { data: JSON.stringify(message) } as never;
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

function open() {
  const socket = new FakeSocket();
  const texts: string[] = [];
  const errors: DictationError[] = [];
  const session = new LiveSession(
    { login: { token: "t" }, onText: (t) => texts.push(t), onFailed: (e) => errors.push(e) },
    () => socket,
  );
  const say = (id: string, text: string, type = "transcript.segment") =>
    socket.emit("message", { type, utterance_id: id, text });
  return { socket, texts, errors, session, say };
}

test("holds audio until the stream starts, then sends it in order", () => {
  const { socket, session } = open();
  session.append("a");
  socket.emit("open");
  session.append("b");
  assert.deepEqual(
    socket.sent.map((m) => m.type),
    ["session.start"],
  );
  socket.emit("message", { type: "session.started" });
  session.append("c");
  assert.deepEqual(
    socket.sent.slice(1).map((m) => m.audio),
    ["a", "b", "c"],
  );
  session.close();
});

test("reports the whole text while ChatGPT revises it, and finishes with the last words", async () => {
  const { socket, texts, session, say } = open();
  socket.emit("message", { type: "session.started" });
  say("1", "你号");
  say("1", "你好。", "transcript.final");
  say("2", "再见");
  assert.deepEqual(texts, ["你号", "你好。", "你好。再见"]);
  const finished = session.finish();
  say("2", "再见。", "transcript.final");
  socket.emit("message", { type: "session.updated", session: { status: "closed" } });
  assert.equal(await finished, "你好。再见。");
  assert.ok(socket.closed);
});

test("finishing before the stream starts still sends the audio", () => {
  const { socket, session } = open();
  session.append("a");
  void session.finish();
  socket.emit("message", { type: "session.started" });
  assert.deepEqual(
    socket.sent.map((m) => m.type),
    ["audio.append", "session.close"],
  );
  session.close();
});

test("reports a lost connection once, and ignores unknown events", () => {
  const { socket, errors } = open();
  socket.emit("message", { type: "session.started" });
  socket.emit("message", { type: "something.new" });
  assert.equal(errors.length, 0);
  socket.emit("error");
  socket.emit("close");
  assert.equal(errors.length, 1);
});

test("joins speech with spaces only between words that use them", () => {
  assert.equal(joinSpeech("Hello.", "World"), "Hello. World");
  assert.equal(joinSpeech("你好。", "再见"), "你好。再见");
  assert.equal(joinSpeech("使用", "ChatGPT"), "使用ChatGPT");
});

test("inserts at the cursor, follows revisions, and cancels cleanly", () => {
  const live = new LiveText("前面后面", 2);
  assert.equal(live.update("你号", "前面后面"), "前面你号后面");
  // The screen may still show an older prompt of ours.
  assert.equal(live.update("你好", "前面后面"), "前面你好后面");
  assert.equal(live.cursor, 4);
  assert.equal(live.cancel(), "前面后面");
});

test("keeps the user's edits and adds only new speech", () => {
  const live = new LiveText("", 0);
  live.update("修复登陆", "");
  assert.equal(live.update("修复登陆接口", "请修复登录"), "请修复登录接口");
  assert.equal(live.cancel(), "请修复登录");
});

test("keeps earlier text when recognition starts over", () => {
  const live = new LiveText("", 0);
  const prompt = live.update("第一句。", "");
  live.restart();
  assert.equal(live.update("第二句", prompt), "第一句。第二句");
});
