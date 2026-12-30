// Preloaded only in the HTTP test server. Let derived-table checks pass so that
// a database failure exercises each route's 500 response, rather than a 503.
const mysql = require("mysql2/promise");
const assert = require("node:assert/strict");

const failingPool = {
  async query(sql) {
    if (sql === "SHOW GRANTS FOR CURRENT_USER()") {
      return [[{ grant: "GRANT SELECT ON `wca`.* TO api_reader" }]];
    }
    if (
      sql === "SELECT 1 FROM linkings LIMIT 1" ||
      sql === "SELECT 1 AS ok FROM best_ever_ranks LIMIT 1" ||
      sql.startsWith("SELECT (SELECT 1 FROM statistics_")
    ) {
      if (!full) return [[{ ok: 1 }]];
    }
    if (full) throw new Error("Queue limit reached.");
    throw new Error("Table 'fixture.internal_table' doesn't exist");
  },
  pool: {
    getConnection(done) {
      done(new Error(full ? "Queue limit reached." : "Invalid query"));
    },
  },
};

mysql.createPool = ({ connectionLimit, queueLimit }) => {
  assert.equal(queueLimit, connectionLimit * 2);
  return failingPool;
};

let full = false;
process.on("message", (busy) => {
  full = busy;
  process.send("ready");
});
