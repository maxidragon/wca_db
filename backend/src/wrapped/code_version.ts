import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";

/** Compiled code outside this directory that the documents are worked out with. */
const OUTSIDE = ["compute_wrapped.js", "relations.js"];

/**
 * Changes whenever the code behind the documents does. The table carries the version it was
 * built with, so a deploy can tell that its documents come from older code.
 */
export function wrappedCodeVersion(): string {
  const files = [
    ...OUTSIDE.map((name) => path.join(__dirname, "..", name)),
    ...readdirSync(__dirname)
      .sort()
      .map((name) => path.join(__dirname, name)),
  ];
  const hash = createHash("sha256");
  for (const file of files) hash.update(path.basename(file)).update(readFileSync(file));
  return hash.digest("hex");
}
