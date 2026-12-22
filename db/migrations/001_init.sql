-- Tarvuz Taxi: первая версия базы (PostgreSQL 15+).
-- Каждая рабочая таблица несёт service_id: служба = головная компания или партнёр по франшизе.
-- Координаты хранятся числами; PostGIS не требуется.

CREATE TABLE services (
  id         serial PRIMARY KEY,
  name       text NOT NULL UNIQUE,
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tariffs (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  code       text NOT NULL,
  name       text NOT NULL,
  params     jsonb NOT NULL,            -- структура как в seed/tariff_boka.json
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (service_id, code)
);

CREATE TABLE settlement_rules (          -- правила расчётов с водителями
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  fixed      bigint NOT NULL DEFAULT 0,
  percent    numeric(5,2) NOT NULL DEFAULT 0,
  credit     boolean NOT NULL DEFAULT false,
  UNIQUE (service_id, name)
);

CREATE TABLE crew_groups (               -- группы экипажей: город + вид услуги
  id                 serial PRIMARY KEY,
  service_id         int NOT NULL REFERENCES services(id),
  name               text NOT NULL,
  kind               text NOT NULL DEFAULT 'taxi',
  tariff_id          int NOT NULL REFERENCES tariffs(id),
  settlement_rule_id int NOT NULL REFERENCES settlement_rules(id),
  UNIQUE (service_id, name)
);

CREATE TABLE attributes (                -- доплаты к заказу
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  name       text NOT NULL,
  amount     bigint NOT NULL DEFAULT 0,
  percent    numeric(5,2) NOT NULL DEFAULT 0,
  UNIQUE (service_id, name)
);

CREATE TABLE drivers (
  id            serial PRIMARY KEY,
  service_id    int NOT NULL REFERENCES services(id),
  group_id      int NOT NULL REFERENCES crew_groups(id),
  full_name     text NOT NULL,
  phone         text NOT NULL UNIQUE,
  callsign      text,
  car           text,
  priority      int NOT NULL DEFAULT 0,
  rating        numeric(3,2) NOT NULL DEFAULT 5.00,
  balance       bigint NOT NULL DEFAULT 0,
  attributes    text[] NOT NULL DEFAULT '{}',
  online        boolean NOT NULL DEFAULT false,
  on_break      boolean NOT NULL DEFAULT false,
  busy_order_id bigint,                 -- заказ, который водителю предложен или который он везёт
  lat           double precision,
  lon           double precision,
  seen_at       timestamptz,
  active        boolean NOT NULL DEFAULT true
);

CREATE TABLE clients (                   -- ключ — номер телефона
  id         bigserial PRIMARY KEY,
  phone      text NOT NULL UNIQUE,
  name       text,
  category   text NOT NULL DEFAULT 'normal' CHECK (category IN ('normal','white','grey','black')),
  bonus      bigint NOT NULL DEFAULT 0,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE orders (
  id            bigserial PRIMARY KEY,
  service_id    int NOT NULL REFERENCES services(id),
  group_id      int NOT NULL REFERENCES crew_groups(id),
  tariff_id     int NOT NULL REFERENCES tariffs(id),
  client_id     bigint NOT NULL REFERENCES clients(id),
  contact_phone text,                   -- «звонить на», если заказ для другого человека
  passenger     text,
  source        text NOT NULL CHECK (source IN ('phone','app','partner','ivr','street')),
  state         text NOT NULL DEFAULT 'new',
  pickup_text   text NOT NULL,
  pickup_lat    double precision,
  pickup_lon    double precision,
  dest_text     text,
  dest_lat      double precision,
  dest_lon      double precision,
  comment       text,
  surcharges    jsonb NOT NULL DEFAULT '[]',   -- доплаты, выбранные при создании: [{name, amount, percent}]
  driver_id     int REFERENCES drivers(id),
  refused_by    int[] NOT NULL DEFAULT '{}',
  estimate      bigint,
  meter         jsonb,
  receipt       jsonb,
  total         bigint,
  pay_method    text NOT NULL DEFAULT 'cash' CHECK (pay_method IN ('cash','card','bonus')),
  needs_review  boolean NOT NULL DEFAULT false,
  cancel_reason text,
  cancelled_by  text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  assigned_at   timestamptz,
  arrived_at    timestamptz,
  started_at    timestamptz,
  finished_at   timestamptz
);
CREATE INDEX orders_active_idx ON orders (service_id, state) WHERE state NOT IN ('done','cancelled','no_show');
CREATE INDEX orders_client_idx ON orders (client_id, created_at DESC);

ALTER TABLE drivers ADD CONSTRAINT drivers_busy_order_fk FOREIGN KEY (busy_order_id) REFERENCES orders(id);

CREATE TABLE order_events (              -- журнал заказа, только добавление
  id         bigserial PRIMARY KEY,
  order_id   bigint NOT NULL REFERENCES orders(id),
  at         timestamptz NOT NULL DEFAULT now(),
  actor      text NOT NULL,
  actor_id   bigint,
  from_state text NOT NULL,
  to_state   text NOT NULL,
  reason     text
);
CREATE INDEX order_events_order_idx ON order_events (order_id, id);

CREATE TABLE tracks (                    -- трек поездки для пересчёта и разбора споров
  order_id bigint PRIMARY KEY REFERENCES orders(id),
  points   jsonb NOT NULL
);

CREATE TABLE driver_ledger (             -- все движения по балансу водителя
  id        bigserial PRIMARY KEY,
  driver_id int NOT NULL REFERENCES drivers(id),
  at        timestamptz NOT NULL DEFAULT now(),
  amount    bigint NOT NULL,
  kind      text NOT NULL CHECK (kind IN ('commission','card_income','topup','payout','bonus','fine','manual')),
  order_id  bigint REFERENCES orders(id),
  note      text
);
CREATE INDEX driver_ledger_driver_idx ON driver_ledger (driver_id, id);
