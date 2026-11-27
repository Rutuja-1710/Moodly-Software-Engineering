-- Moodly schema (PostgreSQL 13+). Safe to re-run: uses IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  id                 BIGSERIAL PRIMARY KEY,
  name               TEXT        NOT NULL,
  username           TEXT        NOT NULL UNIQUE,
  email              TEXT        UNIQUE,
  phone              TEXT        UNIQUE,
  password_hash      TEXT,
  role               TEXT        NOT NULL DEFAULT 'user'
                     CHECK (role IN ('user','creator','moderator','admin')),
  bio                TEXT        NOT NULL DEFAULT '',
  avatar_url         TEXT,
  is_private         BOOLEAN     NOT NULL DEFAULT FALSE,
  is_minor           BOOLEAN     NOT NULL DEFAULT FALSE,
  status             TEXT        NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  current_mood       TEXT,
  calm_scroll        BOOLEAN     NOT NULL DEFAULT FALSE,
  daily_goal_minutes INT         NOT NULL DEFAULT 30,
  notif_prefs        JSONB       NOT NULL DEFAULT '{"follows":true,"comments":true,"saves":true,"invites":true}',
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT   NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS password_resets (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT   NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS otps (
  phone      TEXT PRIMARY KEY,
  code_hash  TEXT NOT NULL,
  attempts   INT  NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS moods (
  slug  TEXT PRIMARY KEY,
  label TEXT NOT NULL
);
INSERT INTO moods (slug, label) VALUES
  ('calm','Calm'), ('cozy','Cozy'), ('energetic','Energetic'),
  ('nostalgic','Nostalgic'), ('focused','Focused'), ('adventurous','Adventurous')
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS pins (
  id          BIGSERIAL PRIMARY KEY,
  owner_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  media_type  TEXT   NOT NULL CHECK (media_type IN ('image','video')),
  media_url   TEXT   NOT NULL,
  thumb_url   TEXT,
  medium_url  TEXT,
  title       TEXT   NOT NULL,
  description TEXT   NOT NULL DEFAULT '',
  link        TEXT,
  tags        TEXT[] NOT NULL DEFAULT '{}',
  mood_tags   TEXT[] NOT NULL DEFAULT '{}',
  palette     TEXT[] NOT NULL DEFAULT '{}',
  status      TEXT   NOT NULL DEFAULT 'active' CHECK (status IN ('active','held','removed')),
  impressions INT    NOT NULL DEFAULT 0,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pins_owner   ON pins(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pins_created ON pins(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_pins_tags    ON pins USING GIN (tags);
CREATE INDEX IF NOT EXISTS idx_pins_moods   ON pins USING GIN (mood_tags);

CREATE TABLE IF NOT EXISTS boards (
  id               BIGSERIAL PRIMARY KEY,
  owner_id         BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title            TEXT   NOT NULL,
  description      TEXT   NOT NULL DEFAULT '',
  visibility       TEXT   NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private','shared')),
  is_time_capsule  BOOLEAN NOT NULL DEFAULT FALSE,
  unlock_at        TIMESTAMPTZ,
  capsule_note     TEXT,
  unlock_notified  BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (NOT is_time_capsule OR unlock_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_boards_owner ON boards(owner_id);
CREATE INDEX IF NOT EXISTS idx_boards_capsule ON boards(unlock_at) WHERE is_time_capsule AND NOT unlock_notified;

CREATE TABLE IF NOT EXISTS board_collaborators (
  board_id BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  user_id  BIGINT NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  PRIMARY KEY (board_id, user_id)
);

CREATE TABLE IF NOT EXISTS board_pins (
  board_id BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  pin_id   BIGINT NOT NULL REFERENCES pins(id)   ON DELETE CASCADE,
  position INT    NOT NULL DEFAULT 0,
  added_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  added_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (board_id, pin_id)
);
CREATE INDEX IF NOT EXISTS idx_board_pins_pin ON board_pins(pin_id);

CREATE TABLE IF NOT EXISTS follows (
  follower_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_type TEXT   NOT NULL CHECK (target_type IN ('user','board')),
  target_id   BIGINT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_id, target_type, target_id)
);
CREATE INDEX IF NOT EXISTS idx_follows_target ON follows(target_type, target_id, created_at);

CREATE TABLE IF NOT EXISTS likes (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pin_id  BIGINT NOT NULL REFERENCES pins(id)  ON DELETE CASCADE,
  PRIMARY KEY (user_id, pin_id)
);
CREATE INDEX IF NOT EXISTS idx_likes_pin ON likes(pin_id);

CREATE TABLE IF NOT EXISTS comments (
  id         BIGSERIAL PRIMARY KEY,
  pin_id     BIGINT NOT NULL REFERENCES pins(id)  ON DELETE CASCADE,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_comments_pin ON comments(pin_id, id);

CREATE TABLE IF NOT EXISTS blocks (
  blocker_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (blocker_id, blocked_id)
);

CREATE TABLE IF NOT EXISTS reports (
  id          BIGSERIAL PRIMARY KEY,
  reporter_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK (target_type IN ('pin','comment','user')),
  target_id   BIGINT NOT NULL,
  reason      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS copyright_claims (
  id             BIGSERIAL PRIMARY KEY,
  pin_id         BIGINT REFERENCES pins(id) ON DELETE SET NULL,
  claimant_name  TEXT NOT NULL,
  claimant_email TEXT NOT NULL,
  details        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  due_at         TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '48 hours',
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notifications (
  id         BIGSERIAL PRIMARY KEY,
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT   NOT NULL,
  data       JSONB  NOT NULL DEFAULT '{}',
  is_read    BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, id DESC);

CREATE TABLE IF NOT EXISTS usage_daily (
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day     DATE   NOT NULL,
  seconds INT    NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);

CREATE TABLE IF NOT EXISTS rooms (
  id         BIGSERIAL PRIMARY KEY,
  board_id   BIGINT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  owner_id   BIGINT NOT NULL REFERENCES users(id)  ON DELETE CASCADE,
  status     TEXT   NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS room_votes (
  room_id BIGINT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  pin_id  BIGINT NOT NULL REFERENCES pins(id)  ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, pin_id, user_id)
);

CREATE TABLE IF NOT EXISTS room_reactions (
  room_id BIGINT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  pin_id  BIGINT NOT NULL REFERENCES pins(id)  ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  emoji   TEXT   NOT NULL,
  PRIMARY KEY (room_id, pin_id, user_id, emoji)
);
