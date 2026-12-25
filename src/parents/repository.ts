import { randomUUID } from "node:crypto";
import { Pool } from "pg";

export interface ParentLink {
  id: string;
  parentUserId: string;
  childUserId: string;
  shareNotes: boolean;
  monthlyLimitCents: number | null;
  createdAt: string;
}

export interface ParentInvite {
  code: string;
  childUserId: string;
  expiresAt: string;
}

export type ParentLinkPatch = Partial<Pick<ParentLink, "shareNotes" | "monthlyLimitCents">>;

export class DuplicateParentLinkError extends Error {}

export interface ParentLinksRepository {
  // replaces any earlier code the child made, so only one code is ever live per child
  saveInvite(invite: ParentInvite): Promise<void>;
  // returns the invite and deletes it, so a code works once
  findInvite(code: string): Promise<ParentInvite | null>;
  // removes the code and returns it, or null if someone else used it first
  takeInvite(code: string): Promise<ParentInvite | null>;
  createLink(parentUserId: string, childUserId: string): Promise<ParentLink>;
  findById(id: string): Promise<ParentLink | null>;
  listByParent(parentUserId: string): Promise<ParentLink[]>;
  listByChild(childUserId: string): Promise<ParentLink[]>;
  update(id: string, patch: ParentLinkPatch): Promise<ParentLink | null>;
  delete(id: string): Promise<boolean>;
}

export class InMemoryParentLinksRepository implements ParentLinksRepository {
  private readonly invites = new Map<string, ParentInvite>();
  private readonly links = new Map<string, ParentLink>();

  async saveInvite(invite: ParentInvite): Promise<void> {
    for (const [code, existing] of this.invites) if (existing.childUserId === invite.childUserId) this.invites.delete(code);
    this.invites.set(invite.code, invite);
  }

  async findInvite(code: string): Promise<ParentInvite | null> {
    return this.invites.get(code) ?? null;
  }

  async takeInvite(code: string): Promise<ParentInvite | null> {
    const invite = this.invites.get(code) ?? null;
    this.invites.delete(code);
    return invite;
  }

  async createLink(parentUserId: string, childUserId: string): Promise<ParentLink> {
    if ([...this.links.values()].some((l) => l.parentUserId === parentUserId && l.childUserId === childUserId)) {
      throw new DuplicateParentLinkError();
    }
    const link: ParentLink = {
      id: randomUUID(),
      parentUserId,
      childUserId,
      shareNotes: false,
      monthlyLimitCents: null,
      createdAt: new Date().toISOString(),
    };
    this.links.set(link.id, link);
    return link;
  }

  async findById(id: string): Promise<ParentLink | null> {
    return this.links.get(id) ?? null;
  }

  async listByParent(parentUserId: string): Promise<ParentLink[]> {
    return [...this.links.values()].filter((l) => l.parentUserId === parentUserId);
  }

  async listByChild(childUserId: string): Promise<ParentLink[]> {
    return [...this.links.values()].filter((l) => l.childUserId === childUserId);
  }

  async update(id: string, patch: ParentLinkPatch): Promise<ParentLink | null> {
    const link = this.links.get(id);
    if (!link) return null;
    const updated = { ...link, ...patch };
    this.links.set(id, updated);
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    return this.links.delete(id);
  }
}

interface LinkRow {
  id: string;
  parent_user_id: string;
  child_user_id: string;
  share_notes: boolean;
  monthly_limit_cents: number | null;
  created_at: Date;
}

const toLink = (row: LinkRow): ParentLink => ({
  id: row.id,
  parentUserId: row.parent_user_id,
  childUserId: row.child_user_id,
  shareNotes: row.share_notes,
  monthlyLimitCents: row.monthly_limit_cents,
  createdAt: row.created_at.toISOString(),
});

export class PostgresParentLinksRepository implements ParentLinksRepository {
  constructor(private readonly pool: Pool) {}

  async saveInvite(invite: ParentInvite): Promise<void> {
    await this.pool.query(
      `INSERT INTO parent_invites (code, child_user_id, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (child_user_id) DO UPDATE SET code = EXCLUDED.code, expires_at = EXCLUDED.expires_at, created_at = now()`,
      [invite.code, invite.childUserId, invite.expiresAt],
    );
  }

  async findInvite(code: string): Promise<ParentInvite | null> {
    const { rows } = await this.pool.query<{ code: string; child_user_id: string; expires_at: Date }>(
      "SELECT code, child_user_id, expires_at FROM parent_invites WHERE code = $1",
      [code],
    );
    return rows[0] ? { code: rows[0].code, childUserId: rows[0].child_user_id, expiresAt: rows[0].expires_at.toISOString() } : null;
  }

  async takeInvite(code: string): Promise<ParentInvite | null> {
    const { rows } = await this.pool.query<{ code: string; child_user_id: string; expires_at: Date }>(
      "DELETE FROM parent_invites WHERE code = $1 RETURNING code, child_user_id, expires_at",
      [code],
    );
    return rows[0] ? { code: rows[0].code, childUserId: rows[0].child_user_id, expiresAt: rows[0].expires_at.toISOString() } : null;
  }

  async createLink(parentUserId: string, childUserId: string): Promise<ParentLink> {
    try {
      const { rows } = await this.pool.query<LinkRow>(
        "INSERT INTO parent_links (parent_user_id, child_user_id) VALUES ($1, $2) RETURNING *",
        [parentUserId, childUserId],
      );
      return toLink(rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") throw new DuplicateParentLinkError();
      throw err;
    }
  }

  async findById(id: string): Promise<ParentLink | null> {
    const { rows } = await this.pool.query<LinkRow>("SELECT * FROM parent_links WHERE id = $1", [id]);
    return rows[0] ? toLink(rows[0]) : null;
  }

  async listByParent(parentUserId: string): Promise<ParentLink[]> {
    const { rows } = await this.pool.query<LinkRow>(
      "SELECT * FROM parent_links WHERE parent_user_id = $1 ORDER BY created_at",
      [parentUserId],
    );
    return rows.map(toLink);
  }

  async listByChild(childUserId: string): Promise<ParentLink[]> {
    const { rows } = await this.pool.query<LinkRow>(
      "SELECT * FROM parent_links WHERE child_user_id = $1 ORDER BY created_at",
      [childUserId],
    );
    return rows.map(toLink);
  }

  async update(id: string, patch: ParentLinkPatch): Promise<ParentLink | null> {
    const { rows } = await this.pool.query<LinkRow>(
      `UPDATE parent_links SET
         share_notes = COALESCE($2, share_notes),
         monthly_limit_cents = CASE WHEN $3::boolean THEN $4 ELSE monthly_limit_cents END
       WHERE id = $1 RETURNING *`,
      [id, patch.shareNotes ?? null, patch.monthlyLimitCents !== undefined, patch.monthlyLimitCents ?? null],
    );
    return rows[0] ? toLink(rows[0]) : null;
  }

  async delete(id: string): Promise<boolean> {
    const { rowCount } = await this.pool.query("DELETE FROM parent_links WHERE id = $1", [id]);
    return (rowCount ?? 0) > 0;
  }
}
