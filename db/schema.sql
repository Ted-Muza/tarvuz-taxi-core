-- Tarvuz: схема базы данных ядра (PostgreSQL 15+, PostGIS).
-- Каждая рабочая таблица несёт service_id: служба = головная компания или партнёр по франшизе.
CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE services (                       -- службы (франшиза)
  id            serial PRIMARY KEY,
  name          text NOT NULL,
  parent_id     int REFERENCES services(id),  -- головная служба
  phone         text,
  royalty_pct   numeric(5,2) DEFAULT 0,       -- доля головной компании с оборота
  royalty_fixed bigint DEFAULT 0,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cities (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  aliases    text[] NOT NULL DEFAULT '{}',    -- старые написания из Такси Мастер
  boundary   geography(MultiPolygon, 4326),   -- граница «город / загород»
  UNIQUE (service_id, name)
);

CREATE TABLE service_kinds (                  -- вид услуги: такси, доставка, грузовые, вода...
  id   serial PRIMARY KEY,
  code text UNIQUE NOT NULL,
  name text NOT NULL
);

CREATE TABLE staff (                          -- операторы, администраторы, партнёры
  id            serial PRIMARY KEY,
  service_id    int NOT NULL REFERENCES services(id),
  login         text UNIQUE NOT NULL,
  password_hash text NOT NULL,
  full_name     text NOT NULL,
  role          text NOT NULL CHECK (role IN ('owner','admin','shift_lead','operator_taxi','operator_delivery','operator_all','partner')),
  sip_ext       text,
  active        boolean NOT NULL DEFAULT true
);

CREATE TABLE tariffs (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  params     jsonb NOT NULL,                  -- структура как в seed/tariff_boka.json
  valid_from timestamptz NOT NULL DEFAULT now(),
  active     boolean NOT NULL DEFAULT true
);

CREATE TABLE tariff_schedules (               -- смены тарифов: день / ночь
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  rules      jsonb NOT NULL                   -- [{from:"06:00", to:"22:00", tariff_id:1}, ...]
);

CREATE TABLE settlement_rules (               -- правила расчётов с водителями
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  fixed      bigint NOT NULL DEFAULT 0,
  percent    numeric(5,2) NOT NULL DEFAULT 0,
  credit     boolean NOT NULL DEFAULT false
);

CREATE TABLE crew_groups (                    -- группы экипажей: город + вид услуги
  id                 serial PRIMARY KEY,
  service_id         int NOT NULL REFERENCES services(id),
  city_id            int REFERENCES cities(id),
  kind_id            int NOT NULL REFERENCES service_kinds(id),
  name               text NOT NULL,
  tariff_id          int REFERENCES tariffs(id),
  schedule_id        int REFERENCES tariff_schedules(id),
  street_tariff_id   int REFERENCES tariffs(id),   -- заказ «с бордюра»
  settlement_rule_id int REFERENCES settlement_rules(id)
);

CREATE TABLE attributes (                     -- доплаты и требования к заказу
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  amount     bigint NOT NULL DEFAULT 0,
  percent    numeric(5,2) NOT NULL DEFAULT 0,
  for_order  boolean NOT NULL DEFAULT true,
  for_driver boolean NOT NULL DEFAULT false   -- водитель должен иметь этот атрибут
);

CREATE TABLE drivers (
  id           serial PRIMARY KEY,
  service_id   int NOT NULL REFERENCES services(id),
  full_name    text NOT NULL,
  phone        text NOT NULL,
  callsign     text,
  rating       numeric(3,2) DEFAULT 5.00,
  priority     int NOT NULL DEFAULT 0,
  balance      bigint NOT NULL DEFAULT 0,
  blocked_till timestamptz,
  device_id    text,                          -- привязка к одному телефону
  active       boolean NOT NULL DEFAULT true,
  UNIQUE (service_id, phone)
);

CREATE TABLE cars (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  plate      text NOT NULL,
  brand      text, model text, color text, year int,
  UNIQUE (service_id, plate)
);

CREATE TABLE crews (                          -- экипаж: водитель + машина + группа
  id        serial PRIMARY KEY,
  driver_id int NOT NULL REFERENCES drivers(id),
  car_id    int NOT NULL REFERENCES cars(id),
  group_id  int NOT NULL REFERENCES crew_groups(id),
  attribute_ids int[] NOT NULL DEFAULT '{}',
  active    boolean NOT NULL DEFAULT true
);

CREATE TABLE shifts (
  id         bigserial PRIMARY KEY,
  crew_id    int NOT NULL REFERENCES crews(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz,
  online_s   int NOT NULL DEFAULT 0
);

CREATE TABLE clients (                        -- единая база такси и доставки, ключ — телефон
  id         bigserial PRIMARY KEY,
  phone      text UNIQUE NOT NULL,
  name       text,
  grp        text NOT NULL DEFAULT 'physical',     -- physical / legal / delivery
  category   text NOT NULL DEFAULT 'normal' CHECK (category IN ('normal','white','grey','black')),
  bonus      bigint NOT NULL DEFAULT 0,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE places (                         -- адресная база: пункты, заведения, ориентиры
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  city_id    int REFERENCES cities(id),
  name       text NOT NULL,
  address    text,
  note       text,                            -- местное название, ориентир
  category   text,                            -- городские / заведения / загородные
  location   geography(Point, 4326)
);
CREATE INDEX places_name_idx ON places USING gin (to_tsvector('simple', name || ' ' || coalesce(note,'')));

CREATE TABLE cancel_reasons (
  id   serial PRIMARY KEY,
  actor text NOT NULL CHECK (actor IN ('client','driver','operator','system')),
  name text NOT NULL
);

CREATE TABLE orders (
  id            bigserial PRIMARY KEY,
  service_id    int NOT NULL REFERENCES services(id),
  kind_id       int NOT NULL REFERENCES service_kinds(id),
  group_id      int REFERENCES crew_groups(id),
  client_id     bigint REFERENCES clients(id),
  contact_phone text,                         -- «звонить на», если отличается
  passenger     text,
  source        text NOT NULL CHECK (source IN ('phone','app','partner','ivr','street')),
  state         text NOT NULL DEFAULT 'new',
  pickup_text   text NOT NULL,
  pickup_place  int REFERENCES places(id),
  pickup_loc    geography(Point, 4326),
  stops         jsonb NOT NULL DEFAULT '[]',  -- промежуточные и конечный адрес
  pickup_at     timestamptz,                  -- для предварительных
  comment       text,
  attribute_ids int[] NOT NULL DEFAULT '{}',
  tariff_id     int REFERENCES tariffs(id),
  crew_id       int REFERENCES crews(id),
  estimate      bigint,                       -- предварительная цена
  fixed_price   boolean NOT NULL DEFAULT false,
  meter         jsonb,                        -- показания таксометра
  receipt       jsonb,                        -- чек с разбивкой
  total         bigint,
  paid_cash     bigint NOT NULL DEFAULT 0,
  paid_card     bigint NOT NULL DEFAULT 0,
  paid_bonus    bigint NOT NULL DEFAULT 0,
  needs_review  boolean NOT NULL DEFAULT false,
  cancel_reason int REFERENCES cancel_reasons(id),
  external_ref  text,                         -- номер заказа в Tarvuz Go или в Такси Мастер на время перехода
  created_by    int REFERENCES staff(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz
);
CREATE INDEX orders_active_idx ON orders (service_id, state) WHERE state NOT IN ('done','cancelled','no_show');
CREATE INDEX orders_client_idx ON orders (client_id, created_at DESC);

CREATE TABLE order_events (                   -- журнал заказа, только добавление
  id        bigserial PRIMARY KEY,
  order_id  bigint NOT NULL REFERENCES orders(id),
  at        timestamptz NOT NULL DEFAULT now(),
  actor     text NOT NULL,
  actor_id  bigint,
  from_state text, to_state text,
  reason    text,
  data      jsonb
);

CREATE TABLE tracks (                         -- трек поездки для пересчёта и разбора споров
  order_id bigint PRIMARY KEY REFERENCES orders(id),
  points   jsonb NOT NULL,                    -- [[t, lat, lon, accuracy], ...]
  path     geography(LineString, 4326)
);

CREATE TABLE driver_ledger (                  -- все движения по балансу водителя
  id        bigserial PRIMARY KEY,
  driver_id int NOT NULL REFERENCES drivers(id),
  at        timestamptz NOT NULL DEFAULT now(),
  amount    bigint NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('commission','card_income','topup','payout','bonus','fine','guarantee','manual')),
  order_id  bigint REFERENCES orders(id),
  staff_id  int REFERENCES staff(id),
  note      text
);

CREATE TABLE payments (                       -- оплаты картой через платёжные сервисы
  id        bigserial PRIMARY KEY,
  order_id  bigint REFERENCES orders(id),
  provider  text NOT NULL,                    -- payme / click / uzum
  ext_id    text,
  amount    bigint NOT NULL,
  state     text NOT NULL DEFAULT 'created',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, ext_id)
);

CREATE TABLE calls (                          -- звонки на 1057
  id         bigserial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  pbx_id     text UNIQUE,
  direction  text NOT NULL CHECK (direction IN ('in','out')),
  phone      text NOT NULL,
  client_id  bigint REFERENCES clients(id),
  queue      text,                            -- taxi / delivery / drivers
  staff_id   int REFERENCES staff(id),
  order_id   bigint REFERENCES orders(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz, ended_at timestamptz,
  record_url text
);
CREATE INDEX calls_phone_idx ON calls (phone, started_at DESC);

CREATE TABLE audit_log (                      -- кто, что и когда изменил; только добавление
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  staff_id int REFERENCES staff(id),
  action   text NOT NULL,
  entity   text NOT NULL,
  entity_id text,
  before   jsonb, after jsonb
);

-- Карточка звонящего: одна выборка по номеру телефона
CREATE VIEW caller_card AS
SELECT c.id, c.phone, c.name, c.grp, c.category, c.bonus, c.note,
       count(o.*) FILTER (WHERE o.state = 'done')                          AS orders_done,
       count(o.*) FILTER (WHERE o.state = 'done' AND k.code = 'taxi')      AS taxi_done,
       count(o.*) FILTER (WHERE o.state = 'done' AND k.code <> 'taxi')     AS delivery_done,
       count(o.*) FILTER (WHERE o.state = 'cancelled')                     AS cancelled,
       count(o.*) FILTER (WHERE o.state = 'no_show')                       AS no_show,
       count(o.*) FILTER (WHERE o.source = 'app')                          AS from_app,
       count(o.*) FILTER (WHERE o.source IN ('phone','ivr'))               AS from_phone,
       max(o.created_at)                                                   AS last_order_at
FROM clients c
LEFT JOIN orders o ON o.client_id = c.id
LEFT JOIN service_kinds k ON k.id = o.kind_id
GROUP BY c.id;
