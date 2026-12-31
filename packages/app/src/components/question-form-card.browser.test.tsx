import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { within } from "@testing-library/dom";
import type { AgentPermissionResponse } from "@getpaseo/protocol/agent-types";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { DictationAudioSourceConfig } from "@/hooks/use-dictation-audio-source.types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n as testI18n } from "@/i18n/i18next";
import type { PendingPermission } from "@/types/shared";
import { QuestionFormCard } from "./question-form-card";
import { startQuestionDictation } from "../../../../plugins/chatgpt-voice/client/web/dictation";
import type { PluginClientContext, PluginQuestionDictation } from "@getpaseo/plugin/client";
import type { RecorderHandlers } from "../../../../plugins/chatgpt-voice/client/web/recorder";

// Load translations so controls expose their real accessible names.
void testI18n;

let recorder: RecorderHandlers;
const releaseMic = vi.fn();
vi.mock("../../../../plugins/chatgpt-voice/client/web/recorder", async (load) => ({
  ...(await load<typeof import("../../../../plugins/chatgpt-voice/client/web/recorder")>()),
  startRecorder: async (handlers: RecorderHandlers) => {
    recorder = handlers;
    return releaseMic;
  },
}));

function liveVoice() {
  let receive: (event: { type: string; text?: string; message?: string }) => void;
  const unsubscribe = vi.fn();
  const subscribe = vi.fn((_contract, _input, handler) => {
    receive = handler;
    return unsubscribe;
  });
  const rpc = vi.fn(async ({ name }: { name: string }) =>
    name === "dictation.finish" ? { text: "最终答案" } : {},
  );
  const client = { subscribe, rpc } as unknown as PluginClientContext;
  return {
    hostId: "host",
    start: (target: PluginQuestionDictation) => startQuestionDictation(client, target),
    subscribe,
    rpc,
    unsubscribe,
    fail: () => receive({ type: "failed", message: "Speech connection lost" }),
    preview(text: string) {
      receive({ type: "started" });
      recorder.onAudio(new Uint8Array([1, 2]));
      receive({ type: "text", text });
    },
  };
}

let emitAudio: DictationAudioSourceConfig["onPcmSegment"];
const startCapture = vi.fn(async () => {});
const stopCapture = vi.fn(async () => {});
vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource: ({ onPcmSegment }: DictationAudioSourceConfig) => ({
    start: async () => {
      await startCapture();
      emitAudio = onPcmSegment;
    },
    stop: stopCapture,
    volume: 0,
    isPaused: false,
  }),
}));

function createDictationClient() {
  let acknowledge: (message: unknown) => void;
  let partial: (message: unknown) => void;
  let dictationId: string;
  return {
    isConnected: true,
    getLastServerInfoMessage: () => null,
    subscribeConnectionStatus: () => () => {},
    on(_event: string, handler: typeof partial) {
      partial = handler;
      return () => {};
    },
    preview(text: string) {
      partial({ type: "dictation_stream_partial", payload: { dictationId, text } });
    },
    subscribeRawMessages(handler: typeof acknowledge) {
      acknowledge = handler;
      return () => {};
    },
    startDictationStream: vi.fn(async (id: string) => {
      dictationId = id;
    }),
    sendDictationStreamChunk(id: string, ackSeq: number) {
      acknowledge({ type: "dictation_stream_ack", payload: { dictationId: id, ackSeq } });
    },
    finishDictationStream: vi.fn(async () => ({ text: "自定义回答" })),
    cancelDictationStream: vi.fn(),
  };
}

// The Markdown engine does not load in this harness; question and option text are covered by
// e2e/browser/question-prompt-pagination.spec.ts. Plain text keeps these tests on the answers.
vi.mock("@/components/markdown/renderer", () => ({
  MarkdownRenderer: ({ text }: { text: string }) => <span>{text}</span>,
}));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

