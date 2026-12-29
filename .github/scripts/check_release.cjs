// Run both before upload and against the isolated download, before writing .env.
// Only inspect the files. Executing code from the package belongs to the service.
const { lstatSync, readdirSync } = require("node:fs");
const { join } = require("node:path");

function checkRelease(root, packages) {
  // The host may have a different CPU or libc than the build runner. Keep native
  // tooling like TypeScript and Vite on the build runner.
  for (const [name, pkg] of Object.entries(packages)) {
    if (!pkg.dev && (pkg.cpu || pkg.os || pkg.libc || pkg.hasInstallScript)) {
      throw new Error(`Review platform or install requirements for ${name} before deploying`);
    }
  }

  const outputs = ["backend/dist", "backend/node_modules", "frontend/dist"];
  for (const folder of ["backend", "frontend", ...outputs]) {
    if (!lstatSync(join(root, folder)).isDirectory()) throw new Error(`Expected directory: ${folder}`);
  }
  for (const folder of outputs) {
    for (const file of readdirSync(join(root, folder), { recursive: true, withFileTypes: true })) {
      if (!(file.isFile() || file.isDirectory()) || file.name.endsWith(".node") || file.name === ".env") {
        throw new Error(`Unexpected file in ${folder}`);
      }
    }
  }

  for (const file of [
    "frontend/dist/index.html",
    "backend/dist/index.js",
    "backend/dist/competition_pairs_worker.js",
    "backend/dist/wrapped_usage_worker.js",
    "backend/dist/compute_best_ever_ranks.js",
    "backend/dist/compute_statistics_defaults.js",
    "backend/dist/compute_wrapped.js",
    "backend/dist/import_validation.js",
    "backend/dist/import_wrapped_usage.js",
    ...Object.keys(packages[""].dependencies).map(name => `backend/node_modules/${name}/package.json`),
  ]) {
    const stat = lstatSync(join(root, file));
    if (!stat.isFile() || !stat.size) throw new Error(`Invalid release file: ${file}`);
  }
}

if (require.main === module) {
  if (Number(process.versions.node.split(".")[0]) < 22) {
    throw new Error("The backend requires Node 22 or newer.");
  }
  checkRelease(process.argv[2], require("../../backend/package-lock.json").packages);
}

module.exports = { checkRelease };
