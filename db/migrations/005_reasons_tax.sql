-- Готовые причины отмены и отказа: оператор, водитель и клиент выбирают из списка, «другое» вводится текстом.
CREATE TABLE cancel_reasons (
  id         serial PRIMARY KEY,
  service_id int NOT NULL REFERENCES services(id),
  actor      text NOT NULL CHECK (actor IN ('client', 'driver', 'operator')),
  text       text NOT NULL,
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (service_id, actor, text)
);

-- Водитель работает как самозанятый с лицензией: поездка — его услуга, служба получает комиссию.
-- Эти поля нужны для договора, отчёта по обороту водителя и, позже, для чека.
ALTER TABLE drivers ADD COLUMN tax_status text NOT NULL DEFAULT 'self_employed' CHECK (tax_status IN ('self_employed', 'individual_entrepreneur', 'employee'));
ALTER TABLE drivers ADD COLUMN tax_id text;
ALTER TABLE drivers ADD COLUMN licence_no text;
ALTER TABLE drivers ADD COLUMN licence_until date;
