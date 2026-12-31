import type { PluginServerContext } from "@getpaseo/plugin/server";
import type { PaseoApi, PaseoWorkspace } from "./server/sdk.js";
import {
  act,
  active,
  browse,
  catalog,
  logs,
  read,
  save,
  stop,
  type Snapshot,
} from "./shared/contracts.js";
import {
  project,
  browseFiles,
  readConfig,
  persist,
  relativeConfig,
  Serial,
  Trust,
  message,
  type Project,
} from "./server/projects.js";
import { Jobs } from "./server/runs.js";

async function locate(paseo: PaseoApi, id: string) {
  const w = await paseo.workspaces.ref(id).refresh();
  if (!w) throw Error("当前工作区不可用");
  return project(w);
}
export default function contribute(server: PluginServerContext) {
  const trust = new Trust(),
    locks = new Serial();
  const updates = new Set<(workspaceId?: string, root?: string) => void>();
  const jobs = new Jobs((job) => {
    for (const update of updates) update(job.workspaceId);
    const r = job.info;
    if (!active(r) && r.mode === "background") {
      const result = r.state === "success" ? "运行成功" : "执行失败，请查看日志";
      void server.notifications
        .send({
          title: r.label,
          body: r.state === "stopped" ? "已停止" : result,
          key: r.runId,
          open: { type: "workspace", workspaceId: job.workspaceId },
        })
        .catch(() => {});
    }
  });
  async function snapshot(ws: Project): Promise<Snapshot> {
    const runs = jobs.all(ws.workspaceId).map((j) => Object.assign({}, j.info));
    const externalTerminal = process.platform === "win32";
    try {
      const { revision, config } = await readConfig(ws.root);
      return { ...ws, revision, buttons: config.buttons, runs, externalTerminal };
    } catch (e) {
      return { ...ws, revision: "invalid", buttons: [], runs, error: message(e), externalTerminal };
    }
  }
  server.handle(read, async ({ workspaceId }, { paseo }) =>
    snapshot(await locate(paseo, workspaceId)),
  );
  server.handle(browse, async ({ workspaceId, dir }, { paseo }) =>
    browseFiles((await locate(paseo, workspaceId)).cwd, dir),
  );
  server.handle(save, async (input, { paseo }) => {
    const ws = await locate(paseo, input.workspaceId);
    return locks.with(ws.root, async () => {
      const { config, choice, edited } = input;
      const old = await readConfig(ws.root);
      for (const b of old.config.buttons) {
        if (!config.buttons.some((next) => next.id === b.id) && jobs.forRoot(ws.root, b.id))
          throw Error("请先停止各工作区中正在运行的任务，再删除按钮");
      }
      if (!(await persist(ws.root, input.revision, config, choice)))
        return { kind: "choose" as const, path: relativeConfig };
      const b = config.buttons.find((item) => item.id === edited);
      // If trust storage is read-only, keep the successful save and ask before execution.
      if (b) await trust.approve(ws.root, b).catch(() => {});
      for (const update of updates) update(undefined, ws.root);
      return { kind: "saved" as const, data: await snapshot(ws) };
    });
  });
  server.handle(act, async (input, { paseo }) => {
    const ws = await locate(paseo, input.workspaceId);
    return locks.with(ws.root, async () => {
      const current = jobs.current(ws.workspaceId, input.id);
      if (!input.restart && current && active(current.info))
        return { kind: "details" as const, run: { ...current.info } };
      if (input.restart && input.restart !== current?.info.runId)
        throw Error("任务已被替换，请刷新后重试");
      const { revision, config } = await readConfig(ws.root);
      if (input.revision !== revision) {
        for (const update of updates) update(undefined, ws.root);
        throw Error("配置已变更，已刷新按钮。请核对后重试。");
      }
      const button = config.buttons.find((b) => b.id === input.id);
      if (!button) throw Error("按钮不存在，请刷新");
      if (!(await trust.approved(ws.root, button))) {
        if (!input.confirm) return { kind: "review" as const, button, cwd: ws.cwd };
        await trust.approve(ws.root, button).catch(() => {});
      }
      if (input.restart && current) await current.stop();
      return jobs.start(ws, button, paseo);
    });
  });
  server.handle(stop, async ({ workspaceId, runId }) => {
    const j = jobs.find(workspaceId, runId);
    await j.stop();
    return { ...j.info };
  });
  server.handle(logs, ({ workspaceId, runId }, { push }) =>
    jobs.find(workspaceId, runId).observe(push),
  );
  server.handle(catalog, async (_, { paseo, push, signal }) => {
    const known = new Map<string, Project>();
    const last = new Map<string, string>();
    let queue = Promise.resolve();
    const enqueue = (fn: () => Promise<void>) => {
      queue = queue
        .then(async () => {
          if (!signal.aborted) return fn();
          return;
        })
        .catch((e) => {
          if (!signal.aborted) console.error("脚本按钮同步失败", message(e));
        });
    };
    async function send(ws: Project) {
      const data = await snapshot(ws);
      const key = JSON.stringify([data.root, data.cwd, data.revision, data.error, data.runs]);
      if (key !== last.get(ws.workspaceId)) {
        await push({ kind: "set", data });
        last.set(ws.workspaceId, key);
      }
    }
    async function add(w: PaseoWorkspace) {
      if (!w.workspaceDirectory) return;
      const ws = project(w);
      known.set(w.id, ws);
      await send(ws);
    }
    const refresh = (workspaceId?: string, root?: string) =>
      enqueue(async () => {
        for (const ws of known.values())
          if ((!workspaceId || ws.workspaceId === workspaceId) && (!root || root === ws.root))
            await send(ws);
      });
    const { subscription } = await paseo.workspaces.list({ subscribe: {}, page: { limit: 200 } });
    const listener = subscription.subscribe({
      snapshot(first) {
        enqueue(async () => {
          await push({ kind: "reset" });
          known.clear();
          last.clear();
          let page: Pick<typeof first, "entries" | "pageInfo"> = first;
          while (!signal.aborted) {
            for (const w of page.entries) {
              try {
                await add(w);
              } catch (e) {
                console.warn(message(e));
              }
            }
            const cursor = page.pageInfo.nextCursor;
            if (!cursor) break;
            page = await paseo.workspaces.list({ page: { cursor, limit: 200 } });
          }
        });
      },
      update(event) {
        if (event.type !== "workspace_update") return;
        const payload = event.payload;
        enqueue(async () => {
          if (payload.kind === "remove") {
            known.delete(payload.id);
            last.delete(payload.id);
            await push({ kind: "remove", workspaceId: payload.id });
          } else if (payload.kind === "upsert") {
            const w = payload.workspace,
              prev = known.get(w.id);
            if (
              !prev ||
              prev.cwd !== w.workspaceDirectory ||
              prev.root !== (w.projectRootPath || w.workspaceDirectory)
            )
              await add(w);
          }
        });
      },
    });
    updates.add(refresh);
    const timer = setInterval(() => refresh(), 15000);
    return async () => {
      clearInterval(timer);
      updates.delete(refresh);
      listener();
      await subscription.release();
    };
  });
  return async () => {
    updates.clear();
    await jobs.dispose();
  };
}
