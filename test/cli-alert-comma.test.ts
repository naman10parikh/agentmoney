/**
 * A spend alert with a comma must stop the proxy: read as its first digits, 0,50 is no alert and 1,000 is $1.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

describe("proxy --alert with a comma", () => {
  it.each(["0,50", "1,000"])("refuses to start with '%s'", (amount) => {
    const run = spawnSync(
      process.execPath,
      ["--import", TSX, resolve("src/index.ts"), "proxy", "--port", "0", "--alert", amount],
      { cwd: mkdtempSync(join(tmpdir(), "agentmoney-alert-")), encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" },
    );
    expect(run.stderr).toContain("--alert must be an amount in USD");
    expect(run.status).toBe(1);
  }, 20_000);
});
