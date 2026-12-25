import { SAMPLE_RATE } from "../../shared/live.js";

const FRAME_SAMPLES = 2048;

export interface RecorderHandlers {
  onAudio(pcm: Uint8Array): void;
  /** Loudness from 0 to 1, about 12 times a second. */
  onLevel(level: number): void;
}

/** Records the default microphone until the returned function runs. */
export async function startRecorder(handlers: RecorderHandlers): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      noiseSuppression: true,
      echoCancellation: true,
      autoGainControl: true,
    },
  });
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  const source = context.createMediaStreamSource(stream);
  // Paseo's own dictation uses this node too. A worklet would need a script URL of its own.
  const processor = context.createScriptProcessor(FRAME_SAMPLES, 1, 1);
  processor.onaudioprocess = (event) => {
    const samples = event.inputBuffer.getChannelData(0);
    const pcm = new Int16Array(samples.length);
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index] ?? 0));
      pcm[index] = sample * 32767;
      sum += sample * sample;
    }
    handlers.onLevel(Math.min(1, Math.sqrt(sum / samples.length) * 6));
    handlers.onAudio(new Uint8Array(pcm.buffer));
  };
  source.connect(processor);
  processor.connect(context.destination);
  await context.resume();

  return () => {
    processor.onaudioprocess = null;
    processor.disconnect();
    source.disconnect();
    for (const track of stream.getTracks()) track.stop();
    void context.close();
  };
}

export function toBase64(chunks: readonly Uint8Array[]): string {
  let binary = "";
  for (const chunk of chunks) for (const byte of chunk) binary += String.fromCharCode(byte);
  return btoa(binary);
}
