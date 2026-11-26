-- 0015: персональные настройки уведомлений по event_key + дефолт на сущности.

ALTER TABLE booking_series ADD COLUMN IF NOT EXISTS notify_default BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE bookings      ADD COLUMN IF NOT EXISTS notify_default BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE IF NOT EXISTS notify_prefs (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_key  TEXT NOT NULL,
  enabled    BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_notify_prefs_user ON notify_prefs(user_id);
