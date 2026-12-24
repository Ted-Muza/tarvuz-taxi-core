-- Настройки службы: налог с оборота водителя (удерживает служба как налоговый агент), проверка лицензии.
--   tax_percent: сколько процентов от суммы поездки удерживать с баланса водителя (0 — выключено)
--   require_licence: не выпускать на линию водителя без номера лицензии
ALTER TABLE services ADD COLUMN settings jsonb NOT NULL DEFAULT '{}';

-- Кто из сотрудников провёл операцию по балансу (касса), и новый вид операции: удержанный налог.
ALTER TABLE driver_ledger ADD COLUMN staff_id int REFERENCES staff(id);
ALTER TABLE driver_ledger DROP CONSTRAINT driver_ledger_kind_check;
ALTER TABLE driver_ledger ADD CONSTRAINT driver_ledger_kind_check
  CHECK (kind IN ('commission','card_income','topup','payout','bonus','fine','manual','tax'));
-- оплата картой зачисляется водителю один раз, даже если платёжная система пришлёт подтверждение дважды
CREATE UNIQUE INDEX driver_ledger_card_once ON driver_ledger (order_id) WHERE kind = 'card_income';
CREATE INDEX driver_ledger_at_idx ON driver_ledger (at);

-- Повторная отправка того же заказа (двойной щелчок, обрыв связи) не создаёт второй заказ.
ALTER TABLE orders ADD COLUMN request_id text;
CREATE UNIQUE INDEX orders_request_idx ON orders (service_id, request_id) WHERE request_id IS NOT NULL;

-- Сумма, которую показал телефон водителя, и причины, по которым заказ ушёл на проверку.
ALTER TABLE orders ADD COLUMN app_total numeric(12,2);
ALTER TABLE orders ADD COLUMN review_reasons text[] NOT NULL DEFAULT '{}';
-- Оплата картой: деньги зачисляются водителю только после подтверждения платёжной системы.
ALTER TABLE orders ADD COLUMN pay_status text NOT NULL DEFAULT 'none' CHECK (pay_status IN ('none','pending','paid','failed'));
ALTER TABLE orders ADD COLUMN pay_ref text;

-- Номера заказов продолжаются после Такси Мастер (там сейчас около 231 000), чтобы не путать старые и новые.
ALTER SEQUENCE orders_id_seq START WITH 300000 RESTART;

-- Отзыв входа: уволенный сотрудник или потерянный телефон теряют доступ сразу, а не когда истечёт токен.
ALTER TABLE staff ADD COLUMN token_version int NOT NULL DEFAULT 0;
ALTER TABLE drivers ADD COLUMN token_version int NOT NULL DEFAULT 0;

-- Журнал действий сотрудников: кто, когда и что сделал с деньгами, заказами и водителями.
CREATE TABLE audit_log (
  id         bigserial PRIMARY KEY,
  at         timestamptz NOT NULL DEFAULT now(),
  actor_kind text NOT NULL,
  actor_id   int NOT NULL,
  service_id int,
  action     text NOT NULL,
  entity     text NOT NULL,
  entity_id  bigint,
  details    jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_at_idx ON audit_log (at);
CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id);

-- Отзыв клиента о поездке. Закон требует хранить отзывы без изменений: одна запись на заказ, правок нет.
CREATE TABLE order_reviews (
  order_id   bigint PRIMARY KEY REFERENCES orders(id),
  rating     smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  text       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
