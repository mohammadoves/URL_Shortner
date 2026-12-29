const Redis = require("ioredis");

function createRedisCache(redisUrl = process.env.REDIS_URL) {
  if (!redisUrl) {
    return {
      async get() { return null; },
      async set() {},
      async del() {},
      async close() {}
    };
  }

  const redis = new Redis(redisUrl, {
    lazyConnect: true,
    maxRetriesPerRequest: 1,
    retryStrategy: (attempt) => Math.min(attempt * 250, 3000)
  });
  redis.on("error", (error) => {
    console.warn(`Redis cache unavailable: ${error.message}`);
  });
  redis.connect().catch(() => {});

  return {
    async get(code) {
      try {
        const value = await redis.get(`short-url:${code}`);
        return value ? JSON.parse(value) : null;
      } catch {
        return null;
      }
    },
    async set(code, link) {
      try {
        await redis.set(`short-url:${code}`, JSON.stringify(link), "EX", 3600);
      } catch {
        // A cache write failure must not make link creation or redirects unavailable.
      }
    },
    async del(code) {
      try {
        await redis.del(`short-url:${code}`);
      } catch {
        // The next cache read will fall back to SQLite.
      }
    },
    async close() {
      if (redis.status !== "end") await redis.quit();
    }
  };
}

module.exports = { createRedisCache };
