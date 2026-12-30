import type {
  PluginClientContext,
  PluginButtonRegistration,
  PluginButton,
} from "@getpaseo/plugin/client";
import { act, active, catalog, states, type Snapshot, type Run } from "../shared/contracts.js";
import { glyph } from "./icons.js";
export interface Hint {
  runId?: string;
  review?: string;
  version?: string;
  restart?: string;
  error?: string;
}
export interface Request {
  workspaceId: string;
  id: string;
  revision: string;
  confirm?: boolean;
  restart?: string;
}
export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
export function revealTerminal(client: PluginClientContext, ws: string, run: Run) {
  if (run.terminalId)
    client
      .workspaceLayout(ws)
      .open({ panelId: "paseo/terminal", params: { terminalId: run.terminalId } });
}
const suffixes: Partial<Record<Run["state"], string>> = {
  success: " ✓",
  failed: " !",
  unknown: " ?",
};
export function toolbar(client: PluginClientContext) {
  const registrations = new Map<string, { key: string; items: PluginButtonRegistration[] }>();
  const data = new Map<string, Snapshot>();
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((fn) => fn());
  const open = (ws: string, params: Hint = {}) =>
    client.workspaceLayout(ws).open({ panelId: "scripts", params: { ...params } });
  async function launch(request: Request) {
    const ws = request.workspaceId;
    try {
      const result = await client.rpc(act, request);
      if (result.kind === "review")
        open(ws, { review: request.id, version: request.revision, restart: request.restart });
      else if (result.kind === "details" || result.run.state === "failed")
        open(ws, { runId: result.run.runId });
      else revealTerminal(client, ws, result.run);
    } catch (e) {
      open(ws, { error: errorText(e) });
    }
  }
  function remove(id: string) {
    registrations.get(id)?.items.forEach((r) => r.remove());
    registrations.delete(id);
    data.delete(id);
  }
  function update(s: Snapshot) {
    const ws = s.workspaceId;
    const key = JSON.stringify(s.buttons.map((b) => b.id));
    if (registrations.get(ws)?.key !== key) remove(ws);
    data.set(ws, s);
    const items: PluginButtonRegistration[] = registrations.get(ws)?.items ?? [];
    const add = (index: number, id: string, button: PluginButton) => {
      if (items[index]) items[index].update(button);
      else items.push(client.addHeaderButton({ id, workspaceId: ws, button }));
    };
    s.buttons.forEach((b, i) => {
      const run = s.runs.find((r) => r.id === b.id);
      const status = run ? " · " + states[run.state] : "";
      const suffix = run ? (suffixes[run.state] ?? "") : "";
      add(i, "run-" + b.id, {
        title: b.label + status,
        label: b.label + suffix,
        icon: glyph(b.icon, run),
        behavior: {
          kind: "action",
          onPress: async () => {
            if (run && active(run)) {
              open(ws, { runId: run.runId });
              return;
            }
            await launch({ workspaceId: ws, id: b.id, revision: s.revision });
          },
        },
      });
    });
    add(s.buttons.length, "settings", {
      title: "管理脚本按钮",
      icon: "Settings",
      behavior: {
        kind: "action",
        onPress: () => {
          open(ws);
        },
      },
    });
    registrations.set(ws, { key, items });
    emit();
  }
  let disposed = false,
    timer: ReturnType<typeof setTimeout> | undefined;
  function connect(): ReturnType<PluginClientContext["subscribe"]> {
    const sub = client.subscribe(
      catalog,
      {},
      (event) => {
        if (disposed) return;
        if (event.kind === "reset") {
          for (const id of registrations.keys()) remove(id);
          emit();
        }
        if (event.kind === "remove") {
          remove(event.workspaceId);
          emit();
        }
        if (event.kind === "set") update(event.data);
      },
      {
        onClosed: () => {
          if (!disposed)
            timer = setTimeout(() => {
              subscription = connect();
            }, 3000);
        },
      },
    );
    sub.ready.catch((e) => console.warn("脚本按钮连接失败", errorText(e)));
    return sub;
  }
  let subscription = connect();
  return {
    client,
    data,
    open,
    launch,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    dispose() {
      disposed = true;
      clearTimeout(timer);
      subscription();
      for (const id of registrations.keys()) remove(id);
      listeners.clear();
    },
  };
}
export type Toolbar = ReturnType<typeof toolbar>;
