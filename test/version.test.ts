import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (file: string): string =>
  readFileSync(new URL(`../${file}`, import.meta.url), "utf8");

const PLACES: [string, RegExp][] = [
  [".claude-plugin/manifest.json", /"version": "([^"]+)"/],
  [".claude-plugin/plugin.json", /"version": "([^"]+)"/],
  [".well-known/agent-card.json", /"version": "([^"]+)"/],
  ["CITATION.cff", /^version: "([^"]+)"/m],
  ["gemini-extension.json", /"version": "([^"]+)"/],
  ["src/index.ts", /\.version\("([^"]+)"\)/],
  ["src/index.ts", /" v([\d.]+)"/],
  ["src/mcp-server.ts", /serverInfo: \{ name: "agentmoney", version: "([^"]+)"/],
  ["src/anthropic-usage.ts", /"user-agent": "agentmoney\/([\d.]+)/],
];

it.each(PLACES)("%s names the version of package.json", (file, pattern) => {
  const { version } = JSON.parse(read("package.json")) as { version: string };
  expect(read(file).match(pattern)?.[1]).toBe(version);
});
