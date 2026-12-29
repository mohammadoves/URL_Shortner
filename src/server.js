require("dotenv").config();

const { createDatabase } = require("./db");
const { createRedisCache } = require("./cache");
const { createApp } = require("./app");

const port = Number(process.env.PORT || 3000);
const db = createDatabase();
const cache = createRedisCache();
const app = createApp({ db, cache });
const server = app.listen(port, () => {
  console.log(`URL shortener listening on ${process.env.BASE_URL || `http://localhost:${port}`}`);
});

function shutdown() {
  server.close(async () => {
    await cache.close();
    db.close();
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
