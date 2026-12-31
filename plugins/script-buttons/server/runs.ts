import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { PaseoApi } from "./sdk.js";
import type { Button, Run } from "../shared/contracts.js";
import { active } from "../shared/contracts.js";
import { launchSpec, openWithDefaultApp, startBackground, terminate } from "./launch.js";
import { openExternalTerminal, openTerminal } from "./terminal.js";
import { message, type Project } from "./projects.js";

const limit = 1024 * 1024;
interface Output {
  run: Run;
  text: string;
  seq: number;
  reset: boolean;
  truncated: boolean;
}
export class Job {
  readonly info: Run;
  text = "";
  truncated = false;
  sequence = 0;
  private cancel?: () => Promise<void>;
  private closed = false;
  private stopping = false;
  private done!: () => void;
  private completion = new Promise<void>((resolve) => (this.done = resolve));
  constructor(
    public workspaceId: string,
    public root: string,
    button: Button,
    private change: (job: Job) => void,
  ) {
    this.info = {
      id: button.id,
      label: button.label,
      mode: button.mode,
      runId: randomUUID(),
      state: "starting",
      started: Date.now(),
    };
  }
  private update(state: Run["state"]) {
    this.info.state = state;
    this.sequence++;
    this.change(this);
  }
  append(chunk: string, replace = false) {
    if (this.closed || !chunk) return;
    if (replace && this.text === chunk) return;
    this.text = replace ? chunk : this.text + chunk;
    if (this.text.length > limit / 4 && Buffer.byteLength(this.text) > limit) {
      this.text = Buffer.from(this.text).subarray(-limit).toString("utf8");
      this.truncated = true;
    }
    this.sequence++;
  }
  observe(push: (o: Output) => Promise<void>) {
    let last = "",
      lastSeq = -1,
      busy = false,
      disposed = false;
    const tick = async () => {
      if (disposed || busy || lastSeq === this.sequence) return;
      busy = true;
      try {
        const current = this.text,
          seq = this.sequence;
        const reset = lastSeq < 0 || !current.startsWith(last);
        let pos = reset ? 0 : last.length;
        do {
          const part = current.slice(pos, pos + 32000);
          await push({
            run: { ...this.info },
            seq,
            reset: reset && pos === 0,
            truncated: this.truncated,
            text: part,
          });
          pos += part.length;
          if (disposed) return;
        } while (pos < current.length);
        last = current;
        lastSeq = seq;
      } catch {
        disposed = true;
        clearInterval(timer);
      } finally {
        busy = false;
      }
    };
    const timer = setInterval(() => void tick(), 350);
    void tick();
    return () => {
      disposed = true;
      clearInterval(timer);
    };
  }
  private finish(code: number | null, error?: string) {
    if (this.closed) return;
    this.closed = true;
    this.info.exit = code;
    this.info.ended = Date.now();
    if (error && !this.stopping) this.info.error = error;
    const result = code === 0 ? "success" : "failed";
    this.update(this.stopping ? "stopped" : result);
    this.done();
  }
  async start(ws: Project, b: Button, paseo: PaseoApi) {
    try {
      if (b.mode === "open") {
        if (b.action.type === "command") throw Error("请选择文件或文件夹");
        await openWithDefaultApp(
          ws.cwd,
          b.action.path,
          b.action.type === "folder",
          b.action.type === "file" ? b.action.args : [],
        );
        this.append("已交给系统默认应用打开：" + b.action.path);
        this.finish(0);
        return;
      }
      if (b.mode === "external" && b.action.type !== "file") throw Error("独立终端仅用于执行脚本");
      const spec = await launchSpec(ws.cwd, b.action);
      if (b.mode === "external") {
        const window = await openExternalTerminal(ws.cwd, b.label, spec);
        this.cancel = async () => {
          await window.stop();
          this.finish(null);
        };
        this.update("running");
        void this.monitorExternal(window);
        return;
      }
      if (b.mode === "background") {
        const child = startBackground(spec, ws.cwd);
        for (const out of [child.stdout, child.stderr]) {
          out.setEncoding("utf8");
          out.on("data", (chunk: string) => this.append(chunk));
        }
        child.once("error", (err) => this.finish(null, message(err)));
        child.once("close", (code, signal) => this.finish(code, signal || undefined));
        this.cancel = async () => {
          if (child.pid && !this.closed) await terminate(child.pid);
        };
        this.update("running");
      } else {
        const t = await openTerminal(paseo, ws.workspaceId, ws.cwd, b.label, spec);
        this.info.terminalId = t.terminal.id;
        this.cancel = async () => {
          if (await t.result()) return;
          await t.terminal.kill();
          this.finish(null);
        };
        this.update("running");
        void this.monitor(t);
      }
    } catch (e) {
      this.finish(null, message(e));
    }
  }
  private async monitorExternal(window: Awaited<ReturnType<typeof openExternalTerminal>>) {
    try {
      while (!this.closed) {
        const { text, result } = await window.poll();
        this.append(text, true);
        if (result) {
          this.finish(result.code, result.error);
          break;
        }
        await sleep(350);
      }
    } catch (e) {
      this.finish(null, message(e));
    } finally {
      await window.cleanup();
    }
  }
  private async checkTerminal(t: Awaited<ReturnType<typeof openTerminal>>) {
    try {
      if (!(await t.terminal.refresh())) this.finish(null, "终端已关闭，未收到退出码");
    } catch {
      if (!this.closed && this.info.state !== "unknown") this.update("unknown");
    }
  }
  private async monitor(t: Awaited<ReturnType<typeof openTerminal>>) {
    let misses = 0;
    try {
      while (!this.closed) {
        const result = await t.result();
        try {
          const frame = await t.terminal.capture({ stripAnsi: true });
          const text = frame.lines.join("\n").trimEnd();
          this.append(text, true);
          if (!this.closed && this.info.state === "unknown") this.update("running");
          misses = 0;
        } catch {
          if (!this.closed && !result && ++misses >= 3) await this.checkTerminal(t);
        }
        if (result) {
          if (!this.text) await sleep(200);
          try {
            this.append(
              (await t.terminal.capture({ stripAnsi: true })).lines.join("\n").trimEnd(),
              true,
            );
          } catch {}
          this.finish(result.code, result.error);
          break;
        }
        await sleep(misses > 3 ? 1800 : 550);
      }
    } catch (e) {
      this.finish(null, message(e));
    } finally {
      await t.cleanup();
    }
  }
  async stop() {
    if (this.closed) return;
    if (!this.cancel) throw Error("任务正在启动，请稍后重试");
    if (!this.stopping) {
      this.stopping = true;
      this.update("stopping");
      try {
        await this.cancel();
      } catch (e) {
        if (!this.closed) {
          this.stopping = false;
          this.update("running");
          throw e;
        }
      }
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.completion,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(Error("停止尚未完成，请检查任务")), 6000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

export class Jobs {
  private entries = new Map<string, Job>();
  constructor(private changed: (job: Job) => void) {}
  current(ws: string, id: string) {
    return this.entries.get(JSON.stringify([ws, id]));
  }
  find(ws: string, runId: string) {
    const j = this.all(ws).find((x) => x.info.runId === runId);
    if (!j) throw Error("任务已结束或被新任务替换，请返回列表刷新");
    return j;
  }
  all(ws: string) {
    return [...this.entries.values()].filter((j) => j.workspaceId === ws);
  }
  async start(ws: Project, b: Button, paseo: PaseoApi) {
    const current = this.current(ws.workspaceId, b.id);
    if (current && active(current.info))
      return { kind: "details" as const, run: { ...current.info } };
    const j = new Job(ws.workspaceId, ws.root, b, this.changed);
    this.entries.set(JSON.stringify([ws.workspaceId, b.id]), j);
    this.changed(j);
    await j.start(ws, b, paseo);
    return { kind: "started" as const, run: { ...j.info } };
  }
  forRoot(root: string, id: string) {
    return [...this.entries.values()].some(
      (j) => j.root === root && j.info.id === id && active(j.info),
    );
  }
  async dispose() {
    await Promise.allSettled(
      [...this.entries.values()].filter((j) => active(j.info)).map((j) => j.stop()),
    );
  }
}
