-- Вход по ролям. Пароли хранятся только в виде хеша scrypt.
CREATE TABLE staff (
  id            serial PRIMARY KEY,
  service_id    int REFERENCES services(id),          -- NULL: администратор всей платформы
  login         text NOT NULL UNIQUE,
  full_name     text NOT NULL DEFAULT '',
  role          text NOT NULL CHECK (role IN ('admin', 'operator', 'partner')),
  password_hash text NOT NULL,
  active        boolean NOT NULL DEFAULT true,
  failed_count  int NOT NULL DEFAULT 0,
  locked_until  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE drivers ADD COLUMN password_hash text;
ALTER TABLE drivers ADD COLUMN failed_count int NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN locked_until timestamptz;

-- когда заказ предложен водителю: по этому времени предложение снимается, если он не ответил
ALTER TABLE orders ADD COLUMN offered_at timestamptz;
