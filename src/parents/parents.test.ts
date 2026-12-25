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
import { FakeChildActivitySource } from "./activity-client.js";
import { generateInviteCode, startOfMonth } from "./service.js";

const original = { jwt: process.env.JWT_SECRET, internal: process.env.INTERNAL_SERVICE_TOKEN };
beforeAll(() => {
  process.env.JWT_SECRET = "test-secret";
  process.env.INTERNAL_SERVICE_TOKEN = "internal";
});
afterAll(() => {
  process.env.JWT_SECRET = original.jwt;
  process.env.INTERNAL_SERVICE_TOKEN = original.internal;
});

async function setup() {
  const users = new InMemoryUserRepository();
  const activity = new FakeChildActivitySource();
  let now = new Date("2026-12-25T10:00:00Z");
  const app = buildApp(
    new InMemoryOtpStore(),
    new RecordingEmailSender(),
    users,
    new FakePhotoUploadUrlProvider(),
    new InMemoryExpertiseRepository(),
    new FakeMatchingClient(),
    new InMemoryStatsRepository(),
    new InMemoryAdminUsersRepository(),
    new InMemoryAuditLogRepository(),
    new FakeGatewayClient(),
    new FakeLogLevelClient(),
    { childActivity: activity, now: () => now },
  );
  const person = async (email: string, name: string) => {
    const { user } = await users.findOrCreateByIdentifier(email, true);
    await users.updateProfile(user.id, { name });
    return { id: user.id, auth: { authorization: `Bearer ${signAuthToken(user.id)}` } };
  };
  const child = await person("asha@example.com", "Asha");
  const parent = await person("mum@example.com", "Sunita");
  const helper = await person("ravi@example.com", "Ravi Kumar");
  return { app, activity, child, parent, helper, setNow: (d: Date) => (now = d), person };
}

async function link(app: Awaited<ReturnType<typeof setup>>["app"], child: { auth: object }, parent: { auth: object }) {
  const { code } = (await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth })).json();
  return app.inject({ method: "POST", url: "/users/me/children", headers: parent.auth, payload: { code } });
}

