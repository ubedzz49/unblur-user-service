import { InternalHttpClient, InternalClientOptions } from "../http/internal-client.js";

export interface GdStats {
  discussions: number;
  organised: number;
  topThreeFinishes: number;
  firstPlaces: number;
  spokenSeconds: number;
  points: number;
}

export interface GdStatsClient {
  userStats(userId: string): Promise<GdStats>;
}

export class HttpGdStatsClient extends InternalHttpClient implements GdStatsClient {
  constructor(baseUrl = process.env.GD_SERVICE_URL ?? "", options?: InternalClientOptions) {
    super(baseUrl, options);
  }

  userStats(userId: string): Promise<GdStats> {
    return this.getJson<GdStats>(`/internal/users/${encodeURIComponent(userId)}/gd-stats`);
  }
}

export class FakeGdStatsClient implements GdStatsClient {
  readonly byUser = new Map<string, GdStats>();
  fail = false;

  async userStats(userId: string): Promise<GdStats> {
    if (this.fail) throw new Error("gd-service down");
    return this.byUser.get(userId) ?? { discussions: 0, organised: 0, topThreeFinishes: 0, firstPlaces: 0, spokenSeconds: 0, points: 0 };
  }
}
