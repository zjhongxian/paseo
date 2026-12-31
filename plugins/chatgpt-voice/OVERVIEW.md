# ChatGPT voice

Live dictation in the Paseo composer, with the ChatGPT sign-in of the local Codex app. Words appear in the prompt while you speak.

## Use

Press the microphone in any composer, or Ctrl+D (Cmd+D on macOS).

- Stop, or the same shortcut: keep the text and go on editing.
- Send, or Enter: keep the text and send it.
- Cancel, or Escape: remove the dictated text. A running agent is not stopped.

You can edit the prompt while dictating. Leaving the composer stops the recording and keeps the text.

The microphone in a question's text field opens the same live editor. Stop keeps the answer for editing. The arrow or Enter advances to the next question or submits the last one. Cancel restores the answer you started with. The chat draft stays separate.

## Setup

Sign in to Codex with ChatGPT, then turn on ChatGPT live dictation in the host's Voice settings. The language comes from dictation in the same settings.

It works in the desktop app and in browsers. Phones keep Paseo's own dictation, which can also use ChatGPT: set it to OpenAI with base URL `http://127.0.0.1:8788/v1` and any long random API key. The plugin reads the key back from the Paseo configuration. Set it back to Local before turning this plugin off.

## Volume of other apps

On Windows, the desktop app lowers other apps to 20% while you dictate to the host on the same computer, and restores them when the microphone stops. Change or turn this off in the same Voice settings. Browsers and remote hosts never change a volume.

If Paseo is killed meanwhile, volumes return the next time it starts. A volume you change yourself while dictating stays.

## Data and limits

- Reads the Codex sign-in file and the Paseo configuration. It never changes either file.
- Sends audio to `chatgpt.com`. Its replies list a 30 day lifetime for each recording.
- Does not log recordings, transcripts, or credentials.
- The ChatGPT routes are undocumented and can change or stop working without notice.
- When the sign-in expires, open Codex once to renew it.
- The microphone button is found by its icon. If a Paseo update changes the composer, Paseo's own dictation runs instead.
