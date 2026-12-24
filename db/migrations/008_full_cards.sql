-- Полная карточка водителя, справочник адресов, узбекские названия атрибутов.
ALTER TABLE drivers
  ADD COLUMN drv_licence_no text,        -- водительское удостоверение (лицензия на перевозку уже есть: licence_no, licence_until)
  ADD COLUMN drv_licence_until date,
  ADD COLUMN car_brand text,
  ADD COLUMN car_model text,
  ADD COLUMN car_color text,
  ADD COLUMN car_plate text,
  ADD COLUMN car_year int,
  ADD COLUMN tech_passport text,         -- техпаспорт машины
  ADD COLUMN insurance_until date,       -- страховка
  ADD COLUMN note text,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE attributes ADD COLUMN name_uz text;
ALTER TABLE attributes ADD COLUMN active boolean NOT NULL DEFAULT true;

-- Свой справочник адресов и ориентиров. Координаты появляются, когда оператор первый раз ставит точку на карте.
CREATE TABLE places (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  alias      text,                       -- второе название, по которому тоже ищут
  kind       text,                       -- улица, место, магазин...
  lat        double precision,
  lon        double precision,
  uses       int NOT NULL DEFAULT 0,     -- сколько раз выбран: частые выше в подсказке
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX places_name_idx ON places (service_id, lower(name));
