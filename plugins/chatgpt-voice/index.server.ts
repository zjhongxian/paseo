import type { PluginServerContext } from "@getpaseo/plugin/server";
import { readAccessKey, readChatGptLogin } from "./server/credentials.js";
import { startDictationServer } from "./server/http.js";
import { serveLiveDictation } from "./server/live.js";
import { transcribe } from "./server/transcribe.js";

const PORT = 8788;

export default function contribute(server: PluginServerContext) {
  const stopLive = serveLiveDictation(server);
  // Paseo's own dictation, still used on phones, uploads whole recordings here.
  const stopServer = startDictationServer({
    port: PORT,
    readAccessKey: () => readAccessKey(PORT),
    transcribe: async (audio, language) => transcribe(await readChatGptLogin(), audio, language),
  });
  return async () => {
    stopLive();
    await stopServer();
  };
}
