import { FastifyReply, FastifyRequest } from "fastify";
import { verifyAuthToken } from "./jwt.js";

// The signed-in user's id from the bearer token, or undefined after replying 401. Shared by
// app.ts and the route modules (public profile, parent links).
export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<string | undefined> {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
  if (!token) {
    request.log.warn("auth rejected: missing bearer token");
    reply.code(401).send({ error: "missing bearer token" });
    return undefined;
  }

  try {
    return verifyAuthToken(token).sub;
  } catch (err) {
    request.log.warn({ err }, "auth rejected: invalid or expired token");
    reply.code(401).send({ error: "invalid or expired token" });
    return undefined;
  }
}
