const NO_SPACE_AROUND = /[\s\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\u3000-\u303f\uff00-\uffef]/u;

/** Joins two pieces of speech, with a space only where the script uses one. */
export function joinSpeech(left: string, right: string): string {
  if (!left || !right) return left + right;
  const last = [...left].at(-1) ?? "";
  const first = [...right][0] ?? "";
  const spaced = !NO_SPACE_AROUND.test(last) && !NO_SPACE_AROUND.test(first);
  return left + (spaced ? " " : "") + right;
}

function commonPrefixLength(a: string, b: string): number {
  let length = 0;
  while (length < a.length && a[length] === b[length]) length += 1;
  return length;
}

/** Keeps the recognized text inside a prompt the user may edit at the same time. */
export class LiveText {
  private readonly written: Set<string>;
  private before: string;
  private after: string;
  private heard = "";
  /** Recognized text that already became ordinary prompt text. */
  private settled = "";

  constructor(prompt: string, cursor: number) {
    this.before = prompt.slice(0, cursor);
    this.after = prompt.slice(cursor);
    this.written = new Set([prompt]);
  }

  /** The prompt that shows `heard`. `current` is the prompt on screen, possibly edited. */
  update(heard: string, current: string): string {
    // `current` can lag behind our own writes, so only an unknown value is an edit.
    if (!this.written.has(current)) {
      this.before = current;
      this.after = "";
      this.settled = this.heard;
    }
    this.heard = heard;
    return this.compose();
  }

  /** Keeps what is on screen and starts over, for a new recognition session. */
  restart(): void {
    this.before = this.head();
    this.heard = "";
    this.settled = "";
  }

  /** The prompt without the text being dictated. */
  cancel(): string {
    return this.before + this.after;
  }

  get cursor(): number {
    return this.head().length;
  }

  private head(): string {
    const fresh = this.heard.slice(commonPrefixLength(this.heard, this.settled));
    return this.settled ? this.before + fresh : joinSpeech(this.before, fresh);
  }

  private compose(): string {
    const prompt = joinSpeech(this.head(), this.after);
    this.written.add(prompt);
    return prompt;
  }
}
