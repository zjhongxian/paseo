import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash, randomUUID } from "node:crypto";
import type { PaseoWorkspace } from "./sdk.js";
import { ConfigSchema, StoredConfigSchema, type Config, type Button } from "../shared/contracts.js";
import { ensureIgnored } from "./git-ignore.js";

export interface Project {
  workspaceId: string;
  root: string;
  cwd: string;
}
export function project(
  w: Pick<PaseoWorkspace, "id" | "projectRootPath" | "projectId" | "workspaceDirectory">,
): Project {
  if (!w.workspaceDirectory || !path.isAbsolute(w.workspaceDirectory))
    throw Error("当前工作区没有可用的目录");
  if (w.projectId && !w.projectRootPath) throw Error("项目根目录暂不可用，请重试");
  return {
    workspaceId: w.id,
    root: w.projectRootPath || w.workspaceDirectory,
    cwd: w.workspaceDirectory,
  };
}
const hash = (input: string) => createHash("sha256").update(input).digest("hex");
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const relativeConfig = ".paseo/script-buttons.json";
async function stat(file: string) {
  try {
    return await fs.lstat(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
}
function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  if (rel === ".." || rel.startsWith(".." + path.sep) || path.isAbsolute(rel))
    throw Error("路径超出工作区");
}
export async function resolveFile(cwd: string, file: string, dir = false) {
  if (!dir && !file.trim()) throw Error("请选择脚本文件");
  if (
    path.isAbsolute(file) ||
    file.includes("\0") ||
    /^[A-Za-z]:|[\r\n]/.test(file) ||
    file.split(/[\\/]/).includes("..")
  )
    throw Error("请使用工作区内的相对路径");
  const base = await fs.realpath(cwd);
  const resolved = await fs.realpath(path.resolve(base, file));
  inside(base, resolved);
  const s = await fs.stat(resolved);
  if (dir ? !s.isDirectory() : !s.isFile()) throw Error(dir ? "请选择目录" : "请选择脚本文件");
  return resolved;
}
export async function browseFiles(cwd: string, dir: string) {
  const entries = await fs.readdir(await resolveFile(cwd, dir, true), { withFileTypes: true });
  return entries
    .filter((e) => (e.isFile() || e.isDirectory()) && ![".git", "node_modules"].includes(e.name))
    .map((e) => ({ name: e.name, dir: e.isDirectory() }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}
export async function readConfig(root: string) {
  const file = path.join(root, relativeConfig);
  if (!(await fs.stat(root)).isDirectory()) throw Error("找不到项目目录");
  const folder = await stat(path.dirname(file));
  if (folder && !folder.isDirectory()) throw Error(".paseo 必须是项目中的真实目录");
  const s = await stat(file);
  if (!s) return { revision: "new", config: { version: 1, buttons: [] } as Config };
  if (!s.isFile() || s.size > 256 * 1024) throw Error("配置应为不超过 256 KiB 的普通文件");
  const raw = await fs.readFile(file, "utf8");
  try {
    return {
      revision: hash(raw),
      config: StoredConfigSchema.parse(JSON.parse(raw.replace(/^\uFEFF/, ""))),
    };
  } catch (e) {
    throw Error(relativeConfig + " 无法读取，请修复后刷新。" + message(e).slice(0, 300), {
      cause: e,
    });
  }
}
export async function persist(
  root: string,
  revision: string,
  config: Config,
  choice?: "local" | "project",
) {
  const file = path.join(root, relativeConfig);
  const data = JSON.stringify(ConfigSchema.parse(config), null, 2) + "\n";
  if (Buffer.byteLength(data) > 256 * 1024) throw Error("配置超过 256 KiB，请精简命令");
  const check = async () => {
    if ((await readConfig(root)).revision !== revision)
      throw Error("配置已被修改，请保留草稿并刷新列表后重试");
  };
  await check();
  if (!(await ensureIgnored(root, file, choice))) return false;
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
    await check();
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return true;
}
// Trust belongs to this host. A copied project must not be able to bring its own approval.
export class Trust {
  constructor(
    private readonly home = path.join(
      process.env.PASEO_HOME || path.join(os.homedir(), ".paseo"),
      "script-buttons-trust",
    ),
  ) {}
  private file(root: string, b: Button) {
    return path.join(
      this.home,
      hash(JSON.stringify([root, b.id, b.label, b.action, b.mode])) + ".ok",
    );
  }
  async approved(root: string, b: Button) {
    return (await stat(this.file(root, b)))?.isFile() === true;
  }
  async approve(root: string, b: Button) {
    await fs.mkdir(this.home, { recursive: true, mode: 0o700 });
    const file = this.file(root, b);
    if (!(await this.approved(root, b))) await fs.writeFile(file, "1", { flag: "wx", mode: 0o600 });
  }
}
export class Serial {
  private entries = new Map<string, Promise<unknown>>();
  async with<T>(key: string, fn: () => Promise<T>) {
    const prev = this.entries.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.entries.set(key, next);
    try {
      return await next;
    } finally {
      if (this.entries.get(key) === next) this.entries.delete(key);
    }
  }
}
