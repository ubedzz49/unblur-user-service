-- who the person is, so the web app can pick a look that suits them, and the look they chose.
-- theme/font_theme NULL means "pick for me" from age_group and persona.
ALTER TABLE users ADD COLUMN IF NOT EXISTS age_group TEXT NULL
  CHECK (age_group IN ('under13', '13to17', '18to24', '25plus'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS persona TEXT NULL
  CHECK (persona IN ('student', 'professional', 'mentor'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS font_theme TEXT NULL;
