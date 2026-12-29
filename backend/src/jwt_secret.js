// @ts-check
// Dev and deploy both need this check before the first TypeScript build.
const { randomBytes } = require("node:crypto");

/** @param {string | undefined} secret */
function jwtSecret(secret, { development = false } = {}) {
  const value = secret?.trim();
  if (secret && value && value !== "supersecretjwt" && value !== "replace-with-a-long-random-string") {
    return secret;
  }
  if (development) return randomBytes(32).toString("hex");
  throw new Error("Set JWT_SECRET to a private random value before starting the backend.");
}

if (require.main === module) jwtSecret(process.env.JWT_SECRET);

module.exports = { jwtSecret };
