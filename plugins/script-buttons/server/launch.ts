import path from "node:path";
import { stat } from "node:fs/promises";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { isScript, type Button } from "../shared/contracts.js";
import { resolveFile } from "./projects.js";
const win = process.platform === "win32";
export interface Launch {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
  env?: Record<string, string>;
}

// ShellExecute accepts a single Windows argument string. Backslashes immediately
// before a quote, including the closing quote, need an extra level of escaping.
function quoteArgument(value: string) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

// Pass the path separately from PowerShell code, even for files with shell metacharacters.
const shellExecute = [
  "$ErrorActionPreference = 'Stop'",
  "$start = New-Object System.Diagnostics.ProcessStartInfo",
  "$start.UseShellExecute = $true",
  "$start.FileName = $env:PASEO_BUTTON_FILE",
  "$start.Arguments = $env:PASEO_BUTTON_ARGS",
  "$env:PASEO_BUTTON_FILE = $null",
  "$env:PASEO_BUTTON_ARGS = $null",
  "$child = [System.Diagnostics.Process]::Start($start)",
].join("; ");

async function resolveOpenTarget(cwd: string, selected: string, directory: boolean) {
  if (!path.isAbsolute(selected)) return resolveFile(cwd, selected, directory);
  const absolute = path.normalize(selected);
  const info = await stat(absolute);
  if (directory ? !info.isDirectory() : !info.isFile())
    throw Error(directory ? "请选择一个文件夹" : "请选择一个文件，不能选择目录");
  return absolute;
}

function windowsShell(file: string, args: string[]): Launch {
  return {
    file: path.join(
      process.env.SystemRoot || "C:\\Windows",
      "System32",
      "WindowsPowerShell",
      "v1.0",
      "powershell.exe",
    ),
    args: ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", shellExecute + "; exit 0"],
    env: { PASEO_BUTTON_FILE: file, PASEO_BUTTON_ARGS: args.map(quoteArgument).join(" ") },
  };
}
export async function defaultAppSpec(
  cwd: string,
  selected: string,
  directory = false,
  args: string[] = [],
): Promise<Launch> {
  const file = await resolveOpenTarget(cwd, selected, directory);
  if (win) return windowsShell(file, args);
  return { file: process.platform === "darwin" ? "/usr/bin/open" : "xdg-open", args: [file] };
}

export async function openWithDefaultApp(
  cwd: string,
  selected: string,
  directory = false,
  args: string[] = [],
) {
  const spec = await defaultAppSpec(cwd, selected, directory, args);
  try {
    await promisify(execFile)(spec.file, spec.args, {
      cwd,
      windowsHide: true,
      env: spec.env ? { ...process.env, ...spec.env } : process.env,
    });
  } catch (cause) {
    throw Error(
      directory
        ? "无法打开文件夹：" + selected
        : "无法打开文件，请检查系统默认应用和文件关联：" + selected,
      { cause },
    );
  }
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
  if (action.type !== "file" || !isScript(action.path))
    throw Error("仅支持脚本文件。请用“打开文件”启动 EXE 和快捷方式。");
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
  throw Error("不支持执行此文件，请改用“打开文件”。");
}
export function startBackground(spec: Launch, cwd: string) {
  return spawn(spec.file, spec.args, {
    cwd,
    windowsHide: true,
    env: spec.env ? { ...process.env, ...spec.env } : process.env,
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
