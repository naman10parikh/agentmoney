/**
 * A spend alert the proxy cannot read must stop it: running on with no alert hides the overspend.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;

describe("proxy --alert", () => {
  it.each(["$5", ""])("refuses to start with the unreadable amount '%s'", (amount) => {
    const run = spawnSync(
      process.execPath,
      ["--import", TSX, resolve("src/index.ts"), "proxy", "--port", "0", "--alert", amount],
      { cwd: mkdtempSync(join(tmpdir(), "agentmoney-alert-")), encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" },
    );
    expect(run.stderr).toContain("--alert must be an amount in USD");
    expect(run.status).toBe(1);
  }, 20_000);
});
