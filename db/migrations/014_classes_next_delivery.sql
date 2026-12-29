-- Класс группы: водитель сам включает заказы любых классов ниже своего (Комфорт берёт Старт и Эконом, Бизнес берёт все).
ALTER TABLE crew_groups ADD COLUMN level int NOT NULL DEFAULT 2 CHECK (level BETWEEN 1 AND 4);
UPDATE crew_groups SET level = CASE
  WHEN name ~* '(бизнес|biznes|business|премиум|premium|vip)' THEN 4
  WHEN name ~* '(комфорт|komfort|comfort)' THEN 3
  WHEN name ~* '(старт|start)' THEN 1
  ELSE 2 END;

-- granted: группу разрешил администратор (может быть любого класса). Без этой отметки строка — собственный выбор водителя,
-- и действует она, только пока класс группы ниже его класса. Всё, что было отмечено раньше, отмечал оператор.
ALTER TABLE driver_groups ADD COLUMN granted boolean NOT NULL DEFAULT true;

-- Какие группы водитель берёт сейчас: своя и включённые, на которые у него есть право.
CREATE VIEW driver_takes AS
  SELECT d.id AS driver_id, d.group_id FROM drivers d
  UNION
  SELECT d.id, x.group_id
    FROM driver_groups x
    JOIN drivers d ON d.id = x.driver_id
    JOIN crew_groups mine ON mine.id = d.group_id
    JOIN crew_groups g ON g.id = x.group_id AND g.service_id = d.service_id
   WHERE x.enabled AND (x.granted OR g.level < mine.level);

-- Доставка: доступ даёт администратор, брать ли её сейчас, решает водитель.
ALTER TABLE drivers ADD COLUMN courier_access boolean NOT NULL DEFAULT false;
ALTER TABLE drivers ADD COLUMN courier_on boolean NOT NULL DEFAULT false;
-- Почему перерыв: 'delivery' — везёт заказ доставки, такси ему пока не предлагается.
ALTER TABLE drivers ADD COLUMN break_reason text;

-- Следующий заказ: взят или предложен, пока водитель довозит текущего клиента. Становится текущим сам, когда поездка закончена.
ALTER TABLE drivers ADD COLUMN next_order_id bigint;
-- Приложение водителя умеет показывать следующий заказ (сообщает само). Старой сборке он не предлагается: она бы его не увидела.
ALTER TABLE drivers ADD COLUMN app_next boolean NOT NULL DEFAULT false;
