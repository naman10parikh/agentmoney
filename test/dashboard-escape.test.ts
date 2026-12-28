/**
 * The dashboard shows model names that come from the upstream reply: they must stay text, never become markup.
 */

import { describe, it, expect } from "vitest";
import { renderDashboard } from "../src/dashboard.js";
import { CostTracker } from "../src/tracker.js";

function page(model: string): string {
  const tracker = new CostTracker();
  tracker.recordCall({ model, inputTokens: 10, outputTokens: 5 });
  return renderDashboard(tracker);
}

const scriptEnds = (html: string): number => html.split("</script>").length;

describe("dashboard model names", () => {
  it("keeps markup in a model name as text, in the table and in the chart data", () => {
    const html = page("</script><img src=x onerror=alert(1)>");
    expect(html).not.toContain("<img src=x");
    expect(scriptEnds(html)).toBe(scriptEnds(page("plain-model")));
  });

  it("charts the cost of a model named like a property that every object has", () => {
    expect(page("constructor")).toMatch(/"label":"constructor","data":\[[\d.e-]+\]/);
  });

  it("shows a short name with angle brackets in the call table", () => {
    expect(page("<b>model</b>")).toContain("<td>&#60;b&#62;model&#60;/b&#62;</td>");
  });
});
