import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

/** Signed 16-bit mono PCM at this rate, the format the ChatGPT stream takes. */
export const SAMPLE_RATE = 24_000;

const sessionId = z.string().min(1).max(64);

/** One recording. It lives as long as the subscription; releasing it drops the recording. */
export const liveDictation = defineSubscription({
  name: "dictation.live",
  input: z.object({
    sessionId,
    /** Lower other apps on the host. Only for an app on the same computer. */
    lowerOtherApps: z.boolean().optional(),
  }),
  event: z.discriminatedUnion("type", [
    /** Sent first. A second one means Paseo reconnected and the text starts over. */
    z.object({ type: z.literal("started") }),
    /** Everything recognized so far, not a delta: ChatGPT revises earlier words. */
    z.object({ type: z.literal("text"), text: z.string() }),
    z.object({ type: z.literal("failed"), message: z.string() }),
  ]),
});

export const appendAudio = defineRpc({
  name: "dictation.audio",
  input: z.object({ sessionId, audio: z.string().max(4_000_000) }),
  output: z.object({}),
});

export const finishDictation = defineRpc({
  name: "dictation.finish",
  input: z.object({ sessionId }),
  output: z.object({ text: z.string() }),
});
