import { test, type TestContext } from "vitest";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { PaseoApi } from "../server/sdk.js";
import { active, type Button } from "../shared/contracts.js";
import { Job, Jobs } from "../server/runs.js";
import { launchSpec } from "../server/launch.js";
const win = process.platform === "win32";
const noop = {} as PaseoApi;
function button(id: string, text: string): Button {
  return { id, label: id, icon: "play", mode: "background", action: { type: "command", text } };
}
async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "buttons-测试 ")),
    ws = { root, cwd: root, workspaceId: "workspace" };
  const jobs = new Jobs(() => {});
  t.onTestFinished(async () => {
    await jobs.dispose();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { jobs, ws };
}
async function done(job: Job) {
  for (let i = 0; i < 120 && active(job.info); i++) await sleep(60);
  assert.ok(!active(job.info));
}
test("exit code and captured output from fast commands", async (t) => {
  const { ws, jobs } = await fixture(t);
  const b = button("fast", "echo stdout && echo error 1>&2 && " + (win ? "exit /b 7" : "exit 7"));
  await jobs.start(ws, b, noop);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await done(job);
  assert.equal(job.info.exit, 7);
  assert.match(job.text, /stdout/);
  assert.match(job.text, /error/);
});
test("file mode preserves spaces and command metacharacters", async (t) => {
  const { ws, jobs } = await fixture(t);
  const file = win ? "测试 build.cmd" : "测试 build.sh";
  await fs.writeFile(
    path.join(ws.root, file),
    win ? "@echo off\r\necho %1\r\nexit /b 0\r\n" : 'echo "$1"\n',
  );
  const b = button("file", "");
  b.action = { type: "file", path: file, args: ["one & two"] };
  await jobs.start(ws, b, noop);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await done(job);
  assert.equal(job.info.exit, 0);
  assert.match(job.text, /one & two/);
  if (win) await assert.rejects(launchSpec(ws.root, { ...b.action, args: ['" & echo injected'] }));
});
test("duplicate click opens details; independent buttons and workspaces run concurrently", async (t) => {
  const { jobs, ws } = await fixture(t);
  const b = button("one", 'node -e "setInterval(()=>{},1000)"');
  const first = await jobs.start(ws, b, noop);
  const other = { ...ws, workspaceId: "other" };
  const second = await jobs.start(ws, b, noop);
  assert.equal(second.kind, "details");
  assert.equal(first.run.runId, second.run.runId);
  const third = await jobs.start(ws, { ...b, id: "two" }, noop);
  const fourth = await jobs.start(other, b, noop);
  assert.notEqual(first.run.runId, third.run.runId);
  assert.notEqual(first.run.runId, fourth.run.runId);
  await sleep(600);
  const job = jobs.current(ws.workspaceId, b.id)!;
  await job.stop();
  assert.equal(job.info.state, "stopped");
  assert.equal(jobs.current("other", "one")?.info.state, "running");
  assert.equal(jobs.current("workspace", "two")?.info.state, "running");
  const restarted = await jobs.start(ws, button("one", "echo again"), noop);
  assert.notEqual(restarted.run.runId, first.run.runId);
  assert.throws(() => jobs.find(ws.workspaceId, first.run.runId));
  await done(jobs.current(ws.workspaceId, b.id)!);
});
test("missing script reports failure and can be retried", async (t) => {
  const { ws, jobs } = await fixture(t);
  const b = button("broken", "");
  b.action = { type: "file", path: "missing.cmd", args: [] };
  const result = await jobs.start(ws, b, noop);
  assert.equal(result.run.state, "failed");
  assert.ok(result.run.error);
  assert.equal((await jobs.start(ws, button("broken", "echo ok"), noop)).kind, "started");
});
test("large output is truncated and marked", () => {
  const j = new Job("w", "root", button("test", "echo ok"), () => {});
  j.append("x".repeat(1200000) + "END");
  assert.ok(j.truncated);
  assert.ok(j.text.endsWith("END"));
  assert.ok(Buffer.byteLength(j.text) <= 1024 * 1024);
});
