import { randomInt } from "node:crypto";
import { UserRepository } from "../users/repository.js";
import { ChildActivitySource, ChildNotesSummary, ChildSession } from "./activity-client.js";
import { DuplicateParentLinkError, ParentLink, ParentLinksRepository } from "./repository.js";

// The rules of the optional parent view, kept out of the HTTP layer so they read in one place
// and are tested without Fastify:
// - only the learner can create the code, and it works once, within a day;
// - at most two parents per learner, and nobody can be their own parent;
// - the parent sets the spend limit, the learner decides whether notes are shared;
// - either side can remove the link at any time.

export const INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_PARENTS_PER_CHILD = 2;
export const MAX_MONTHLY_LIMIT_CENTS = 10_000_000;
// no 0/O or 1/I/L, so a code read out over the phone can't be misheard
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 8;

export class ParentLinkError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface PersonSummary {
  id: string;
  username: string;
  name: string | null;
  photoUrl: string | null;
}

export interface LinkView extends ParentLink {
  parent: PersonSummary | null;
  child: PersonSummary | null;
}

export interface ChildOverview {
  link: LinkView;
  sessions: (ChildSession & { resolverName: string | null })[] | null;
  spend: { monthCents: number; limitCents: number | null } | null;
  // null both when not shared and when unavailable; notesShared tells them apart
  notes: ChildNotesSummary[] | null;
  notesShared: boolean;
}

