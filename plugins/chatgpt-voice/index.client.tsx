import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { COMPOSER_SCOPE, createLiveDictation, TOGGLE_ACTION } from "./client/live-dictation.js";
import { startQuestionDictation, stopDictation } from "./client/web/dictation.js";

export default function contribute(client: PluginClientContext) {
  // Phones keep Paseo's own dictation.
  if (Platform.OS !== "web") return () => {};
  client.addAction({ id: TOGGLE_ACTION, title: "Start or stop live dictation", context: "global" });
  client.addKeybinding({
    action: TOGGLE_ACTION,
    combo: "Mod+D",
    when: { scope: COMPOSER_SCOPE },
  });
  client.addComposerItem({
    id: "live-dictation",
    Component: createLiveDictation(client),
    startQuestionDictation: (target) => startQuestionDictation(client, target),
  });
  return stopDictation;
}
