-- Заказ «с бордюра» и продолжение закрытого заказа; предварительные заказы на время.
ALTER TABLE orders ADD COLUMN continues_order_id bigint REFERENCES orders(id);  -- этот заказ продолжает закрытый по ошибке
ALTER TABLE orders ADD COLUMN pickup_at timestamptz;                            -- к какому времени подать машину (предварительный заказ)
CREATE INDEX orders_prelim_idx ON orders (pickup_at) WHERE state = 'preliminary';