/**
 * A real browser with the real web `EditingTextInput`, because the bug under test lives in the
 * gap between that input and React state: the input owns its text and never replays state, so a
 * card that drops the Other text from state alone keeps showing it while submit ignores it.
 */

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function buildPermission(
  question: Record<string, unknown>,
  following: Record<string, unknown>[] = [],
): PendingPermission {
  return {
    key: "perm-1",
    agentId: "agent-1",
    request: {
      id: "perm-1",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: { questions: [question, ...following] },
    },
  };
}

function mountCard(
  question: Record<string, unknown>,
  following: Record<string, unknown>[] = [],
  live?: ReturnType<typeof liveVoice>,
) {
  const onRespond = vi.fn<(response: AgentPermissionResponse) => void>();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = createDictationClient();
  act(() =>
    root.render(
      <QuestionFormCard
        voice={live}
        client={client as unknown as DaemonClient}
        permission={buildPermission(question, following)}
        onRespond={onRespond}
        isResponding={false}
        responseError={null}
      />,
    ),
  );
  mounted.push({ root, container });

  const view = within(container);
  const otherInput = () =>
    view.getByRole<HTMLInputElement>("textbox", { name: String(question.question) });
  const check = (label: string) =>
    act(() =>
      (
        view.queryByRole("radio", { name: label }) ?? view.getByRole("checkbox", { name: label })
      ).click(),
    );
  const type = (text: string) => {
    const input = otherInput();
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    if (!valueSetter) throw new Error("HTML input value setter is unavailable");
    act(() => {
      valueSetter.call(input, text);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
    });
  };
  const submit = () => act(() => view.getByRole("button", { name: "Submit" }).click());
  const submittedAnswers = (): Record<string, string> => {
    const response = onRespond.mock.calls[0]?.[0];
    if (!response || response.behavior !== "allow") throw new Error("card did not submit");
    return (response.updatedInput as { answers: Record<string, string> }).answers;
  };
  const clickButton = async (name: string) => {
    await act(async () => view.getByRole("button", { name }).click());
  };
  const dictate = async () => {
    await clickButton("Start voice dictation");
    act(() => emitAudio("AAAA"));
  };
  const removeQuestion = () => act(() => root.render(null));
  return {
    check,
    type,
    otherInput,
    submit,
    submittedAnswers,
    view,
    onRespond,
    clickButton,
    client,
    dictate,
    removeQuestion,
  };
}

const multiSelectQuestion = {
  question: "Which fruits do you like?",
  header: "Fruits",
  options: [{ label: "Apple" }, { label: "Banana" }, { label: "Cherry" }],
  multiSelect: true,
  allowOther: true,
};

const singleSelectQuestion = {
  question: "Which provider?",
  header: "Provider",
  options: [{ label: "Claude Code" }, { label: "Codex" }],
  multiSelect: false,
  allowOther: true,
};

