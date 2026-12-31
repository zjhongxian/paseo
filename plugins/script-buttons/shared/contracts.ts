import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

const singleLine = (s: string) => !s.includes("\0") && !/[\r\n]/.test(s);
const line = z.string().trim().min(1).max(8192).refine(singleLine);
const runMode = z.enum(["open", "terminal", "background", "external"]);
export const modeNames = {
  open: "系统默认应用",
  terminal: "内置终端",
  background: "后台运行",
  external: "独立终端",
};
export const scriptExtensions = ["cmd", "bat", "ps1", "sh", "bash", "js", "cjs", "mjs", "py"];
export function isScript(file: string) {
  const extension = /\.([^./\\]+)$/.exec(file.trim())?.[1];
  return !!extension && scriptExtensions.includes(extension.toLowerCase());
}
export function isProgram(file: string) {
  return /\.(exe|lnk)$/i.test(file.trim());
}
const definition = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  label: line.max(80),
  icon: line.max(64),
  mode: runMode,
  action: z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("file"),
      path: line,
      args: z.array(z.string().max(4096).refine(singleLine)).max(128),
    }),
    z.strictObject({ type: z.literal("folder"), path: line }),
    z.strictObject({ type: z.literal("command"), text: line }),
  ]),
});
export const ButtonSchema = definition.refine(({ mode, action }) => {
  if (action.type === "folder") return mode === "open";
  if (action.type === "command") return mode === "terminal" || mode === "background";
  if (mode === "open") return !action.args.length || isProgram(action.path);
  return isScript(action.path);
}, "操作类型、文件或执行方式不匹配");
export const ConfigSchema = z
  .strictObject({ version: z.literal(1), buttons: z.array(ButtonSchema).max(200) })
  .refine((x) => new Set(x.buttons.map((b) => b.id)).size === x.buttons.length, "按钮标识重复");
// Read old program entries as file associations. New script submissions still use
// the strict schema above, including when a caller bypasses the editor.
export const StoredConfigSchema = z
  .object({
    buttons: z.array(definition).transform((buttons) =>
      buttons.map((button) => {
        if (
          button.action.type === "file" &&
          button.mode !== "external" &&
          isProgram(button.action.path)
        ) {
          button.mode = "open";
        }
        return button;
      }),
    ),
    version: z.literal(1),
  })
  .strict()
  .pipe(ConfigSchema);
export type Button = z.infer<typeof ButtonSchema>;
export type Config = z.infer<typeof ConfigSchema>;
const context = { workspaceId: z.string().min(1) };
const revision = { ...context, revision: z.string() };
const target = { ...revision, id: z.string() };
const run = z.object({
  id: z.string(),
  runId: z.string(),
  label: z.string(),
  mode: runMode,
  state: z.enum(["starting", "running", "stopping", "success", "failed", "stopped", "unknown"]),
  started: z.number(),
  ended: z.number().optional(),
  exit: z.number().nullable().optional(),
  terminalId: z.string().optional(),
  error: z.string().optional(),
});
export type Run = z.infer<typeof run>;
export function active(r?: Run) {
  return !!r && !["success", "failed", "stopped"].includes(r.state);
}
export const states: Record<Run["state"], string> = {
  starting: "启动中",
  running: "运行中",
  stopping: "停止中",
  success: "成功",
  failed: "失败",
  stopped: "已停止",
  unknown: "状态未知",
};
const snapshot = z.object({
  ...revision,
  root: z.string(),
  cwd: z.string(),
  externalTerminal: z.boolean(),
  buttons: z.array(ButtonSchema),
  runs: z.array(run),
  error: z.string().optional(),
});
export type Snapshot = z.infer<typeof snapshot>;
export const catalog = defineSubscription({
  name: "buttons.watch",
  input: z.object({}),
  event: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("set"), data: snapshot }),
    z.object({ kind: z.literal("remove"), ...context }),
    z.object({ kind: z.literal("reset") }),
  ]),
});
export const read = defineRpc({ name: "buttons.read", input: z.object(context), output: snapshot });
export const save = defineRpc({
  name: "buttons.save",
  input: z.object({
    ...revision,
    config: ConfigSchema,
    choice: z.enum(["local", "project"]).optional(),
    edited: z.string().optional(),
  }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("saved"), data: snapshot }),
    z.object({ kind: z.literal("choose"), path: z.string() }),
  ]),
});
export const browse = defineRpc({
  name: "buttons.browse",
  input: z.object({ ...context, dir: z.string() }),
  output: z.array(z.object({ name: z.string(), dir: z.boolean() })),
});
export const act = defineRpc({
  name: "buttons.run",
  input: z.object({ ...target, confirm: z.boolean().optional(), restart: z.string().optional() }),
  output: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("review"), button: ButtonSchema, cwd: z.string() }),
    z.object({ kind: z.literal("started"), run }),
    z.object({ kind: z.literal("details"), run }),
  ]),
});
export const stop = defineRpc({
  name: "buttons.stop",
  input: z.object({ ...context, runId: z.string() }),
  output: run,
});
export const logs = defineSubscription({
  name: "buttons.logs",
  input: z.object({ ...context, runId: z.string() }),
  event: z.object({
    run,
    text: z.string(),
    seq: z.number(),
    reset: z.boolean(),
    truncated: z.boolean(),
  }),
});
