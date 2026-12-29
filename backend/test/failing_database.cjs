// Preloaded only in the HTTP test server. Let derived-table checks pass so that
// a database failure exercises each route's 500 response, rather than a 503.
const mysql = require("mysql2/promise");

mysql.createPool = () => ({
  async query(sql) {
    if (
      sql === "SELECT 1 FROM linkings LIMIT 1" ||
      sql === "SELECT 1 AS ok FROM best_ever_ranks LIMIT 1" ||
      sql.startsWith("SELECT (SELECT 1 FROM statistics_")
    ) {
      return [[{ ok: 1 }]];
    }
    throw new Error("Table 'fixture.internal_table' doesn't exist");
  },
});
