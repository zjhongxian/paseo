import { spawnProcess } from "@getpaseo/plugin/server";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { VOLUME_HELPER } from "./volume-helper.js";

const MAX_RESTARTS = 3;
const CLOSE_TIMEOUT_MS = 2_000;

/** The part of a child process that the ducker uses. */
export interface HelperProcess {
  stdin: Writable;
  stdout: Readable;
  stderr: Readable;
  once(event: "error" | "close", listener: () => void): unknown;
}

export interface VolumeDucker {
  /** Lowers other apps to a percentage of their volume until the returned function runs. */
  duck(percent: number): () => void;
  /** Restores the volumes and stops. */
  close(): Promise<void>;
}

/**
 * Runs the helper all the time, because Windows PowerShell needs seconds to start. Problems are
 * logged and never stop a dictation.
 */
export function startVolumeDucker(
  launch: () => Promise<HelperProcess> = launchHelper,
): VolumeDucker {
  const holders = new Map<symbol, number>();
  let helper: HelperProcess | undefined;
  let closed = false;
  let restarts = 0;

  const send = (command: string) => {
    if (helper?.stdin.writable) helper.stdin.write(`${command}\n`);
  };
  const run = async (): Promise<void> => {
    let ready = false;
    try {
      const child = await launch();
      const ended = new Promise<void>((resolve) => {
        child.once("error", resolve);
        child.once("close", resolve);
      });
      child.stdin.on("error", () => {}); // It ended; `ended` handles that.
      child.stdout.on("data", () => {
        ready = true;
      });
      child.stderr.on("data", (data: Buffer) => {
        console.error(`[chatgpt-voice] Volume: ${String(data).trim()}`);
      });
      helper = child;
      if (closed) child.stdin.end();
      const [percent] = [...holders.values()].slice(-1);
      if (percent !== undefined) send(`duck ${percent}`);
      await ended;
    } catch (error) {
      console.error(`[chatgpt-voice] Volume: ${error instanceof Error ? error.message : error}`);
    }
    helper = undefined;
    if (closed) return;
    // One that never got ready is blocked on this machine and would fail again.
    if (!ready || restarts >= MAX_RESTARTS) {
      console.error("[chatgpt-voice] Other apps keep their volume while dictating.");
      return;
    }
    restarts += 1;
    await run();
  };
  const running = run();

  return {
    duck(percent) {
      const holder = Symbol("dictation");
      holders.set(holder, percent);
      if (holders.size === 1) send(`duck ${percent}`);
      return () => {
        if (holders.delete(holder) && holders.size === 0) send("restore");
      };
    },
    async close() {
      closed = true;
      helper?.stdin.end();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLOSE_TIMEOUT_MS);
      });
      await Promise.race([running, timeout]);
      clearTimeout(timer);
    },
  };
}

async function launchHelper(): Promise<HelperProcess> {
  const paseoHome = process.env.PASEO_HOME || join(homedir(), ".paseo");
  const directory = join(paseoHome, "plugin-data", "chatgpt-voice");
  const script = join(directory, "volume-helper.ps1");
  await mkdir(directory, { recursive: true });
  await writeFile(script, VOLUME_HELPER);
  const powershell = join(
    process.env.SystemRoot || "C:\\Windows",
    "System32\\WindowsPowerShell\\v1.0\\powershell.exe",
  );
  const child = spawnProcess(
    powershell,
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      join(directory, "lowered-volumes.tsv"),
      // The desktop app runs the daemon with its own executable.
      basename(process.execPath, ".exe"),
    ],
    { stdio: ["pipe", "pipe", "pipe"] },
  );
  // The types cannot tell that all three are pipes.
  return child as typeof child & HelperProcess;
}
