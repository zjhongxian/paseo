import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { promises as fs } from "node:fs";
const execute = promisify(execFile);
async function git(cwd: string, args: string[], allowed: number[] = []) {
  try {
    const { stdout } = await execute(
      "git",
      args[0] === "ls-files" ? ["--literal-pathspecs", ...args] : args,
      {
        cwd,
        windowsHide: true,
        timeout: 10000,
        env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" },
      },
    );
    return stdout.trimEnd();
  } catch (e) {
    const err = e as Error & { code: number; stderr?: string };
    if (allowed.includes(err.code)) return null;
    if (
      args[0] === "rev-parse" &&
      args[1] === "--show-toplevel" &&
      err.code === 128 &&
      err.stderr?.includes("not a git repository")
    )
      return null;
    throw Error("Git 检查失败：" + (err.stderr || err.message).slice(0, 350), { cause: e });
  }
}
async function appendRule(target: string, rule: string) {
  let old = "";
  try {
    const s = await fs.lstat(target);
    if (!s.isFile()) throw Error("忽略文件必须是普通文件");
    old = await fs.readFile(target, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  if (old.split(/\r?\n/).includes(rule)) return;
  const eol = old.includes("\r\n") ? "\r\n" : "\n";
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.appendFile(target, (old && !old.endsWith("\n") ? eol : "") + rule + eol);
}
export async function ensureIgnored(root: string, file: string, choice?: "project" | "local") {
  const top = await git(root, ["rev-parse", "--show-toplevel"]);
  if (!top) return true;
  // Git expands Windows 8.3 aliases, while the daemon may keep the original spelling.
  const prefix = await git(root, ["rev-parse", "--show-prefix"]);
  const rel = (prefix ?? "") + path.relative(root, file).split(path.sep).join("/");
  if (rel.startsWith("../") || path.isAbsolute(rel) || /[\r\n]/.test(rel))
    throw Error("配置路径不在仓库内");
  if (await git(top, ["ls-files", "--", rel]))
    throw Error("配置文件已被 Git 跟踪。请先自行处理跟踪状态，草稿已保留。");
  const ignored = async () => (await git(top, ["check-ignore", "-q", "--", rel], [1])) !== null;
  if (await ignored()) return true;
  if (!choice) return false;
  if (choice === "project")
    await appendRule(path.join(root, ".gitignore"), "/.paseo/script-buttons.json");
  else {
    const exclude = await git(root, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "info/exclude",
    ]);
    if (!exclude) throw Error("无法定位本地忽略文件");
    await appendRule(exclude, "/" + rel.replace(/[\\*?[\]]/g, "\\$&"));
  }
  if (!(await ignored()))
    throw Error("忽略规则未生效，请检查仓库中优先级更高的规则。配置没有写入。");
  return true;
}
