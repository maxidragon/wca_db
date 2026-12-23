const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const DIST = path.join(__dirname, "../dist");

/** The version of a copy of the compiled code, after `change` was made to it. */
function versionAfter(change) {
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "wrapped-code-"));
  try {
    fs.cpSync(path.join(DIST, "wrapped"), path.join(copy, "wrapped"), { recursive: true });
    for (const file of ["compute_wrapped.js", "relations.js", "person.js"]) {
      fs.copyFileSync(path.join(DIST, file), path.join(copy, file));
    }
    change(copy);
    return require(path.join(copy, "wrapped/code_version.js")).wrappedCodeVersion();
  } finally {
    fs.rmSync(copy, { recursive: true });
  }
}

const append = (file) => (copy) => fs.appendFileSync(path.join(copy, file), "\n// changed");

test("the version follows the code the documents are worked out with, and only that", () => {
  const { wrappedCodeVersion } = require("../dist/wrapped/code_version");
  const version = wrappedCodeVersion();
  assert.equal(versionAfter(() => {}), version, "the same code elsewhere, as in a new release");
  assert.equal(versionAfter(append("person.js")), version);
  for (const file of ["wrapped/people.js", "compute_wrapped.js", "relations.js"]) {
    assert.notEqual(versionAfter(append(file)), version, file);
  }
  const added = (copy) => fs.writeFileSync(path.join(copy, "wrapped/new_part.js"), "");
  assert.notEqual(versionAfter(added), version, "a new file");
});
