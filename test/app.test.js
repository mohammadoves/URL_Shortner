const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { createDatabase } = require("../src/db");
const { createApp } = require("../src/app");

let db;
let app;
const cacheValues = new Map();
const cache = {
  async get(code) { return cacheValues.get(code) || null; },
  async set(code, value) { cacheValues.set(code, value); },
  async del(code) { cacheValues.delete(code); },
  async close() {}
};

before(() => {
  db = createDatabase(":memory:");
  app = createApp({ db, cache });
});

after(() => db.close());

test("serves the dashboard and health endpoint", async () => {
  const page = await request(app).get("/");
  assert.equal(page.status, 200);
  assert.match(page.text, /Linkwell/);

  const health = await request(app).get("/health");
  assert.deepEqual(health.body, { status: "ok" });

  const missingApi = await request(app).get("/api/not-a-route");
  assert.equal(missingApi.status, 404);
  assert.equal(missingApi.body.error, "API endpoint not found.");
});

async function createAccount(email) {
  const response = await request(app).post("/api/auth/register").send({
    email,
    password: "a-secure-password"
  });
  assert.equal(response.status, 201);
  return response.body.token;
}

test("authenticated users can create, redirect, manage, and inspect custom URLs", async () => {
  const token = await createAccount("owner@example.com");
  const auth = { Authorization: `Bearer ${token}` };
  const created = await request(app).post("/api/urls").set(auth).send({
    destinationUrl: "https://example.com/article",
    customCode: "my-article"
  });

  assert.equal(created.status, 201);
  assert.equal(created.body.url.code, "my-article");

  const redirect = await request(app).get("/my-article").set("Referer", "https://search.example/");
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.location, "https://example.com/article");

  const analytics = await request(app).get(`/api/urls/${created.body.url.id}/analytics`).set(auth);
  assert.equal(analytics.status, 200);
  assert.equal(analytics.body.analytics.total, 1);
  assert.equal(analytics.body.analytics.topReferrers[0].referrer, "https://search.example/");

  const updated = await request(app).patch(`/api/urls/${created.body.url.id}`).set(auth).send({
    destinationUrl: "https://example.org/new",
    active: false
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.url.destinationUrl, "https://example.org/new");
  assert.equal((await request(app).get("/my-article")).status, 410);
});

test("rejects unsafe URLs and prevents one account from managing another account's URL", async () => {
  const ownerToken = await createAccount("owner2@example.com");
  const otherToken = await createAccount("other@example.com");
  const invalid = await request(app).post("/api/urls")
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({ destinationUrl: "javascript:alert(1)" });
  assert.equal(invalid.status, 400);

  const created = await request(app).post("/api/urls")
    .set("Authorization", `Bearer ${ownerToken}`)
    .send({ destinationUrl: "https://example.com/" });
  const forbidden = await request(app).delete(`/api/urls/${created.body.url.id}`)
    .set("Authorization", `Bearer ${otherToken}`);
  assert.equal(forbidden.status, 404);
});
