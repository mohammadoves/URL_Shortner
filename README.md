# Linkwell URL Shortener

A self-hosted URL shortener with user accounts, custom codes, redirect controls, click analytics, Redis caching, and request rate limits.

## Requirements

- Node.js 20+
- Redis (optional for running locally; enabled by default when `REDIS_URL` is set)

SQLite stores accounts, links, and click events. Redis caches short-code lookups for one hour. If Redis is unavailable, the service logs the cache error and continues using SQLite.

## Run locally

```powershell
npm install
Copy-Item .env.example .env
docker compose up -d redis
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Change `JWT_SECRET` in `.env` before exposing the service. When running without Redis, leave `REDIS_URL` blank to disable the cache, or keep it set and the server will fall back to SQLite if Redis cannot be reached.

## API

All management endpoints require `Authorization: Bearer <token>`. Register or log in to receive a token.

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `POST` | `/api/auth/register` | Create an account (`email`, `password`; password 8–72 bytes) |
| `POST` | `/api/auth/login` | Sign in |
| `GET` | `/api/auth/me` | Get current account |
| `GET` | `/api/urls` | List owned links and click totals |
| `POST` | `/api/urls` | Create (`destinationUrl`, optional `customCode`) |
| `PATCH` | `/api/urls/:id` | Change `destinationUrl` and/or set `active` |
| `DELETE` | `/api/urls/:id` | Delete a link and its analytics |
| `GET` | `/api/urls/:id/analytics` | Get click totals, daily activity, and referrers |
| `GET` | `/:code` | Redirect to the destination and record a click |
| `GET` | `/health` | Health check |

Only HTTP and HTTPS destinations are accepted. Custom codes are 3–32 letters, digits, hyphens, or underscores. Click analytics record timestamp and HTTP referrer only; IP addresses and user agents are not stored.

## Rate limits

- Authentication: 10 attempts per IP per 15 minutes.
- API: 300 requests per IP per 15 minutes.
- Short-link redirects: 120 requests per IP per 15 minutes.

Limits use the server's in-memory store and reset when it restarts. For multi-instance deployments, configure a shared rate-limit store before scaling out.

## Tests

```powershell
npm test
```