describe("QuestionFormCard other answers", () => {
  it("uses the live composer stream and toolbar, then keeps the final answer for editing", async () => {
    const live = liveVoice();
    const card = mountCard(multiSelectQuestion, [], live);
    card.check("Apple");
    card.type("已有");
    await card.clickButton("Start voice dictation");
    expect(card.client.startDictationStream).not.toHaveBeenCalled();
    expect(live.subscribe.mock.calls[0][0].name).toBe("dictation.live");
    const bar = card.view.getByTestId("chatgpt-voice-bar");
    expect(bar.querySelector("canvas")!.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(bar.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      card.otherInput().getBoundingClientRect().bottom,
    );
    act(() => live.preview("实时文字"));
    expect(card.otherInput().value).toBe("已有实时文字");
    expect(card.onRespond).not.toHaveBeenCalled();
    await act(async () => within(bar).getAllByRole("button")[1].click());
    expect(live.rpc.mock.calls.map(([contract]) => contract.name)).toEqual([
      "dictation.audio",
      "dictation.finish",
    ]);
    expect(card.otherInput().value).toBe("已有最终答案");
    expect(card.onRespond).not.toHaveBeenCalled();
    card.submit();
    expect(card.submittedAnswers().Fruits).toBe("Apple, 已有最终答案");
  });

  it("uses the arrow to answer the current question with the final text", async () => {
    const live = liveVoice();
    const card = mountCard(singleSelectQuestion, [], live);
    card.check("Codex");
    await card.clickButton("Start voice dictation");
    act(() => live.preview("部分"));
    await act(async () =>
      within(card.view.getByTestId("chatgpt-voice-bar")).getAllByRole("button")[2].click(),
    );
    expect(card.submittedAnswers().Provider).toBe("最终答案");
    expect(card.onRespond).toHaveBeenCalledOnce();
  });

  it("restores the draft on cancel and releases a live stream when the question disappears", async () => {
    const live = liveVoice();
    const card = mountCard(singleSelectQuestion, [multiSelectQuestion], live);
    card.type("保留");
    await card.clickButton("Start voice dictation");
    act(() => live.preview("临时文字"));
    await card.clickButton("Next");
    expect(card.otherInput().value).toBe("保留临时文字");
    await act(async () =>
      within(card.view.getByTestId("chatgpt-voice-bar")).getAllByRole("button")[0].click(),
    );
    expect(card.otherInput().value).toBe("保留");
    await card.clickButton("Start voice dictation");
    releaseMic.mockClear();
    card.removeQuestion();
    expect(releaseMic).toHaveBeenCalledOnce();
    expect(live.unsubscribe).toHaveBeenCalledTimes(2);
    expect(card.onRespond).not.toHaveBeenCalled();
  });

  it("shows the latest words in a long answer and advances on Enter without sending the form", async () => {
    const live = liveVoice();
    const card = mountCard(singleSelectQuestion, [multiSelectQuestion], live);
    await card.clickButton("Start voice dictation");
    act(() => live.preview("长文本".repeat(200)));
    const editor = card.otherInput();
    expect(editor.scrollTop).toBeGreaterThan(0);
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(card.onRespond).not.toHaveBeenCalled();
    card.check("Apple");
    card.submit();
    expect(card.submittedAnswers()).toMatchObject({ Provider: "最终答案", Fruits: "Apple" });
  });

  it("keeps the draft and unlocks the question if live transcription fails", async () => {
    const live = liveVoice();
    const card = mountCard(singleSelectQuestion, [], live);
    card.type("原文");
    await card.clickButton("Start voice dictation");
    act(() => live.preview("临时"));
    act(() => live.fail());
    expect(card.view.getByText("Speech connection lost")).toBeTruthy();
    expect(card.otherInput().value).toBe("原文");
    card.submit();
    expect(card.submittedAnswers().Provider).toBe("原文");
  });

  it("places the microphone inside the right edge of the answer field", () => {
    const card = mountCard(singleSelectQuestion);
    const input = card.otherInput();
    const frame = input.parentElement!.getBoundingClientRect();
    const mic = card.view.getByRole("button", { name: "Start voice dictation" });
    const button = mic.getBoundingClientRect();
    expect(button.width).toBeGreaterThan(0);
    expect(button.left).toBeGreaterThanOrEqual(input.getBoundingClientRect().right);
    expect(button.right).toBeLessThanOrEqual(frame.right);
    expect(button.top).toBeGreaterThanOrEqual(frame.top);
    expect(button.bottom).toBeLessThanOrEqual(frame.bottom);
  });

  it("inserts dictation as an editable single-select answer without submitting", async () => {
    const card = mountCard(singleSelectQuestion);
    card.check("Codex");
    await card.dictate();
    await card.clickButton("Insert transcription");
    expect(card.otherInput().value).toBe("自定义回答");
    expect(card.view.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(card.onRespond).not.toHaveBeenCalled();
    card.submit();
    expect(card.submittedAnswers().Provider).toBe("自定义回答");
  });

  it("previews speech only on the current question and restores the draft on cancel", async () => {
    const card = mountCard(singleSelectQuestion, [multiSelectQuestion]);
    card.type("保留");
    await card.dictate();
    act(() => card.client.preview("临时文字"));
    expect(card.otherInput().value).toBe("保留 临时文字");
    expect(card.otherInput().readOnly).toBe(true);
    await card.clickButton("Next");
    act(() => card.view.getByTestId("question-form-question-nav-2").click());
    expect(card.otherInput().value).toBe("保留 临时文字");
    stopCapture.mockImplementationOnce(async () => emitAudio("AAAA"));
    await card.clickButton("Cancel dictation");
    expect(card.client.cancelDictationStream).toHaveBeenCalledOnce();
    expect(card.client.startDictationStream).toHaveBeenCalledOnce();
    expect(card.otherInput().value).toBe("保留");
    expect(card.otherInput().readOnly).toBe(false);
    expect(card.onRespond).not.toHaveBeenCalled();
  });

  it("replaces the preview once and preserves typed text and checked options", async () => {
    const card = mountCard(multiSelectQuestion);
    card.check("Apple");
    card.type("已有文字");
    await card.dictate();
    act(() => card.client.preview("自定义"));
    await card.clickButton("Insert transcription");
    expect(card.otherInput().value).toBe("已有文字 自定义回答");
    card.submit();
    expect(card.submittedAnswers().Fruits).toBe("Apple, 已有文字 自定义回答");
  });

  it("cancels the recording if the question is removed remotely", async () => {
    const card = mountCard(singleSelectQuestion);
    await card.dictate();
    card.removeQuestion();
    expect(card.client.cancelDictationStream).toHaveBeenCalledOnce();
    expect(card.onRespond).not.toHaveBeenCalled();
  });

  it("releases the microphone if permission arrives after the question disappears", async () => {
    const card = mountCard(singleSelectQuestion);
    let grant!: () => void;
    const permission = new Promise<void>((resolve) => {
      grant = resolve;
    });
    startCapture.mockReturnValueOnce(permission);
    await card.clickButton("Start voice dictation");
    card.removeQuestion();
    stopCapture.mockClear();
    await act(async () => grant());
    expect(stopCapture).toHaveBeenCalledOnce();
    expect(card.client.startDictationStream).not.toHaveBeenCalled();
  });

  it("keeps a free-text draft when transcription is empty and allows retry", async () => {
    const card = mountCard({ question: "Why?", header: "Reason", options: [] });
    card.type("说明");
    card.client.finishDictationStream.mockResolvedValueOnce({ text: "" });
    await card.dictate();
    await card.clickButton("Insert transcription");
    expect(card.otherInput().value).toBe("说明");
    expect(card.view.getByText(/No transcription was returned/)).toBeTruthy();
    await card.clickButton("Retry dictation");
    expect(card.otherInput().value).toBe("说明 自定义回答");
    card.submit();
    expect(card.submittedAnswers().Reason).toBe("说明 自定义回答");
  });

  it("keeps the Other field's focus ring inside the scrollable question body", () => {
    const card = mountCard(singleSelectQuestion);
    const input = card.otherInput();
    act(() => input.focus());

    const body = card.view.getByTestId("question-form-body");
    body.scrollTop = body.scrollHeight;
    const frame = input.parentElement!;
    const style = getComputedStyle(frame);
    const ring = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    expect(ring).toBeGreaterThan(0);

    const field = frame.getBoundingClientRect();
    const viewport = body.getBoundingClientRect();
    expect(field.left - ring).toBeGreaterThanOrEqual(viewport.left);
    expect(field.right + ring).toBeLessThanOrEqual(viewport.right);
    expect(field.bottom + ring).toBeLessThanOrEqual(viewport.bottom);
  });

  it("keeps checked options when the other answer is typed afterwards (multi-select)", () => {
    const card = mountCard(multiSelectQuestion);

    card.check("Apple");
    card.check("Cherry");
    card.type("durian");
    card.submit();

    expect(card.submittedAnswers()).toEqual({
      Fruits: "Apple, Cherry, durian",
      "Which fruits do you like?": "Apple, Cherry, durian",
    });
  });

  it("keeps the typed other answer when options are checked afterwards (multi-select)", () => {
    const card = mountCard(multiSelectQuestion);

    card.type("durian");
    card.check("Apple");
    card.check("Banana");

    expect(card.otherInput().value).toBe("durian");
    card.submit();
    expect(card.submittedAnswers()).toEqual({
      Fruits: "Apple, Banana, durian",
      "Which fruits do you like?": "Apple, Banana, durian",
    });
  });

  it("replaces the selected option with the typed other answer (single-select)", () => {
    const card = mountCard(singleSelectQuestion);

    card.check("Codex");
    card.type("OpenCode");
    card.submit();

    expect(card.submittedAnswers()).toEqual({
      Provider: "OpenCode",
      "Which provider?": "OpenCode",
    });
  });

  it("clears the typed other answer on screen when an option is picked afterwards (single-select)", () => {
    const card = mountCard(singleSelectQuestion);

    card.type("OpenCode");
    card.check("Codex");

    expect(card.otherInput().value).toBe("");
    card.submit();
    expect(card.submittedAnswers()).toEqual({
      Provider: "Codex",
      "Which provider?": "Codex",
    });
  });
});

describe("QuestionFormCard explicit navigation", () => {
  it("keeps a picked option visible until Next and submits only on Submit", () => {
    const card = mountCard(singleSelectQuestion, [multiSelectQuestion]);
    card.check("Codex");
    expect(card.view.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(card.onRespond).not.toHaveBeenCalled();
    act(() => card.view.getByRole("button", { name: "Next" }).click());
    card.check("Apple");
    expect(card.onRespond).not.toHaveBeenCalled();
    card.submit();
    expect(card.submittedAnswers()).toEqual({
      Provider: "Codex",
      "Which provider?": "Codex",
      Fruits: "Apple",
      "Which fruits do you like?": "Apple",
    });
  });

  it("opens the next question at the top after scrolling down the previous one", () => {
    const tall = (question: string) => ({
      question,
      header: question,
      options: Array.from({ length: 40 }, (_, i) => ({ label: `${question} option ${i}` })),
      multiSelect: false,
    });
    const card = mountCard(tall("First tall"), [tall("Second tall")]);
    const body = () => card.view.getByTestId("question-form-body");
    card.check("First tall option 0");
    act(() => {
      body().scrollTop = 500;
    });
    act(() => card.view.getByRole("button", { name: "Next" }).click());
    expect(body().scrollTop).toBe(0);
  });

  it("keeps both answers when two questions share a header", () => {
    const card = mountCard(
      {
        question: "Did the check pass?",
        header: "Check",
        options: [{ label: "Passed" }, { label: "Something failed" }],
        multiSelect: false,
      },
      [
        {
          question: "Roll it out?",
          header: "Check",
          options: [{ label: "Yes" }, { label: "Not yet" }],
          multiSelect: false,
        },
      ],
    );
    card.check("Passed");
    act(() => card.view.getByRole("button", { name: "Next" }).click());
    card.check("Not yet");
    card.submit();
    expect(card.submittedAnswers()).toMatchObject({
      "Did the check pass?": "Passed",
      "Roll it out?": "Not yet",
    });
  });

  it("selects an option when its description is clicked without submitting", () => {
    const card = mountCard({
      ...singleSelectQuestion,
      options: [{ label: "Codex", description: "Use this provider" }],
    });
    act(() => card.view.getByText("Use this provider").click());
    expect(card.view.getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(card.onRespond).not.toHaveBeenCalled();
  });
});
