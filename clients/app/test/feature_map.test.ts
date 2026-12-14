import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROUTE_NAMES } from "../src/screens/routes";
import { SETTINGS_TABS, settingsTabSlug } from "../src/screens/settings_tabs";

const map = readFileSync(resolve(__dirname, "../../../docs/feature-map.md"), "utf8");

describe("docs/feature-map.md", () => {
  it("has a driver route for every screen and settings tab", () => {
    const routes = [...Object.keys(ROUTE_NAMES), ...SETTINGS_TABS.map((tab) => `settings/${settingsTabSlug(tab)}`)];
    expect(routes.filter((route) => !map.includes(`\`go ${route}\``))).toEqual([]);
  });
});
