-- 0017: цвет прославления — на конкретное мероприятие (дату), а не на серию.
--
-- Храним отдельно по event_key:
--   'booking:<id>'                 — разовая бронь
--   'series:<seriesId>:<date>'     — виртуальный экземпляр серии на дату
--
-- Убираем outfit из bookings и booking_series (если предыдущая миграция
-- успела их добавить).

CREATE TABLE IF NOT EXISTS booking_outfits (
  event_key   TEXT PRIMARY KEY,
  outfit      TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE bookings        DROP COLUMN IF EXISTS outfit;
ALTER TABLE booking_series  DROP COLUMN IF EXISTS outfit;
