import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import { InMemoryOtpStore } from "../otp/store.js";
import { RecordingEmailSender } from "../email/sender.js";
import { InMemoryUserRepository } from "../users/repository.js";
import { InMemoryStatsRepository } from "../stats/repository.js";
import { InMemoryExpertiseRepository } from "../expertise/repository.js";
import { FakeMatchingClient } from "../matching/client.js";
import { InMemoryAdminUsersRepository } from "../admin/repository.js";
import { InMemoryAuditLogRepository } from "../admin/audit-log-repository.js";
import { FakeGatewayClient } from "../admin/gateway-client.js";
import { FakeLogLevelClient } from "../admin/log-level-client.js";
import { FakePhotoUploadUrlProvider } from "../photos/upload-url.js";
import { signAuthToken } from "../jwt.js";
import { InMemoryCache } from "../cache/cache.js";
import { FakeGdStatsClient } from "./gd-stats-client.js";

const original = process.env.JWT_SECRET;
beforeAll(() => {
  process.env.JWT_SECRET = "test-secret";
});
afterAll(() => {
  process.env.JWT_SECRET = original;
});

async function setup() {
  const users = new InMemoryUserRepository();
  const stats = new InMemoryStatsRepository();
  const gd = new FakeGdStatsClient();
  let clock = 1_000_000;
  const cache = new InMemoryCache(() => clock);
  const app = buildApp(
    new InMemoryOtpStore(),
    new RecordingEmailSender(),
    users,
    new FakePhotoUploadUrlProvider(),
    new InMemoryExpertiseRepository(),
    new FakeMatchingClient(),
    stats,
    new InMemoryAdminUsersRepository(),
    new InMemoryAuditLogRepository(),
    new FakeGatewayClient(),
    new FakeLogLevelClient(),
    { cache, gdStatsClient: gd, now: () => new Date("2026-12-25T10:00:00Z") },
  );
  const { user } = await users.findOrCreateByIdentifier("asha@example.com", true);
  await stats.initializeForUser(user.id);
  await users.updateProfile(user.id, { username: "asha-v", name: "Asha Verma" });
  const auth = { authorization: `Bearer ${signAuthToken(user.id)}` };
  return { app, users, stats, gd, user, auth, advance: (ms: number) => (clock += ms) };
}

describe("public communication profile", () => {
  it("is not found until the person turns it on", async () => {
    const { app } = await setup();
    const res = await app.inject({ method: "GET", url: "/public/profiles/asha-v" });
    expect(res.statusCode).toBe(404);
  });

  it("shows helping and GD record without needing a login, and never email or phone", async () => {
    const { app, auth, gd, user, stats } = await setup();
    await stats.incrementMinutesResolved(user.id, 120);
    await stats.recordRating(user.id, 5);
    gd.byUser.set(user.id, { discussions: 4, organised: 1, topThreeFinishes: 3, firstPlaces: 1, spokenSeconds: 420, points: 61.5 });
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: true } });

    const res = await app.inject({ method: "GET", url: "/public/profiles/ASHA-V" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body).toMatchObject({
      username: "asha-v",
      name: "Asha Verma",
      helping: { minutesResolved: 120, avgRating: 5, ratingCount: 1 },
      gd: { discussions: 4, topThreeFinishes: 3, points: 61.5 },
      generatedAt: "2026-12-25T10:00:00.000Z",
    });
    expect(JSON.stringify(body)).not.toContain("asha@example.com");
    expect(res.headers["cache-control"]).toBe("public, max-age=60");
  });

  it("still shows the page when the GD record can't be read", async () => {
    const { app, auth, gd } = await setup();
    gd.fail = true;
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: true } });
    const res = await app.inject({ method: "GET", url: "/public/profiles/asha-v" });
    expect(res.statusCode).toBe(200);
    expect(res.json().gd).toBeNull();
  });

  it("serves from cache, and a profile change shows straight away", async () => {
    const { app, auth, gd, user } = await setup();
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: true } });
    await app.inject({ method: "GET", url: "/public/profiles/asha-v" });
    gd.byUser.set(user.id, { discussions: 9, organised: 0, topThreeFinishes: 0, firstPlaces: 0, spokenSeconds: 0, points: 0 });
    // cached: the new GD figure is not read yet
    expect((await app.inject({ method: "GET", url: "/public/profiles/asha-v" })).json().gd.discussions).toBe(0);

    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { bio: "JEE 2027" } });
    const fresh = (await app.inject({ method: "GET", url: "/public/profiles/asha-v" })).json();
    expect(fresh.bio).toBe("JEE 2027");
    expect(fresh.gd.discussions).toBe(9);
  });

  it("disappears when turned off and moves with a username change", async () => {
    const { app, auth } = await setup();
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: true } });
    await app.inject({ method: "GET", url: "/public/profiles/asha-v" });
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { username: "asha-verma" } });
    expect((await app.inject({ method: "GET", url: "/public/profiles/asha-v" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/public/profiles/asha-verma" })).statusCode).toBe(200);
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: false } });
    expect((await app.inject({ method: "GET", url: "/public/profiles/asha-verma" })).statusCode).toBe(404);
  });

  it("is not available to under-13s", async () => {
    const { app, auth } = await setup();
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { ageGroup: "under13" } });
    const res = await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { publicProfileEnabled: true } });
    expect(res.statusCode).toBe(400);
  });

  it("does not let under-13s share answer clips", async () => {
    const { app, auth } = await setup();
    await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { ageGroup: "under13" } });
    const res = await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { answerClipsEnabled: true } });
    expect(res.statusCode).toBe(400);
  });

  it("validates the sharing switches", async () => {
    const { app, auth } = await setup();
    const res = await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { answerClipsEnabled: "yes" } });
    expect(res.statusCode).toBe(400);
    const ok = await app.inject({ method: "PATCH", url: "/users/me", headers: auth, payload: { answerClipsEnabled: true } });
    expect(ok.json().answerClipsEnabled).toBe(true);
  });
});
