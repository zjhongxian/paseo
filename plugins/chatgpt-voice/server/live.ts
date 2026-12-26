import type { PluginServerContext } from "@getpaseo/plugin/server";
import { appendAudio, finishDictation, liveDictation } from "../shared/live.js";
import { readAppVolume, readChatGptLogin, readLanguage } from "./credentials.js";
import { DictationError } from "./errors.js";
import { LiveSession } from "./live-session.js";
import type { VolumeDucker } from "./volume.js";

interface Dictation {
  session: LiveSession;
  /** Other apps get their volume back. Safe to call twice. */
  restoreVolume(): void;
}

/**
 * Serves the live dictation button. Returns the cleanup that ends every recording. Without a
 * ducker, other apps keep their volume.
 */
export function serveLiveDictation(server: PluginServerContext, ducker?: VolumeDucker): () => void {
  const sessions = new Map<string, Dictation>();
  const find = (id: string) => {
    const dictation = sessions.get(id);
    if (!dictation) throw new Error("This dictation has ended.");
    return dictation;
  };

  server.handle(liveDictation, async ({ sessionId, lowerOtherApps }, { push }) => {
    const fail = (error: unknown) => {
      const message =
        error instanceof DictationError ? error.message : "Dictation failed to start.";
      console.error(`[chatgpt-voice] ${message}`);
      void push({ type: "failed", message });
    };
    try {
      const [login, language, appVolume] = await Promise.all([
        readChatGptLogin(),
        readLanguage(),
        readAppVolume(),
      ]);
      const session = new LiveSession({
        login,
        language,
        onText: (text) => void push({ type: "text", text }),
        onFailed: fail,
      });
      const lower = ducker && lowerOtherApps && appVolume < 100;
      const restoreVolume = lower ? ducker.duck(appVolume) : () => {};
      const dictation = { session, restoreVolume };
      sessions.set(sessionId, dictation);
      void push({ type: "started" });
      return () => {
        restoreVolume();
        session.close();
        if (sessions.get(sessionId) === dictation) sessions.delete(sessionId);
      };
    } catch (error) {
      fail(error);
      return () => {};
    }
  });
  server.handle(appendAudio, ({ sessionId, audio }) => {
    find(sessionId).session.append(audio);
    return {};
  });
  server.handle(finishDictation, async ({ sessionId }) => {
    const { session, restoreVolume } = find(sessionId);
    // The microphone is off already; the last words can take seconds.
    restoreVolume();
    return { text: await session.finish() };
  });

  return () => {
    for (const { session, restoreVolume } of sessions.values()) {
      restoreVolume();
      session.close();
    }
    sessions.clear();
  };
}
