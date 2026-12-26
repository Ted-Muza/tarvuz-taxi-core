-- Заказы водителя по времени завершения: «день водителя», отчёт по водителям и окно положения экипажей
-- («свободен с …») ищут их по водителю. Без индекса каждый такой запрос читал всю таблицу заказов.
CREATE INDEX orders_driver_finished_idx ON orders (driver_id, finished_at) WHERE driver_id IS NOT NULL;
