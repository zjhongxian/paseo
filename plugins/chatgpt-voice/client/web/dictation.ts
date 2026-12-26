import type { PluginClientContext, PluginComposer, PluginHostProps } from "@getpaseo/plugin/client";
import { appendAudio, finishDictation, liveDictation } from "../../shared/live.js";
import { LiveText } from "../../shared/live-text.js";
import { type Bar, showBar } from "./bar.js";
import { type ComposerDom, cursorIn, pressSend, promptIn } from "./composer-dom.js";
import { isLocalHost } from "./local-host.js";
import { startRecorder, toBase64 } from "./recorder.js";

export interface DictationOptions {
  client: PluginClientContext;
  dom: ComposerDom;
  theme: PluginHostProps["theme"];
  hostId: string;
  /** The composer as of now; the object changes with every keystroke. */
  composer(): PluginComposer;
  onError(message: string): void;
}

type Ending = "keep" | "send";

// A function, because phones load this module too and have no `navigator.language`.
function labels() {
  return navigator.language.startsWith("zh")
    ? { cancel: "取消听写", stop: "停止并保留文字", send: "停止并发送" }
    : { cancel: "Cancel dictation", stop: "Stop and keep the text", send: "Stop and send" };
}

let active: Dictation | null = null;

/** Starts dictating into the composer, or stops and keeps the text when it already does. */
export function toggleDictation(options: DictationOptions): void {
  if (active) void active.finish("keep");
  else active = new Dictation(options);
}

/** Ends the dictation of a composer that is going away, and keeps its text. */
export function leaveComposer(root: HTMLElement): void {
  if (active?.root === root) void active.finish("keep");
}

export function stopDictation(): void {
  active?.dispose();
}

class Dictation {
  readonly root: HTMLElement;
  private readonly sessionId = crypto.randomUUID();
  private readonly text: LiveText;
  private readonly bar: Bar;
  private readonly unsubscribe: () => void;
  private stopRecorder: (() => void) | null = null;
  private audio: Uint8Array[] = [];
  private sending: Promise<void> | null = null;
  private started = false;
  private finishing = false;
  private disposed = false;

  constructor(private readonly options: DictationOptions) {
    const { client, dom } = options;
    this.root = dom.root;
    const prompt = options.composer().prompt;
    this.text = new LiveText(prompt, cursorIn(dom.root, prompt));
    this.bar = showBar({
      toolbar: dom.toolbar,
      theme: options.theme,
      labels: labels(),
      onCancel: () => this.cancel(),
      onStop: () => void this.finish("keep"),
      onSend: () => void this.finish("send"),
      onHidden: () => void this.finish("keep"),
    });
    window.addEventListener("keydown", this.onKeyDown, true);
    this.unsubscribe = client.subscribe(
      liveDictation,
      { sessionId: this.sessionId, lowerOtherApps: isLocalHost(options.hostId) },
      (event) => {
        if (this.disposed) return;
        if (event.type === "text") this.show(event.text);
        else if (event.type === "failed") this.fail(event.message);
        else {
          if (this.started) this.text.restart();
          this.started = true;
          this.flush();
        }
      },
      { onClosed: ({ error }) => this.fail(error?.message ?? "Dictation stopped.") },
    );
    void this.record();
  }

  async finish(ending: Ending): Promise<void> {
    if (this.finishing || this.disposed) return;
    this.finishing = true;
    this.bar.setBusy();
    this.stopRecording();
    try {
      this.flush();
      while (this.sending) await this.sending;
      const { text } = await this.options.client.rpc(finishDictation, {
        sessionId: this.sessionId,
      });
      if (this.disposed) return;
      const prompt = this.show(text);
      this.dispose();
      if (ending === "send" && prompt.trim() && (await pressSend(this.root, prompt))) return;
      if (this.root.isConnected && this.options.dom.toolbar.offsetWidth > 0) await this.focus();
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** Releases everything. The prompt keeps the text it shows. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (active === this) active = null;
    window.removeEventListener("keydown", this.onKeyDown, true);
    this.stopRecording();
    this.unsubscribe();
    this.bar.remove();
  }

  private stopRecording(): void {
    this.stopRecorder?.();
    this.stopRecorder = null;
  }

  private cancel(): void {
    if (this.disposed) return;
    const prompt = this.text.cancel();
    this.dispose();
    this.options.composer().setPrompt(prompt);
    void this.focus();
  }

  private fail(message: string): void {
    if (this.disposed) return;
    this.dispose();
    this.options.onError(message);
  }

  private focus(): Promise<void> {
    const { cursor } = this.text;
    return this.options
      .composer()
      .focus({ selection: { start: cursor, end: cursor } })
      .catch(() => {}); // The user moved on; the text is already in the prompt.
  }

  private show(heard: string): string {
    const composer = this.options.composer();
    const prompt = this.text.update(heard, promptIn(this.root) ?? composer.prompt);
    composer.setPrompt(prompt);
    return prompt;
  }

  private async record(): Promise<void> {
    try {
      const stop = await startRecorder({
        onLevel: (level) => this.bar.addLevel(level),
        onAudio: (pcm) => {
          this.audio.push(pcm);
          this.flush();
        },
      });
      // The user may have stopped while the browser asked for permission.
      if (this.disposed || this.finishing) stop();
      else this.stopRecorder = stop;
    } catch {
      this.fail(
        "Paseo cannot use the microphone. Check that one is connected and allowed in the system settings.",
      );
    }
  }

  /** Sends one request at a time, so audio arrives in order and piles up only while waiting. */
  private flush(): void {
    if (!this.started || this.sending || this.disposed || this.audio.length === 0) return;
    const audio = toBase64(this.audio);
    this.audio = [];
    this.sending = this.send(audio).finally(() => {
      this.sending = null;
      this.flush();
    });
  }

  private async send(audio: string): Promise<void> {
    try {
      await this.options.client.rpc(appendAudio, { sessionId: this.sessionId, audio });
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    }
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    const { target } = event;
    const ours =
      target === document.body ||
      (target instanceof Node && (this.root.contains(target) || this.bar.element.contains(target)));
    if (!ours || event.isComposing) return;
    if (event.key === "Escape") this.cancel();
    else if (event.key === "Enter" && !event.shiftKey) void this.finish("send");
    else return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
}
