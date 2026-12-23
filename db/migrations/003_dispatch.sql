-- Правила подбора водителя. Настраиваются по каждой группе экипажей:
--   radius_m: в каком радиусе от адреса подачи заказ предлагается автоматически (по умолчанию 500)
--   offer_timeout_s: сколько секунд водитель думает (по умолчанию 15)
--   max_offers: скольким водителям по очереди предлагается заказ, прежде чем он уйдёт в эфир (по умолчанию 3)
ALTER TABLE crew_groups ADD COLUMN dispatch jsonb NOT NULL DEFAULT '{}';

-- Атрибут, который обязан быть у водителя (верхний багажник, кондиционер, 5 мест).
-- Заказ с таким атрибутом не предлагается и не выдаётся из эфира водителю без него.
ALTER TABLE attributes ADD COLUMN requires_driver boolean NOT NULL DEFAULT false;

ALTER TABLE orders ADD COLUMN required_attrs text[] NOT NULL DEFAULT '{}';
ALTER TABLE orders ADD COLUMN offers_count int NOT NULL DEFAULT 0;
