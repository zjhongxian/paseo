import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import type { Clipboard } from "electron";

const run = promisify(execFile);

export async function runWindowsSnippingTool(): Promise<void> {
  const tool = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "SnippingTool.exe");
  await run(tool, ["/clip"]);
}

export async function readClipboardPng(clipboard: Clipboard): Promise<Buffer | null> {
  const item = (await clipboard.read()).find((entry) => entry.types.includes("image/png"));
  if (!item) return null;
  const png = await item.getType("image/png");
  return png.size ? Buffer.from(await png.arrayBuffer()) : null;
}

// The clipboard is shared by all windows. Only the window that launched the
// interactive tool may receive the result, and Escape leaves the old PNG intact.
export function createScreenSnip({
  runTool,
  readPng,
}: {
  runTool: () => Promise<void>;
  readPng: () => Promise<Buffer | null>;
}) {
  let active = false;
  return async (): Promise<Uint8Array | null> => {
    if (active) return null;
    active = true;
    try {
      const previous = await readPng();
      await runTool();
      const png = await readPng();
      if (!png || previous?.equals(png)) return null;
      return png;
    } finally {
      active = false;
    }
  };
}
