/**
 * The dashboard shows model names and token counts that come from the upstream reply: they must stay text, never
 * become markup.
 */

import { describe, it, expect } from "vitest";
import { renderDashboard } from "../src/dashboard.js";
import { CostTracker } from "../src/tracker.js";

function page(model: string, tokens: unknown = 10): string {
  const tracker = new CostTracker();
  const count = tokens as number; // a provider can send any JSON where a number belongs
  tracker.recordCall({ model, inputTokens: count, outputTokens: count, cacheReadTokens: count, cacheWriteTokens: count });
  return renderDashboard(tracker);
}

const scriptEnds = (html: string): number => html.split("</script>").length;
const tags = (html: string): string => (html.match(/<[^>]*>/g) ?? []).join("\n");

let seed = 20261228;
const rnd = (n: number): number => (seed = (seed * 48_271) % 2_147_483_647) % n; // seeded, so a failure repeats
const PIECES = [
  "<img src=x onerror=alert(1)>", "<script>alert(1)</script>", "</script>", "<svg onload=alert(1)>", '" onclick="alert(1)',
  "' onclick='alert(1)", "</td></tr></table>", "<!--", "&lt;b&gt;", "&#39;", "&", "<", ">", '"', "'", "`", "${1}", "\n", " ", "a", "é", "👧",
  "\0", "\\", "\u{2028}",
];

describe("dashboard model names", () => {
  it("keeps markup in a model name as text, in the table and in the chart data", () => {
    const html = page("</script><img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img src=x");
    expect(scriptEnds(html)).toBe(scriptEnds(page("plain-model")));
  });

  it("charts the cost of a model named like a property that every object has", () => {
    expect(page("constructor")).toMatch(/"label":"constructor","data":\[[\d.e-]+\]/);
  });

  it("adds no tag to the page for 1,200 generated names and token counts", () => {
    const own = tags(page("plain-model"));
    for (let i = 0; i < 1_200; i++) {
      const text = Array.from({ length: 1 + rnd(8) }, () => PIECES[rnd(PIECES.length)]).join("");
      if (tags(page(text, text)) !== own) expect.fail(JSON.stringify(text));
    }
  });

  it("shows a short name with angle brackets in the call table", () => {
    expect(page("<b>model</b>")).toContain("<td>&#60;b&#62;model&#60;/b&#62;</td>");
  });
});

describe("dashboard scripts", () => {
  it("loads a script from the web only as the exact file we chose", () => {
    const fromWeb = page("plain-model").match(/<script[^>]*https:[^>]*>/g) ?? [];
    expect(fromWeb).toHaveLength(1);
    for (const tag of fromWeb) expect(tag).toMatch(/@\d+\.\d+\.\d+\/\S+ integrity="sha256-[^"]{44}" crossorigin="anonymous"/);
  });
});
