// Run after npm run build with Playwright and its Chromium installed.
import assert from "node:assert/strict";
import test from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";
import { STATISTICS } from "../../backend/src/statistics_catalog.ts";

test("Statistics shares draft filters across mobile and desktop and queries only on submit", async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ hasTouch: true });
  page.setDefaultTimeout(5000);
  const errors = [];
  const queries = [];
  const fixtures = {
    "/server/auth/session": {
      userInfo: { wcaUserId: 7, username: "Test", roles: [] },
    },
    "/server/api/metadata": { export_timestamp: "2001-01-01" },
    "/server/api/statistics/options": {
      statistics: STATISTICS,
      regions: [],
      years: [2001],
      events: [
        ...[2, 3, 4, 5].map((n) => ({
          id: String(n).repeat(3),
          name: [n, n, n].join("×") + " Cube",
          has_average: true,
        })),
        { id: "clock", name: "Clock", has_average: true },
        { id: "444bf", name: "4×4×4 Blindfolded", has_average: false },
      ],
    },
    "/server/api/statistics": {
      columns: [],
      rows: [],
      page: 1,
      total: 0,
      page_size: 50,
      result_type: "average",
    },
  };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      errors.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/server/api/statistics")
      queries.push(url.searchParams);
    const json = fixtures[url.pathname];
    return json ? route.fulfill({ json }) : route.continue();
  });
  const stat = page.getByRole("combobox", { name: "Statistic", exact: true });
  const mobileEvents = page.getByRole("button", { name: /^Events / });
  const checkbox = (name) => page.getByRole("checkbox", { name, exact: true });
  const resize = (width) => page.setViewportSize({ width, height: 844 });
  const submit = page.getByRole("button", {
    name: "Show statistics",
    exact: true,
  });
  const dialog = page.getByRole("dialog", { name: "Events" });
  await page.goto(origin + "/statistics?events=333");
  await checkbox("3×3×3 Cube").waitFor();
  assert.ok(await checkbox("3×3×3 Cube").isChecked());
  assert.equal(await mobileEvents.count(), 0);
  await stat.click();
  const options = page.getByRole("listbox").getByRole("option");
  assert.equal(await options.count(), STATISTICS.length);
  await stat.press("ArrowDown");
  await stat.press("Enter");
  assert.equal(await stat.inputValue(), "Most competitions together");
  await stat.fill("no matches here");
  await stat.press("Enter");
  await page.getByText(/No matches/).waitFor();
  await stat.press("Escape");
  assert.equal(await stat.inputValue(), "Most competitions together");
  await stat.fill("sum of ranks");
  await page.getByRole("option", { name: "Sum of ranks", exact: true }).click();
  await resize(639);
  await mobileEvents.tap();
  assert.ok(await checkbox("3×3×3 Cube").isChecked());
  const search = dialog.getByRole("searchbox");
  await search.fill("clock");
  await search.press("Enter");
  await checkbox("Clock").tap();
  await search.fill("4x4");
  await checkbox("4×4×4 Blindfolded").tap();
  await dialog.getByText("Done").tap();
  await page.getByLabel("Result type").selectOption("average");
  await mobileEvents.tap();
  assert.equal(await search.inputValue(), "");
  assert.equal(await checkbox("4×4×4 Blindfolded").count(), 0);
  assert.ok(await checkbox("Clock").isChecked());
  await dialog.getByText("2×2 to 5×5").tap();
  await resize(640);
  await dialog.waitFor({ state: "detached" });
  await checkbox("2×2×2 Cube").waitFor();
  assert.equal(await dialog.count(), 0);
  assert.equal(await mobileEvents.count(), 0);
  assert.equal(await page.getByRole("checkbox", { checked: true }).count(), 4);
  await page.getByText("All events", { exact: true }).click();
  await checkbox("Clock").check();
  await resize(390);
  await mobileEvents.tap();
  assert.ok(await checkbox("Clock").isChecked());
  await page.keyboard.press("Escape");
  assert.deepEqual(queries, []);
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/server/api/statistics",
    ),
    submit.tap(),
  ]);
  await page.getByText("No results match these filters.").waitFor();
  assert.equal(queries.length, 1);
  assert.equal(queries[0].get("events"), "clock");
  assert.equal(queries[0].get("statistic"), "sum-of-ranks");
  assert.equal(queries[0].get("type"), "average");
  await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/server/api/statistics",
    ),
    submit.tap(),
  ]);
  await page.getByText("No results match these filters.").waitFor();
  assert.equal(queries.length, 2);
  assert.equal(queries[1].toString(), queries[0].toString());
  await page.reload();
  await mobileEvents.waitFor();
  assert.equal(await mobileEvents.innerText(), "Clock");
  await stat.fill("top 100 results");
  await stat.press("Enter");
  await page.getByRole("combobox", { name: "Event", exact: true }).waitFor();
  assert.equal(await mobileEvents.count(), 0);
  await page.getByText("Reset filters", { exact: true }).tap();
  await mobileEvents.waitFor();
  assert.equal(await mobileEvents.innerText(), "All events");
  assert.equal(queries.length, 2);
  assert.deepEqual(errors, []);
});
