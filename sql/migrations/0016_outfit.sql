-- 0016: цвет прославления у мероприятия (текстовое поле, для всех).
-- Видеть может любой, менять — только зарегистрированные (проверка на API).

ALTER TABLE bookings        ADD COLUMN IF NOT EXISTS outfit TEXT NOT NULL DEFAULT '';
ALTER TABLE booking_series  ADD COLUMN IF NOT EXISTS outfit TEXT NOT NULL DEFAULT '';
