import { FastifyInstance } from "fastify";
import { Cache } from "../cache/cache.js";
import { UserRepository } from "../users/repository.js";
import { StatsRepository } from "../stats/repository.js";
import { ExpertiseRepository } from "../expertise/repository.js";
import { GdStats, GdStatsClient } from "./gd-stats-client.js";

// The public communication profile: a page anyone can open without an account, so a learner can
// put their GD record and helping record on a CV or an application. Unblur serves the numbers,
// which is what makes them worth something. Opt-in, and off for under-13s.

export interface PublicProfile {
  username: string;
  name: string | null;
  photoUrl: string | null;
  bio: string | null;
  memberSince: string;
  expertise: { subject: string; level: string }[];
  helping: { minutesResolved: number; avgRating: number; ratingCount: number };
  // null when gd-service could not be reached; the rest of the page still shows
  gd: GdStats | null;
  generatedAt: string;
}

export interface PublicProfileDeps {
  userRepository: UserRepository;
  statsRepository: StatsRepository;
  expertiseRepository: ExpertiseRepository;
  gdStatsClient: GdStatsClient;
  cache: Cache;
  now?: () => Date;
}

export const PUBLIC_PROFILE_TTL_SECONDS = 300;
export const publicProfileCacheKey = (username: string) => `public-profile:${username.toLowerCase()}`;

export class PublicProfileService {
  constructor(private readonly deps: PublicProfileDeps) {}

  // null for "no such public profile": a private profile and a missing one look the same, so the
  // page can't be used to find out who has an account
  async get(username: string): Promise<PublicProfile | null> {
    const key = publicProfileCacheKey(username);
    const cached = await this.deps.cache.get<PublicProfile>(key);
    if (cached) return cached;

    const user = await this.deps.userRepository.findByUsername(username);
    if (!user || !user.publicProfileEnabled || user.blockedAt || user.ageGroup === "under13") return null;

    const [stats, expertise, gd] = await Promise.all([
      this.deps.statsRepository.findByUserId(user.id),
      this.deps.expertiseRepository.listForUser(user.id),
      this.deps.gdStatsClient.userStats(user.id).catch(() => null),
    ]);
    const profile: PublicProfile = {
      username: user.username,
      name: user.name,
      photoUrl: user.photoUrl,
      bio: user.bio,
      memberSince: user.createdAt,
      expertise: expertise.map((e) => ({ subject: e.expertiseTypeName, level: e.expertiseLevelName })),
      helping: {
        minutesResolved: stats?.minutesResolved ?? 0,
        avgRating: stats?.avgRating ?? 0,
        ratingCount: stats?.ratingCount ?? 0,
      },
      gd,
      generatedAt: (this.deps.now?.() ?? new Date()).toISOString(),
    };
    // a profile missing its GD part is cached briefly, so it fills in once gd-service is back
    await this.deps.cache.set(key, profile, gd ? PUBLIC_PROFILE_TTL_SECONDS : 30);
    return profile;
  }

  async forget(...usernames: (string | undefined)[]): Promise<void> {
    await Promise.all(usernames.filter((u): u is string => !!u).map((u) => this.deps.cache.delete(publicProfileCacheKey(u))));
  }
}

export function registerPublicProfileRoutes(app: FastifyInstance, service: PublicProfileService): void {
  app.get<{ Params: { username: string } }>("/public/profiles/:username", async (request, reply) => {
    const profile = await service.get(request.params.username);
    if (!profile) return reply.code(404).send({ error: "no public profile with that username" });
    reply.header("cache-control", "public, max-age=60");
    return reply.send(profile);
  });
}
