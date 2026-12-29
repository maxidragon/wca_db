const { jwtSecret } = require("./src/jwt_secret");

// Only the key needs to survive restarts. Let the server reload other settings as usual.
const { parsed } = require("dotenv").config({ processEnv: {}, quiet: true });
process.env.JWT_SECRET = jwtSecret(process.env.JWT_SECRET ?? parsed?.JWT_SECRET, { development: true });
process.env.NODE_ENV = "development";
require("nodemon/bin/nodemon");
