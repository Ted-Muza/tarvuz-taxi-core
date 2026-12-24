-- История работы водителя: без неё нельзя ответить, сколько часов он был на линии и где ездил.

-- Смены: когда водитель вышел на линию и когда ушёл. Одна открытая смена на водителя.
CREATE TABLE driver_sessions (
  id         bigserial PRIMARY KEY,
  driver_id  int NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at   timestamptz,
  end_reason text CHECK (end_reason IN ('driver', 'lost', 'operator'))  -- сам ушёл, пропала связь, снял оператор
);
CREATE UNIQUE INDEX driver_sessions_open ON driver_sessions (driver_id) WHERE ended_at IS NULL;
CREATE INDEX driver_sessions_driver_idx ON driver_sessions (driver_id, started_at);

-- Положения водителя за весь день, не чаще раза в 5 секунд, с отметкой, чем он был занят:
-- свободен, едет к клиенту, ждёт клиента, везёт клиента.
CREATE TABLE driver_positions (
  driver_id int NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  lat       double precision NOT NULL,
  lon       double precision NOT NULL,
  speed_kmh real,
  mode      text NOT NULL CHECK (mode IN ('free', 'to_client', 'waiting', 'with_client')),
  order_id  bigint,
  PRIMARY KEY (driver_id, at)
);

-- Какого водителя касалось событие заказа: по этому считается, сколько заказов ему предложили,
-- сколько он принял, от скольких отказался и сколько пропустил.
ALTER TABLE order_events ADD COLUMN driver_id int;
CREATE INDEX order_events_driver_idx ON order_events (driver_id, at);
