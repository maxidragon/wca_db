const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { checkRelease } = require("../../.github/scripts/check_release.cjs");

const packages = {
  "": { dependencies: { example: "1.0.0" } },
  "node_modules/compiler": { dev: true, cpu: ["x64"] },
};

function release(t) {
  const root = mkdtempSync(join(tmpdir(), "deploy-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const folder of ["backend/dist", "backend/node_modules/example", "frontend/dist"]) {
    mkdirSync(join(root, folder), { recursive: true });
  }
  writeFileSync(join(root, "frontend/dist/index.html"), "<html></html>");
  writeFileSync(join(root, "backend/node_modules/example/package.json"), "{}");
  for (const file of [
    "index", "competition_pairs_worker", "wrapped_usage_worker", "compute_best_ever_ranks",
    "compute_statistics_defaults", "compute_wrapped", "import_validation", "import_wrapped_usage",
  ]) {
    writeFileSync(join(root, "backend/dist", file + ".js"), "throw Error('must never execute')");
  }
  return root;
}

test("the release check requires the frontend, runtime dependencies and import commands", (t) => {
  const root = release(t);
  checkRelease(root, packages);
  for (const file of ["frontend/dist/index.html", "backend/dist/compute_wrapped.js", "backend/node_modules/example/package.json"]) {
    const path = join(root, file);
    writeFileSync(path, "");
    assert.throws(() => checkRelease(root, packages), /Invalid release file/);
    writeFileSync(path, "content");
  }
});

test("reject links, native addons and platform-dependent runtime packages", (t) => {
  const root = release(t);
  for (const restriction of [{ os: ["linux"] }, { cpu: ["x64"] }, { libc: ["glibc"] }, { hasInstallScript: true }]) {
    assert.throws(() => checkRelease(root, { ...packages, "node_modules/example": restriction }), /Review platform/);
  }
  const addon = join(root, "backend/node_modules/example/native.node");
  writeFileSync(addon, "binary");
  assert.throws(() => checkRelease(root, packages), /Unexpected file/);
  rmSync(addon);
  symlinkSync("index.html", join(root, "frontend/dist/link"));
  assert.throws(() => checkRelease(root, packages), /Unexpected file/);
});
