-- Свои геоданные: улицы, дома, места и населённые пункты из открытых данных OpenStreetMap (загружает src/geo/import-osm.ts).
CREATE TABLE geo_objects (
  id   bigserial PRIMARY KEY,
  kind text NOT NULL,                 -- street, house, poi, place
  name text NOT NULL,
  alt  text,                          -- другие названия (русское, узбекское, старое): по ним тоже ищут
  city text,                          -- ближайший город или село: чтобы отличать одноимённые улицы
  search text NOT NULL,               -- название и другие названия в нижнем регистре с одинаковыми апострофами: по нему идёт поиск
  lat  double precision NOT NULL,
  lon  double precision NOT NULL
);
CREATE INDEX geo_objects_name_idx ON geo_objects (lower(name) text_pattern_ops);
CREATE INDEX geo_objects_pos_idx ON geo_objects (lat, lon);