export function generateInviteCode(): string {
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

export function startOfMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export class ParentLinkService {
  constructor(
    private readonly links: ParentLinksRepository,
    private readonly users: UserRepository,
    private readonly activity: ChildActivitySource,
    private readonly now: () => Date = () => new Date(),
    private readonly makeCode: () => string = generateInviteCode,
  ) {}

  async createInvite(childUserId: string): Promise<{ code: string; expiresAt: string }> {
    const existing = await this.links.listByChild(childUserId);
    if (existing.length >= MAX_PARENTS_PER_CHILD) {
      throw new ParentLinkError(409, `you can link at most ${MAX_PARENTS_PER_CHILD} parents`);
    }
    const invite = { code: this.makeCode(), childUserId, expiresAt: new Date(this.now().getTime() + INVITE_TTL_MS).toISOString() };
    await this.links.saveInvite(invite);
    return { code: invite.code, expiresAt: invite.expiresAt };
  }

  async acceptInvite(parentUserId: string, rawCode: string): Promise<LinkView> {
    const code = rawCode.trim().toUpperCase().replace(/[\s-]/g, "");
    const gone = () => new ParentLinkError(404, "that code is wrong or has expired; ask for a new one");
    // check everything before using the code up: a refused attempt (the child typing their own
    // code, a learner who already has two parents) must leave it working for the real parent
    const invite = code ? await this.links.findInvite(code) : null;
    if (!invite || new Date(invite.expiresAt).getTime() <= this.now().getTime()) throw gone();
    if (invite.childUserId === parentUserId) throw new ParentLinkError(400, "you can't link your own account as your parent");
    if ((await this.links.listByChild(invite.childUserId)).length >= MAX_PARENTS_PER_CHILD) {
      throw new ParentLinkError(409, `this learner already has ${MAX_PARENTS_PER_CHILD} parents linked`);
    }
    if ((await this.links.listByParent(parentUserId)).some((l) => l.childUserId === invite.childUserId)) {
      throw new ParentLinkError(409, "you are already linked to this learner");
    }
    // one use only: whoever deletes it first links, anyone racing them gets the same 404
    if (!(await this.links.takeInvite(code))) throw gone();
    try {
      return await this.view(await this.links.createLink(parentUserId, invite.childUserId));
    } catch (err) {
      if (err instanceof DuplicateParentLinkError) throw new ParentLinkError(409, "you are already linked to this learner");
      throw err;
    }
  }

  async listChildren(parentUserId: string): Promise<LinkView[]> {
    return this.views(await this.links.listByParent(parentUserId));
  }

  async listParents(childUserId: string): Promise<LinkView[]> {
    return this.views(await this.links.listByChild(childUserId));
  }

  async setMonthlyLimit(parentUserId: string, linkId: string, limitCents: number | null): Promise<LinkView> {
    const link = await this.requireLink(linkId, (l) => l.parentUserId === parentUserId);
    if (limitCents !== null && (!Number.isInteger(limitCents) || limitCents < 0 || limitCents > MAX_MONTHLY_LIMIT_CENTS)) {
      throw new ParentLinkError(400, "monthlyLimitCents must be null or a whole number of paise up to 1,00,000 rupees");
    }
    return this.view((await this.links.update(link.id, { monthlyLimitCents: limitCents }))!);
  }

  async setShareNotes(childUserId: string, linkId: string, shareNotes: boolean): Promise<LinkView> {
    const link = await this.requireLink(linkId, (l) => l.childUserId === childUserId);
    return this.view((await this.links.update(link.id, { shareNotes }))!);
  }

  async unlink(userId: string, linkId: string): Promise<void> {
    const link = await this.requireLink(linkId, (l) => l.parentUserId === userId || l.childUserId === userId);
    await this.links.delete(link.id);
  }

  async overview(parentUserId: string, linkId: string): Promise<ChildOverview> {
    const link = await this.requireLink(linkId, (l) => l.parentUserId === parentUserId);
    const child = link.childUserId;
    const [sessions, spent, notes] = await Promise.allSettled([
      this.activity.sessions(child, 10),
      this.activity.spentSinceCents(child, startOfMonth(this.now())),
      link.shareNotes ? this.activity.notesSummaries(child, 5) : Promise.resolve(null),
    ]);

    let namedSessions: ChildOverview["sessions"] = null;
    if (sessions.status === "fulfilled") {
      const names = await this.names([...new Set(sessions.value.map((s) => s.resolverUserId))]);
      namedSessions = sessions.value.map((s) => ({ ...s, resolverName: names.get(s.resolverUserId) ?? null }));
    }
    return {
      link: await this.view(link),
      sessions: namedSessions,
      spend: spent.status === "fulfilled" ? { monthCents: spent.value, limitCents: link.monthlyLimitCents } : null,
      notes: notes.status === "fulfilled" ? notes.value : null,
      notesShared: link.shareNotes,
    };
  }

  // for payment-service (spend limit) and resolution-service (booking alerts)
  async parentsOf(childUserId: string): Promise<{ parentUserId: string; monthlyLimitCents: number | null }[]> {
    return (await this.links.listByChild(childUserId)).map((l) => ({ parentUserId: l.parentUserId, monthlyLimitCents: l.monthlyLimitCents }));
  }

  private async requireLink(linkId: string, allowed: (l: ParentLink) => boolean): Promise<ParentLink> {
    const link = await this.links.findById(linkId);
    // someone else's link reads as missing, so link ids can't be probed
    if (!link || !allowed(link)) throw new ParentLinkError(404, "link not found");
    return link;
  }

  private async view(link: ParentLink): Promise<LinkView> {
    return (await this.views([link]))[0];
  }

  // everyone on every link in one query, not two lookups per link
  private async views(links: ParentLink[]): Promise<LinkView[]> {
    if (links.length === 0) return [];
    const ids = [...new Set(links.flatMap((l) => [l.parentUserId, l.childUserId]))];
    const people = new Map(
      (await this.users.findByIds(ids)).map((u) => [u.id, { id: u.id, username: u.username, name: u.name, photoUrl: u.photoUrl } as PersonSummary]),
    );
    return links.map((l) => ({ ...l, parent: people.get(l.parentUserId) ?? null, child: people.get(l.childUserId) ?? null }));
  }

  private async names(ids: string[]): Promise<Map<string, string>> {
    const people = await this.users.findByIds(ids);
    return new Map(people.map((u) => [u.id, u.name ?? u.username]));
  }
}
