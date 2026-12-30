import { describe, expect, it, vi } from "vitest";
import { createScreenSnip } from "./screen-snip.js";

describe("Windows screenshot attachment", () => {
  it("waits for the tool and returns only the new PNG", async () => {
    const calls: string[] = [];
    const capture = createScreenSnip({
      runTool: async () => {
        calls.push("snip");
      },
      readPng: async () => {
        calls.push("read");
        return calls.length === 1 ? null : Buffer.from("new");
      },
    });
    expect(await capture()).toEqual(Buffer.from("new"));
    expect(calls).toEqual(["read", "snip", "read"]);
  });

  it("does not attach a stale clipboard image on Escape", async () => {
    const capture = createScreenSnip({
      runTool: async () => {},
      readPng: async () => Buffer.from("old"),
    });
    expect(await capture()).toBeNull();
  });

  it("does not let a second window claim the same capture and recovers from errors", async () => {
    const runTool = vi.fn(async () => {}).mockRejectedValueOnce(new Error("unavailable"));
    const capture = createScreenSnip({ runTool, readPng: async () => null });
    const first = capture();
    expect(await capture()).toBeNull();
    await expect(first).rejects.toThrow("unavailable");
    expect(await capture()).toBeNull();
    expect(runTool).toHaveBeenCalledTimes(2);
  });
});
