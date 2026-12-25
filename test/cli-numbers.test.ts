/**
 * A count the CLI cannot read whole must be an error, never a price for its first digits.
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";

function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, ["--import", "tsx", "src/index.ts", ...args], { encoding: "utf8" });
}

const MODEL = "a-model-nobody-priced";

describe("counts on the command line", () => {
  it("refuses 5,000 and 5k instead of pricing 5 tokens", () => {
    for (const input of ["5,000", "5k"]) {
      const run = cli("calc", "-m", MODEL, "-i", input, "-o", "1000", "--json");
      expect(run.status).toBe(1);
      expect(run.stdout).toBe("");
      expect(run.stderr).toContain("digits only");
    }
  }, 30_000);

  it("still prices plain digits", () => {
    const run = cli("calc", "-m", MODEL, "-i", "5000", "-o", "1000", "--json");
    expect(run.status).toBe(0);
    // An unknown model is $3 in and $15 out per million tokens.
    expect((JSON.parse(run.stdout) as { totalCost: number }).totalCost).toBeCloseTo(0.03, 10);
  }, 30_000);
});
