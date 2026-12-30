import path from "node:path";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Button } from "../shared/contracts.js";
import { resolveFile } from "./projects.js";
const win = process.platform === "win32";
export interface Launch {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}
function shell(text: string): Launch {
  return win
    ? {
        file: process.env.ComSpec || "cmd.exe",
        args: ["/d", "/v:off", "/s", "/c", '"' + text + '"'],
        windowsVerbatimArguments: true,
      }
    : { file: "/bin/sh", args: ["-c", text] };
}
export async function launchSpec(cwd: string, action: Button["action"]): Promise<Launch> {
  if (action.type === "command") return shell(action.text);
  const file = await resolveFile(cwd, action.path);
  const args = action.args;
  const ext = path.extname(file).toLowerCase();
  if ([".bat", ".cmd"].includes(ext)) {
    if (!win) throw Error("此脚本需要 Windows 主机");
    const tokens = [file, ...args];
    if (tokens.some((t) => t.includes("\0") || /["%\r\n]/.test(t)))
      throw Error("批处理参数包含不支持的双引号或百分号，请使用命令模式");
    return shell(tokens.map((t) => '"' + t + '"').join(" "));
  }
  if (ext === ".ps1")
    return {
      file: win ? "powershell.exe" : "pwsh",
      args: ["-NoLogo", "-NoProfile", "-File", file, ...args],
    };
  if (ext === ".sh") return { file: win ? "bash.exe" : "/bin/sh", args: [file, ...args] };
  if (ext === ".bash") return { file: "bash", args: [file, ...args] };
  if ([".js", ".mjs", ".cjs"].includes(ext)) return { file: "node", args: [file, ...args] };
  if (ext === ".py") return { file: win ? "python" : "python3", args: [file, ...args] };
  return { file, args };
}
export function startBackground(spec: Launch, cwd: string) {
  return spawn(spec.file, spec.args, {
    cwd,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    detached: !win,
    stdio: ["ignore", "pipe", "pipe"],
  });
}
export async function terminate(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw Error("无法确定进程");
  if (win) {
    try {
      await promisify(execFile)(
        path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"),
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true, timeout: 7000 },
      );
    } catch (e) {
      throw Error(
        "Windows 无法停止任务及子进程，请检查主机权限并重试。进程 " +
          pid +
          "，错误码 " +
          (e as NodeJS.ErrnoException).code,
        { cause: e },
      );
    }
  } else {
    try {
      process.kill(-pid, "SIGTERM");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err;
    }
  }
}
