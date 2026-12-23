-- Дополнительные группы водителя. Основная группа остаётся в drivers.group_id (например «Комфорт»),
-- а здесь отмечено, заказы каких ещё групп он согласился брать (например обычные BO`KA).
-- Сначала это отмечает оператор при регистрации, позже водитель сможет включать и выключать сам (enabled).
CREATE TABLE driver_groups (
  driver_id int NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  group_id  int NOT NULL REFERENCES crew_groups(id),
  enabled   boolean NOT NULL DEFAULT true,
  PRIMARY KEY (driver_id, group_id)
);
