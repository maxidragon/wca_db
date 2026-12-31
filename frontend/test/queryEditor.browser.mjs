// Run after npm run build with Playwright and its Chromium installed.
// The browser only talks to Vite on loopback. All API responses are fixtures.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { preview } from "vite";

test("the SQL editor, completions and worker work without a CDN", async (t) => {
  const server = await preview({ preview: { host: "127.0.0.1", port: 0 } });
  t.after(() => server.close());
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const external = [];
  const errors = [];
  const queries = [];
  const responses = {
    "/server/auth/session": { userInfo: { wcaUserId: 7, username: "Test", roles: [] } },
    "/server/api/metadata": { export_timestamp: "2001-01-01" },
    "/server/api/schema": { example_table: { columns: [{ name: "example_field", type: "int" }] }, events: { columns: [], values: [{ id: "abc", name: "Example event" }] } },
    "/server/api/query": { rows: [], total: 0, page: 1, pageSize: 20 },
  };
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      external.push(url.origin);
      return route.abort();
    }
    if (url.pathname === "/server/api/query") queries.push(route.request().postDataJSON().query);
    const json = responses[url.pathname];
    return json ? route.fulfill({ json }) : route.continue();
  });

  await page.addInitScript(() => localStorage.setItem("autocompleteEnabled", "false"));
  await page.goto(origin);
  const plain = page.getByPlaceholder("Enter query...");
  await plain.fill("SELECT * FROM");
  assert.equal(await page.evaluate(() => typeof self.MonacoEnvironment), "undefined");
  const toggle = page.getByRole("switch", { name: "Autocomplete" });
  await toggle.click();

  await page.locator(".monaco-editor .view-lines").first().click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+Space");
  await page.getByText("example_table", { exact: true }).first().dblclick();
  await page.locator(".monaco-editor .view-lines").getByText("example_table").first().waitFor();
  const response = page.waitForResponse(origin + "/server/api/query");
  await page.keyboard.press("Control+Enter");
  await response;
  assert.deepEqual(queries, ["SELECT * FROM example_table"]);
  assert.ok(page.workers().length > 0);
  for (const worker of page.workers()) {
    assert.equal(new URL(worker.url()).origin, origin);
    assert.equal(await worker.evaluate(() => typeof self.onmessage), "function");
  }
  // Monaco does not suggest in strings unless told to, and it closes the quote itself.
  await page.keyboard.type(" WHERE event_id = 'exam");
  await page.locator(".suggest-widget.visible").getByText("Example event").waitFor();
  await page.keyboard.press("Tab");
  await toggle.click();
  assert.equal(await plain.inputValue(), queries[0] + " WHERE event_id = 'abc'");

  // If the local chunk fails, keep the query editable without a CDN fallback.
  await page.route("**/localEditor-*.js", (route) => route.abort());
  await page.reload();
  await plain.fill("SELECT 1");
  await toggle.click();
  await page.getByText(/Could not load autocomplete/).waitFor();
  assert.equal(await plain.inputValue(), "SELECT 1");
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
