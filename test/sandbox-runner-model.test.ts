/**
 * A call log that someone else wrote can lack a model name. The sandbox prices that call at the unknown rate, so the
 * host side must not throw the result away. The E2B SDK is replaced by a stand-in that runs the program with local Node.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { priceOnHost, runPricingInSandbox, type SandboxCallInput } from "../src/sandbox-runner.js";

vi.mock("@e2b/sdk", () => ({
  Sandbox: {
    create: async () => {
      const written = new Map<string, string>();
      return {
        sandboxId: "local",
        files: {
          write: async (path: string, content: string) => {
            written.set(path, content);
          },
        },
        commands: {
          run: async () => {
            const dir = mkdtempSync(join(tmpdir(), "agentmoney-runner-"));
            writeFileSync(join(dir, "pricer.cjs"), written.get("/tmp/pricer.cjs") ?? "");
            writeFileSync(join(dir, "calls.json"), written.get("/tmp/calls.json") ?? "");
            const stdout = execFileSync(process.execPath, [join(dir, "pricer.cjs"), join(dir, "calls.json")], {
              encoding: "utf8",
            });
            return { exitCode: 0, stdout, stderr: "" };
          },
        },
        kill: async () => true,
      };
    },
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("runPricingInSandbox with a call that names no model", () => {
  it("prices the whole log, and the host check agrees", async () => {
    vi.stubEnv("E2B_API_KEY", "placeholder");
    const calls = [
      { model: "claude-sonnet-4-6", inputTokens: 5_000, outputTokens: 1_000 },
      { inputTokens: 1_000, outputTokens: 100 },
      { model: null, inputTokens: 1_000, outputTokens: 100 },
    ] as unknown as SandboxCallInput[];

    const result = await runPricingInSandbox(calls);

    expect(result.calls).toHaveLength(3);
    expect(result.calls[1]).toMatchObject({ model: "unknown", provider: "unknown" });
    expect(result.totalCost).toBeCloseTo(0.039, 10);
    expect(priceOnHost(calls)).toBeCloseTo(result.totalCost, 10);
  });
});

describe("runPricingInSandbox with a line break in the key", () => {
  it("stops before the SDK can print the key in an error", async () => {
    vi.stubEnv("E2B_API_KEY", "made-up-one\nmade-up-two");
    await expect(runPricingInSandbox([])).rejects.toThrow("E2B_API_KEY has a line break in it");
  });
});
