// @ts-check
// The deploy checks the same settings before it writes .env, before the TS build.

/** @param {NodeJS.ProcessEnv} env */
function apiDatabase(env) {
  const development = env.NODE_ENV === "development";
  const user = env.DB_USER || (development ? "root" : "");
  if (!development && (!user || user.trim() !== user || user.toLowerCase() === "root" || !env.DB_PASS?.trim())) {
    throw new Error("Set DB_USER and DB_PASS for a dedicated read-only API account.");
  }
  return {
    host: env.DB_HOST || "localhost",
    user,
    password: env.DB_PASS || "",
    database: env.DB_NAME || "wca",
  };
}

/** @param {NodeJS.ProcessEnv} env */
function maintenanceDatabase(env) {
  const user = env.MAINTENANCE_DB_USER;
  if (!user || user.trim() !== user || user === env.DB_USER?.trim() || user === env.QUERY_DB_USER?.trim()) {
    throw new Error("Set MAINTENANCE_DB_USER to a separate maintenance account.");
  }
  return {
    host: env.DB_HOST || "localhost",
    user,
    password: env.MAINTENANCE_DB_PASS || "",
    database: env.DB_NAME || "wca",
  };
}

/**
 * Require a direct grant on just this database. Never log the grants, which may
 * include password hashes. MariaDB database grants treat % and _ as wildcards.
 * @param {import("mysql2/promise").Pool | import("mysql2/promise").Connection} db
 * @param {string} database
 */
async function checkApiGrants(db, database) {
  const [rows] = await db.query("SHOW GRANTS FOR CURRENT_USER()");
  const name = database.replace(/`/g, "``").replace(/[_%]/g, "\\$&");
  const select = "GRANT SELECT ON `" + name + "`.* TO ";
  const grants = /** @type {import("mysql2").RowDataPacket[]} */ (rows).map(row => String(Object.values(row)[0]));
  if (!grants.some(line => line.startsWith(select)) ||
      grants.some(line => (!line.startsWith("GRANT USAGE ON *.* TO ") && !line.startsWith(select)) ||
        line.includes("WITH GRANT OPTION"))) {
    throw new Error("The API account must have only SELECT on DB_NAME.");
  }
}

/** @param {NodeJS.ProcessEnv} env */
function deploymentAccounts(env) {
  const api = apiDatabase({ ...env, NODE_ENV: "production" });
  const maintenance = maintenanceDatabase(env);
  if (!maintenance.password.trim() || maintenance.user.toLowerCase() === "root" ||
      maintenance.password === api.password || maintenance.password === env.QUERY_DB_PASS) {
    throw new Error("Set separate MAINTENANCE_DB_USER and MAINTENANCE_DB_PASS for deployment.");
  }
  if (env.QUERY_DB_USER?.trim() === api.user) throw new Error("QUERY_DB_USER must be separate.");
  return { api, maintenance };
}

async function preflight() {
  const mysql = require("mysql2/promise");
  const { api, maintenance } = deploymentAccounts(process.env);
  const reader = await mysql.createConnection(api);
  try {
    await checkApiGrants(reader, api.database);
  } finally {
    await reader.end();
  }
  const writer = await mysql.createConnection(maintenance);
  await writer.end();
}

if (require.main === module) {
  preflight().catch(error => {
    console.error("Database preflight failed:", error.code || error.message);
    process.exitCode = 1;
  });
}

module.exports = { apiDatabase, maintenanceDatabase, deploymentAccounts, checkApiGrants };
