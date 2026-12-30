import { readFileSync } from "node:fs";

// The client prints SHOW GRANTS in raw batch mode. It can include password
// hashes. Never echo these rows, even on an unsupported server version.
export function checkImportGrants(grants: string, staging: string) {
  const name = staging.replace(/_/g, "\\_");
  const required = new Set(["SELECT", "INSERT", "DELETE", "CREATE", "DROP", "INDEX", "ALTER", "LOCK TABLES"]);
  const invalid = new Error("Expected a direct import grant on the staging database only");
  for (const grant of grants.trimEnd().split("\n")) {
    if (grant.includes("WITH GRANT OPTION")) throw invalid;
    if (grant.startsWith("GRANT USAGE ON *.* TO ")) continue;
    const match = /^GRANT ([A-Z ,]+) ON `([^`]+)`\.\* TO /.exec(grant);
    if (!match || match[2] !== name) throw invalid;
    for (const privilege of match[1].split(", ")) {
      if (!required.delete(privilege)) throw invalid;
    }
  }
  if (required.size) throw invalid;
}

export function ranksMetadata(input: string) {
  if (Buffer.byteLength(input) > 65536) throw new Error("Ranks metadata too large");
  let metadata;
  try {
    metadata = JSON.parse(input);
  } catch {
    throw new Error("Malformed ranks metadata");
  }
  const date = metadata?.export_date;
  const version = metadata?.export_format_version;
  if (typeof version !== "string" || !/^v?2\.\d{1,6}(?:\.\d{1,6})?$/.test(version))
    throw new Error("Unsupported results export version");
  if (typeof date !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z| UTC|[+-]\d{2}:?\d{2})?)?$/.test(date) ||
      date.length > 64 || !Number.isFinite(Date.parse(date)) ||
      new Date(date.slice(0, 10)).toISOString().slice(0, 10) !== date.slice(0, 10))
    throw new Error("Invalid results export date");
  return [date, version];
}

// SQL identifiers arrive as hex so a newline or tab in a name cannot split a row.
// Build every pair from validated names, without GROUP_CONCAT truncation.
export function renamePairs(rows: string, from: string, to: string) {
  const names = new Set<string>();
  for (const row of rows.trimEnd().split("\n")) {
    if (!row) continue;
    const [hex, type, engine] = row.split("\t");
    const table = Buffer.from(hex, "hex").toString("utf8");
    // A few tables of the export are MyISAM. Other engines can read files or remote servers.
    if (type !== "BASE TABLE" || !["InnoDB", "MyISAM"].includes(engine) || !/^[a-zA-Z0-9_]{1,64}$/.test(table))
      throw new Error("Expected simple InnoDB or MyISAM tables only");
    names.add(table);
  }
  return [...names].map(table => `\`${from}\`.\`${table}\` TO \`${to}\`.\`${table}\``).join(",");
}

if (require.main === module) {
  const [command, from, to] = process.argv.slice(2);
  try {
    const input = readFileSync(0, "utf8");
    if (command === "grants") checkImportGrants(input, from);
    else if (command === "metadata") console.log(ranksMetadata(input).join("\t"));
    else if (command === "pairs") console.log(renamePairs(input, from, to));
    else throw new Error("Unknown import check");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Import check failed");
    process.exitCode = 1;
  }
}
