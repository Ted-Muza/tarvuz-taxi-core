-- Узбекские названия для атрибутов из стартового набора (если администратор их ещё не задал).
UPDATE attributes a SET name_uz = v.uz FROM (VALUES
  ('Клиент с багажом', 'Yukli mijoz'), ('Доставка', 'Yetkazib berish'), ('Оплата картой', 'Karta orqali to‘lov'), ('Встреча с табличкой', 'Yozuvli taxtacha bilan kutib olish'),
  ('Помощь донести', 'Yukni ko‘tarishga yordam'), ('5 KISHI', '5 kishi'), ('Верхний багажник', 'Tom yukxonasi'), ('Большой багажник', 'Katta yukxona'),
  ('Детское кресло', 'Bolalar o‘rindig‘i'), ('Перевозка животных', 'Hayvon tashish'), ('Кондиционер', 'Konditsioner')
) AS v(name, uz) WHERE a.name = v.name AND a.name_uz IS NULL;
