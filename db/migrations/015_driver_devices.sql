-- Телефоны водителей для push (Firebase): заказ доходит, даже если телефон закрыл приложение.
CREATE TABLE driver_devices (
  token      text PRIMARY KEY,
  driver_id  integer NOT NULL REFERENCES drivers(id) ON DELETE CASCADE,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX driver_devices_driver ON driver_devices (driver_id);
