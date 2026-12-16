import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

export async function codexStoreInstallLocation(): Promise<string | null> {
  const root = process.env.SystemRoot;
  if (!root) return null;
  const shell = path.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const { stdout } = await promisify(execFile)(
      shell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-AppxPackage OpenAI.Codex).InstallLocation",
      ],
      { windowsHide: true, timeout: 5000 },
    );
    return stdout.trim() || null;
  } catch {
    return null;
  }
}
