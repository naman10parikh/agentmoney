/** `agentmoney models` shows each rate in full: two decimals turned $0.075 into $0.07. */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

function models(...args: string[]): string {
  const run = spawnSync(process.execPath, ["--import", TSX, resolve("src/index.ts"), "models", ...args], {
    cwd: mkdtempSync(join(tmpdir(), "agentmoney-models-")),
    encoding: "utf8",
    env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
  });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout;
}

describe("models", () => {
  it("shows a rate of $0.075 as it is, and two decimals at least", () => {
    const line = models().split("\n").find((l) => l.includes("gemini-1.5-flash")) ?? "";
    expect(line).toMatch(/\$\s*0\.075\s+\$\s*0\.30\s*$/);
  });
});