describe("parent links", () => {
  it("links a parent with the learner's one-time code, seen from both sides", async () => {
    const { app, child, parent } = await setup();
    const res = await link(app, child, parent);
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ parentUserId: parent.id, childUserId: child.id, shareNotes: false, monthlyLimitCents: null });

    const children = (await app.inject({ method: "GET", url: "/users/me/children", headers: parent.auth })).json();
    expect(children[0].child.name).toBe("Asha");
    const parents = (await app.inject({ method: "GET", url: "/users/me/parents", headers: child.auth })).json();
    expect(parents[0].parent.name).toBe("Sunita");
  });

  it("accepts the code typed loosely, and only once", async () => {
    const { app, child, parent, person } = await setup();
    const { code } = (await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth })).json();
    const loose = `${code.slice(0, 4).toLowerCase()} ${code.slice(4)}`;
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: parent.auth, payload: { code: loose } })).statusCode).toBe(201);
    const other = await person("dad@example.com", "Raj");
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: other.auth, payload: { code } })).statusCode).toBe(404);
  });

  it("refuses an expired code, your own code, and a second link to the same learner", async () => {
    const { app, child, parent, setNow } = await setup();
    const { code } = (await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth })).json();
    setNow(new Date("2026-12-26T10:00:01Z"));
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: parent.auth, payload: { code } })).statusCode).toBe(404);

    const own = (await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth })).json().code;
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: child.auth, payload: { code: own } })).statusCode).toBe(400);

    expect((await link(app, child, parent)).statusCode).toBe(201);
    expect((await link(app, child, parent)).statusCode).toBe(409);
  });

  it("keeps the code working after a refused attempt, so the real parent can still use it", async () => {
    const { app, child, parent } = await setup();
    const { code } = (await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth })).json();
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: child.auth, payload: { code } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/users/me/children", headers: parent.auth, payload: { code } })).statusCode).toBe(201);
  });

  it("allows at most two parents", async () => {
    const { app, child, parent, person } = await setup();
    await link(app, child, parent);
    await link(app, child, await person("dad@example.com", "Raj"));
    const third = await app.inject({ method: "POST", url: "/users/me/parent-invite", headers: child.auth });
    expect(third.statusCode).toBe(409);
  });

  it("lets only the parent set a limit and only the learner share notes", async () => {
    const { app, child, parent } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    expect((await app.inject({ method: "PATCH", url: `/users/me/children/${linkId}`, headers: child.auth, payload: { monthlyLimitCents: 0 } })).statusCode).toBe(404);
    const limited = await app.inject({ method: "PATCH", url: `/users/me/children/${linkId}`, headers: parent.auth, payload: { monthlyLimitCents: 50000 } });
    expect(limited.json().monthlyLimitCents).toBe(50000);
    expect((await app.inject({ method: "PATCH", url: `/users/me/children/${linkId}`, headers: parent.auth, payload: { monthlyLimitCents: -1 } })).statusCode).toBe(400);

    expect((await app.inject({ method: "PATCH", url: `/users/me/parents/${linkId}`, headers: parent.auth, payload: { shareNotes: true } })).statusCode).toBe(404);
    const shared = await app.inject({ method: "PATCH", url: `/users/me/parents/${linkId}`, headers: child.auth, payload: { shareNotes: true } });
    expect(shared.json().shareNotes).toBe(true);
  });

  it("can be removed by either side", async () => {
    const { app, child, parent } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    expect((await app.inject({ method: "DELETE", url: `/users/me/parents/${linkId}`, headers: child.auth })).statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/users/me/children", headers: parent.auth })).json()).toEqual([]);
  });

  it("shows the parent sessions with helper names and this month's spend, notes only when shared", async () => {
    const { app, child, parent, helper, activity } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    activity.sessionsByUser.set(child.id, [
      { id: "b1", scheduledAt: "2026-12-24T10:00:00Z", durationMins: 30, amountCents: 9900, paymentMethod: "money", status: "completed", resolverUserId: helper.id, doubtTitle: "Dot product" },
    ]);
    activity.spendByUser.set(child.id, 9900);
    activity.notesByUser.set(child.id, [{ id: "n1", referenceType: "booking", sentAt: null, summary: "Dot product is projection" }]);

    const first = (await app.inject({ method: "GET", url: `/users/me/children/${linkId}/overview`, headers: parent.auth })).json();
    expect(first.sessions[0]).toMatchObject({ doubtTitle: "Dot product", resolverName: "Ravi Kumar" });
    expect(first.spend).toEqual({ monthCents: 9900, limitCents: null });
    expect(first.notes).toBeNull();
    expect(first.notesShared).toBe(false);
    expect(activity.notesCalls).toBe(0);

    await app.inject({ method: "PATCH", url: `/users/me/parents/${linkId}`, headers: child.auth, payload: { shareNotes: true } });
    const second = (await app.inject({ method: "GET", url: `/users/me/children/${linkId}/overview`, headers: parent.auth })).json();
    expect(second.notes[0].summary).toBe("Dot product is projection");
  });

  it("hides only the part whose service is down", async () => {
    const { app, child, parent, activity } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    activity.failing.add("spend");
    const res = await app.inject({ method: "GET", url: `/users/me/children/${linkId}/overview`, headers: parent.auth });
    expect(res.statusCode).toBe(200);
    expect(res.json().spend).toBeNull();
    expect(res.json().sessions).toEqual([]);
  });

  it("never shows another family's overview", async () => {
    const { app, child, parent, person } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    const stranger = await person("x@example.com", "X");
    expect((await app.inject({ method: "GET", url: `/users/me/children/${linkId}/overview`, headers: stranger.auth })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/users/me/children/${linkId}/overview`, headers: child.auth })).statusCode).toBe(404);
  });

  it("gives other services a learner's parents and limits", async () => {
    const { app, child, parent } = await setup();
    const linkId = (await link(app, child, parent)).json().id;
    await app.inject({ method: "PATCH", url: `/users/me/children/${linkId}`, headers: parent.auth, payload: { monthlyLimitCents: 20000 } });
    const res = await app.inject({ method: "GET", url: `/internal/users/${child.id}/parents`, headers: { "x-internal-service-token": "internal" } });
    expect(res.json()).toEqual({ parents: [{ parentUserId: parent.id, monthlyLimitCents: 20000 }] });
    expect((await app.inject({ method: "GET", url: `/internal/users/${child.id}/parents` })).statusCode).toBe(401);
  });
});

describe("helpers", () => {
  it("makes 8-character codes without look-alike characters", () => {
    for (let i = 0; i < 50; i++) expect(generateInviteCode()).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
  });

  it("starts the month at midnight UTC on the 1st", () => {
    expect(startOfMonth(new Date("2026-12-25T10:00:00Z")).toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });
});
