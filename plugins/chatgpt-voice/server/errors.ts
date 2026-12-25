/** An error whose message is safe to show in Paseo: never put credentials or audio in it. */
export class DictationError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}
