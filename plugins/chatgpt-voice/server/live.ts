import type { PluginServerContext } from "@getpaseo/plugin/server";
import { appendAudio, finishDictation, liveDictation } from "../shared/live.js";
import { readChatGptLogin, readLanguage } from "./credentials.js";
import { DictationError } from "./errors.js";
import { LiveSession } from "./live-session.js";

/** Serves the live dictation button. Returns the cleanup that ends every recording. */
export function serveLiveDictation(server: PluginServerContext): () => void {
  const sessions = new Map<string, LiveSession>();
  const find = (id: string) => {
    const session = sessions.get(id);
    if (!session) throw new Error("This dictation has ended.");
    return session;
  };

  server.handle(liveDictation, async ({ sessionId }, { push }) => {
    const fail = (error: unknown) => {
      const message =
        error instanceof DictationError ? error.message : "Dictation failed to start.";
      console.error(`[chatgpt-voice] ${message}`);
      void push({ type: "failed", message });
    };
    try {
      const [login, language] = await Promise.all([readChatGptLogin(), readLanguage()]);
      const session = new LiveSession({
        login,
        language,
        onText: (text) => void push({ type: "text", text }),
        onFailed: fail,
      });
      sessions.set(sessionId, session);
      void push({ type: "started" });
      return () => {
        session.close();
        if (sessions.get(sessionId) === session) sessions.delete(sessionId);
      };
    } catch (error) {
      fail(error);
      return () => {};
    }
  });
  server.handle(appendAudio, ({ sessionId, audio }) => {
    find(sessionId).append(audio);
    return {};
  });
  server.handle(finishDictation, async ({ sessionId }) => ({
    text: await find(sessionId).finish(),
  }));

  return () => {
    for (const session of sessions.values()) session.close();
    sessions.clear();
  };
}
