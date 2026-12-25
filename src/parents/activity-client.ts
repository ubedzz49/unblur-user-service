import { InternalHttpClient, InternalClientOptions } from "../http/internal-client.js";

// What a linked parent can see about a learner, read from the services that own it. The parent
// overview composes these (API composition); each part degrades on its own, so one service
// being down hides one card, not the whole page.

export interface ChildSession {
  id: string;
  scheduledAt: string;
  durationMins: number;
  amountCents: number;
  paymentMethod: "money" | "credits";
  status: string;
  resolverUserId: string;
  doubtTitle: string | null;
}

export interface ChildNotesSummary {
  id: string;
  referenceType: string;
  sentAt: string | null;
  summary: string;
}

export interface ChildActivitySource {
  sessions(childUserId: string, limit: number): Promise<ChildSession[]>;
  spentSinceCents(childUserId: string, since: Date): Promise<number>;
  notesSummaries(childUserId: string, limit: number): Promise<ChildNotesSummary[]>;
}

class ResolutionClient extends InternalHttpClient {
  constructor(baseUrl: string, options?: InternalClientOptions) {
    super(baseUrl, options);
  }
  sessions(userId: string, limit: number) {
    return this.getJson<ChildSession[]>(`/internal/users/${encodeURIComponent(userId)}/bookings?limit=${limit}`);
  }
}

class PaymentClient extends InternalHttpClient {
  constructor(baseUrl: string, options?: InternalClientOptions) {
    super(baseUrl, options);
  }
  async spentSince(userId: string, since: Date) {
    const res = await this.getJson<{ totalCents: number }>(
      `/internal/users/${encodeURIComponent(userId)}/spend?since=${encodeURIComponent(since.toISOString())}`,
    );
    return res.totalCents;
  }
}

class AiNotesClient extends InternalHttpClient {
  constructor(baseUrl: string, options?: InternalClientOptions) {
    super(baseUrl, options);
  }
  summaries(userId: string, limit: number) {
    return this.getJson<ChildNotesSummary[]>(`/internal/users/${encodeURIComponent(userId)}/notes-summaries?limit=${limit}`);
  }
}

export class HttpChildActivitySource implements ChildActivitySource {
  private readonly resolution: ResolutionClient;
  private readonly payments: PaymentClient;
  private readonly aiNotes: AiNotesClient;

  constructor(
    urls = {
      resolution: process.env.RESOLUTION_SERVICE_URL ?? "",
      payment: process.env.PAYMENT_SERVICE_URL ?? "",
      aiNotes: process.env.AI_NOTES_SERVICE_URL ?? "",
    },
    options?: InternalClientOptions,
  ) {
    this.resolution = new ResolutionClient(urls.resolution, options);
    this.payments = new PaymentClient(urls.payment, options);
    this.aiNotes = new AiNotesClient(urls.aiNotes, options);
  }

  sessions(childUserId: string, limit: number) {
    return this.resolution.sessions(childUserId, limit);
  }

  spentSinceCents(childUserId: string, since: Date) {
    return this.payments.spentSince(childUserId, since);
  }

  notesSummaries(childUserId: string, limit: number) {
    return this.aiNotes.summaries(childUserId, limit);
  }
}

export class FakeChildActivitySource implements ChildActivitySource {
  sessionsByUser = new Map<string, ChildSession[]>();
  spendByUser = new Map<string, number>();
  notesByUser = new Map<string, ChildNotesSummary[]>();
  failing = new Set<"sessions" | "spend" | "notes">();
  notesCalls = 0;

  async sessions(childUserId: string, limit: number) {
    if (this.failing.has("sessions")) throw new Error("resolution-service down");
    return (this.sessionsByUser.get(childUserId) ?? []).slice(0, limit);
  }

  async spentSinceCents(childUserId: string) {
    if (this.failing.has("spend")) throw new Error("payment-service down");
    return this.spendByUser.get(childUserId) ?? 0;
  }

  async notesSummaries(childUserId: string, limit: number) {
    this.notesCalls++;
    if (this.failing.has("notes")) throw new Error("ai-notes-service down");
    return (this.notesByUser.get(childUserId) ?? []).slice(0, limit);
  }
}
