-- Opt-in sharing: answer clips from your sessions as a helper, and a public communication
-- profile page. Both off until the person turns them on.
ALTER TABLE users ADD COLUMN IF NOT EXISTS answer_clips_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS public_profile_enabled BOOLEAN NOT NULL DEFAULT false;

-- Optional parent view. A learner makes a one-time code (one live code each), a parent enters
-- it from their own account, and the link exists until either side removes it.
CREATE TABLE IF NOT EXISTS parent_invites (
  code TEXT PRIMARY KEY,
  child_user_id UUID NOT NULL UNIQUE REFERENCES users (id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS parent_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  child_user_id UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- the learner decides whether their AI notes summaries are visible to the parent
  share_notes BOOLEAN NOT NULL DEFAULT false,
  -- set by the parent; NULL means no limit
  monthly_limit_cents INTEGER NULL CHECK (monthly_limit_cents IS NULL OR monthly_limit_cents >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (parent_user_id, child_user_id),
  CHECK (parent_user_id <> child_user_id)
);
CREATE INDEX IF NOT EXISTS parent_links_child_user_id_idx ON parent_links (child_user_id);
-- the UNIQUE above already indexes lookups by parent_user_id
