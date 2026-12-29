const path = require("node:path");
const crypto = require("node:crypto");
const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CODE_PATTERN = /^[a-zA-Z0-9_-]{3,32}$/;
if (process.env.NODE_ENV === "production" && !process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET must be set in production.");
}
const JWT_SECRET = process.env.JWT_SECRET || "local-development-secret-change-me";
const BASE_URL = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`).replace(/\/+$/, "");

function validateDestination(value) {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password;
  } catch {
    return false;
  }
}

function createApp({ db, cache }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet({ contentSecurityPolicy: false }));
  app.use(express.json({ limit: "10kb" }));

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false
  });
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: { error: "Too many authentication attempts. Try again later." }
  });
  const redirectLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 120,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    message: "Too many requests. Please try again later."
  });

  function requireAuth(req, res, next) {
    const authorization = req.get("authorization") || "";
    const [scheme, token] = authorization.split(" ");
    if (scheme !== "Bearer" || !token) {
      return res.status(401).json({ error: "Authentication required." });
    }
    try {
      req.user = jwt.verify(token, JWT_SECRET);
      return next();
    } catch {
      return res.status(401).json({ error: "Invalid or expired token." });
    }
  }

  function publicLink(row) {
    return {
      id: row.id,
      code: row.code,
      shortUrl: `${BASE_URL}/${row.code}`,
      destinationUrl: row.destination_url,
      active: Boolean(row.is_active),
      clicks: row.clicks || 0,
      createdAt: row.created_at
    };
  }

  app.get("/health", (_req, res) => res.json({ status: "ok" }));

  app.use("/api", apiLimiter);
  app.post("/api/auth/register", authLimiter, async (req, res, next) => {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body.password;
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      return res.status(400).json({ error: "Enter a valid email address." });
    }
    if (typeof password !== "string" || password.length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: "Password must be 8–72 bytes long." });
    }

    try {
      const passwordHash = await bcrypt.hash(password, 12);
      const result = db.prepare("INSERT INTO users (email, password_hash) VALUES (?, ?)")
        .run(email, passwordHash);
      return res.status(201).json({
        token: jwt.sign({ sub: String(result.lastInsertRowid), email }, JWT_SECRET, { expiresIn: "7d" }),
        user: { id: result.lastInsertRowid, email }
      });
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "An account with that email already exists." });
      }
      return next(error);
    }
  });

  app.post("/api/auth/login", authLimiter, async (req, res, next) => {
    const body = req.body || {};
    const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = body.password;
    if (typeof password !== "string") {
      return res.status(400).json({ error: "Email and password are required." });
    }
    try {
      const user = db.prepare("SELECT id, email, password_hash FROM users WHERE email = ?").get(email);
      if (!user || !(await bcrypt.compare(password, user.password_hash))) {
        return res.status(401).json({ error: "Email or password is incorrect." });
      }
      return res.json({
        token: jwt.sign({ sub: String(user.id), email: user.email }, JWT_SECRET, { expiresIn: "7d" }),
        user: { id: user.id, email: user.email }
      });
    } catch (error) {
      return next(error);
    }
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    res.json({ user: { id: Number(req.user.sub), email: req.user.email } });
  });

  app.get("/api/urls", requireAuth, (req, res) => {
    const rows = db.prepare(`
      SELECT l.*, COUNT(c.id) AS clicks
      FROM links l LEFT JOIN clicks c ON c.link_id = l.id
      WHERE l.user_id = ?
      GROUP BY l.id
      ORDER BY l.created_at DESC
    `).all(Number(req.user.sub));
    res.json({ urls: rows.map(publicLink) });
  });

  app.post("/api/urls", requireAuth, (req, res, next) => {
    const body = req.body || {};
    const destinationUrl = body.destinationUrl;
    const customCode = body.customCode;
    if (!validateDestination(destinationUrl)) {
      return res.status(400).json({ error: "Use a valid HTTP or HTTPS destination URL (max 2048 characters)." });
    }
    if (customCode !== undefined && customCode !== "" &&
        (typeof customCode !== "string" || !CODE_PATTERN.test(customCode))) {
      return res.status(400).json({ error: "Custom codes must be 3–32 letters, numbers, hyphens, or underscores." });
    }

    try {
      let code = customCode || "";
      if (code) {
        const collision = db.prepare("SELECT 1 FROM links WHERE code = ?").get(code);
        if (collision) return res.status(409).json({ error: "That custom code is already in use." });
      } else {
        for (let attempt = 0; attempt < 5; attempt += 1) {
          code = crypto.randomBytes(6).toString("base64url").slice(0, 8);
          if (!db.prepare("SELECT 1 FROM links WHERE code = ?").get(code)) break;
          code = "";
        }
        if (!code) throw new Error("Could not generate a unique short code.");
      }

      const result = db.prepare(
        "INSERT INTO links (user_id, code, destination_url) VALUES (?, ?, ?)"
      ).run(Number(req.user.sub), code, destinationUrl);
      const row = db.prepare("SELECT * FROM links WHERE id = ?").get(result.lastInsertRowid);
      const link = publicLink(row);
      void cache.set(code, { destination_url: destinationUrl, is_active: 1, id: row.id });
      return res.status(201).json({ url: link });
    } catch (error) {
      if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
        return res.status(409).json({ error: "That short code is already in use." });
      }
      return next(error);
    }
  });

  app.patch("/api/urls/:id", requireAuth, async (req, res, next) => {
    const link = db.prepare("SELECT * FROM links WHERE id = ? AND user_id = ?")
      .get(Number(req.params.id), Number(req.user.sub));
    if (!link) return res.status(404).json({ error: "Short URL not found." });

    const body = req.body || {};
    const destinationUrl = body.destinationUrl;
    const active = body.active;
    if (destinationUrl !== undefined && !validateDestination(destinationUrl)) {
      return res.status(400).json({ error: "Use a valid HTTP or HTTPS destination URL (max 2048 characters)." });
    }
    if (active !== undefined && typeof active !== "boolean") {
      return res.status(400).json({ error: "Active must be true or false." });
    }

    try {
      db.prepare(`
        UPDATE links
        SET destination_url = ?, is_active = ?
        WHERE id = ? AND user_id = ?
      `).run(
        destinationUrl === undefined ? link.destination_url : destinationUrl,
        active === undefined ? link.is_active : Number(active),
        link.id,
        Number(req.user.sub)
      );
      const updated = db.prepare(`
        SELECT l.*, (SELECT COUNT(*) FROM clicks WHERE link_id = l.id) AS clicks
        FROM links l WHERE l.id = ?
      `).get(link.id);
      await cache.del(link.code);
      return res.json({ url: publicLink(updated) });
    } catch (error) {
      return next(error);
    }
  });

  app.delete("/api/urls/:id", requireAuth, async (req, res) => {
    const link = db.prepare("SELECT code FROM links WHERE id = ? AND user_id = ?")
      .get(Number(req.params.id), Number(req.user.sub));
    if (!link) return res.status(404).json({ error: "Short URL not found." });
    db.prepare("DELETE FROM links WHERE id = ? AND user_id = ?")
      .run(Number(req.params.id), Number(req.user.sub));
    await cache.del(link.code);
    return res.status(204).end();
  });

  app.get("/api/urls/:id/analytics", requireAuth, (req, res) => {
    const link = db.prepare("SELECT * FROM links WHERE id = ? AND user_id = ?")
      .get(Number(req.params.id), Number(req.user.sub));
    if (!link) return res.status(404).json({ error: "Short URL not found." });
    const total = db.prepare("SELECT COUNT(*) AS count FROM clicks WHERE link_id = ?").get(link.id).count;
    const byDay = db.prepare(`
      SELECT date(clicked_at) AS date, COUNT(*) AS clicks
      FROM clicks WHERE link_id = ?
      GROUP BY date(clicked_at) ORDER BY date DESC LIMIT 30
    `).all(link.id);
    const topReferrers = db.prepare(`
      SELECT COALESCE(referrer, 'Direct / unknown') AS referrer, COUNT(*) AS clicks
      FROM clicks WHERE link_id = ?
      GROUP BY referrer ORDER BY clicks DESC LIMIT 10
    `).all(link.id);
    res.json({ analytics: { total, byDay, topReferrers } });
  });

  app.use("/api", (_req, res) => res.status(404).json({ error: "API endpoint not found." }));
  app.use(express.static(path.join(__dirname, "..", "public")));

  app.get("/:code", redirectLimiter, async (req, res, next) => {
    const { code } = req.params;
    if (!CODE_PATTERN.test(code)) return res.status(404).send("Short URL not found.");
    try {
      let link = await cache.get(code);
      if (!link) {
        link = db.prepare("SELECT id, destination_url, is_active FROM links WHERE code = ?").get(code);
        if (link) void cache.set(code, {
          id: link.id,
          destination_url: link.destination_url,
          is_active: link.is_active
        });
      }
      if (!link) return res.status(404).send("Short URL not found.");
      if (!link.is_active) return res.status(410).send("This short URL is disabled.");

      const referrer = req.get("referer");
      const safeReferrer = referrer && referrer.length <= 2048 ? referrer : null;
      const recordClick = db.transaction(() => {
        db.prepare("INSERT INTO clicks (link_id, referrer) VALUES (?, ?)").run(link.id, safeReferrer);
      });
      recordClick();
      return res.redirect(302, link.destination_url);
    } catch (error) {
      return next(error);
    }
  });

  app.use((_req, res) => res.status(404).send("Page not found."));

  app.use((error, _req, res, _next) => {
    console.error(error);
    if (res.headersSent) return;
    return res.status(500).json({ error: "An unexpected server error occurred." });
  });

  return app;
}

module.exports = { createApp };
