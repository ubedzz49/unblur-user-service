import { FastifyInstance, FastifyReply } from "fastify";
import { requireAuth } from "../auth.js";
import { requireInternalServiceToken } from "../internal-auth.js";
import { ParentLinkError, ParentLinkService } from "./service.js";

// HTTP for the optional parent view. The learner's side lives under /users/me/parents, the
// parent's under /users/me/children; the rules are in ParentLinkService.

async function handle<T>(reply: FastifyReply, work: () => Promise<T>) {
  try {
    return reply.send(await work());
  } catch (err) {
    if (err instanceof ParentLinkError) return reply.code(err.status).send({ error: err.message });
    throw err;
  }
}

export function registerParentLinkRoutes(app: FastifyInstance, service: ParentLinkService): void {
  // learner: make a one-time code for a parent
  app.post("/users/me/parent-invite", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, () => service.createInvite(userId));
  });

  app.get("/users/me/parents", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, () => service.listParents(userId));
  });

  app.patch<{ Params: { linkId: string }; Body: { shareNotes?: unknown } }>("/users/me/parents/:linkId", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    const { shareNotes } = request.body ?? {};
    if (typeof shareNotes !== "boolean") return reply.code(400).send({ error: "shareNotes must be true or false" });
    return handle(reply, () => service.setShareNotes(userId, request.params.linkId, shareNotes));
  });

  app.delete<{ Params: { linkId: string } }>("/users/me/parents/:linkId", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, async () => {
      await service.unlink(userId, request.params.linkId);
      return { removed: true };
    });
  });

  // parent: enter the learner's code
  app.post<{ Body: { code?: unknown } }>("/users/me/children", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    const { code } = request.body ?? {};
    if (typeof code !== "string" || !code.trim()) return reply.code(400).send({ error: "code is required" });
    return handle(reply.code(201), () => service.acceptInvite(userId, code));
  });

  app.get("/users/me/children", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, () => service.listChildren(userId));
  });

  app.get<{ Params: { linkId: string } }>("/users/me/children/:linkId/overview", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, () => service.overview(userId, request.params.linkId));
  });

  app.patch<{ Params: { linkId: string }; Body: { monthlyLimitCents?: unknown } }>(
    "/users/me/children/:linkId",
    async (request, reply) => {
      const userId = await requireAuth(request, reply);
      if (!userId) return;
      const { monthlyLimitCents } = request.body ?? {};
      if (monthlyLimitCents !== null && typeof monthlyLimitCents !== "number") {
        return reply.code(400).send({ error: "monthlyLimitCents must be a number or null" });
      }
      return handle(reply, () => service.setMonthlyLimit(userId, request.params.linkId, monthlyLimitCents));
    },
  );

  app.delete<{ Params: { linkId: string } }>("/users/me/children/:linkId", async (request, reply) => {
    const userId = await requireAuth(request, reply);
    if (!userId) return;
    return handle(reply, async () => {
      await service.unlink(userId, request.params.linkId);
      return { removed: true };
    });
  });

  // internal: payment-service checks spend limits, resolution-service sends booking alerts
  app.get<{ Params: { id: string } }>("/internal/users/:id/parents", async (request, reply) => {
    if (!requireInternalServiceToken(request, reply)) return;
    return reply.send({ parents: await service.parentsOf(request.params.id) });
  });
}
