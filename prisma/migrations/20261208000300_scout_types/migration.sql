-- Tabela padrão de pontuação (especificação, seção Pontuação). Cada liga
-- copia estes valores ao ser criada; o comissário pode mudar antes do draft.
-- code é o mesmo do enum Scout (src/data/domain/enums.ts).

insert into public.scout_types (code, short_code, name, default_points, positions, sort_order) values
  ('GOAL',             'G',   'Gol',                       8.0, '{GOL,ZAG,LAT,MEI,ATA}', 1),
  ('ASSIST',           'A',   'Assistência',               5.0, '{GOL,ZAG,LAT,MEI,ATA}', 2),
  ('CLEAN_SHEET',      'SG',  'Jogo sem sofrer gol',       5.0, '{GOL,ZAG,LAT}',         3),
  ('PENALTY_SAVE',     'DP',  'Defesa de pênalti',         7.0, '{GOL}',                 4),
  ('SAVE',             'DE',  'Defesa',                    1.3, '{GOL}',                 5),
  ('TACKLE',           'DS',  'Desarme',                   1.2, '{GOL,ZAG,LAT,MEI,ATA}', 6),
  ('INTERCEPTION',     'I',   'Interceptação',             0.8, '{GOL,ZAG,LAT,MEI,ATA}', 7),
  ('SHOT_ON_TARGET',   'FD',  'Finalização no alvo',       1.2, '{GOL,ZAG,LAT,MEI,ATA}', 8),
  ('SHOT_ON_POST',     'FT',  'Finalização na trave',      3.0, '{GOL,ZAG,LAT,MEI,ATA}', 9),
  -- Não está na tabela da especificação: vale 0 por padrão (S).
  ('SHOT_OFF_TARGET',  'FF',  'Finalização para fora',     0.0, '{GOL,ZAG,LAT,MEI,ATA}', 10),
  ('FOUL_DRAWN',       'FS',  'Falta sofrida',             0.5, '{GOL,ZAG,LAT,MEI,ATA}', 11),
  ('PENALTY_WON',      'PS',  'Pênalti sofrido',           1.0, '{GOL,ZAG,LAT,MEI,ATA}', 12),
  ('GOAL_CONCEDED',    'GS',  'Gol sofrido',              -1.0, '{GOL}',                 13),
  ('PENALTY_MISSED',   'PP',  'Pênalti perdido',          -4.0, '{GOL,ZAG,LAT,MEI,ATA}', 14),
  ('PENALTY_CONCEDED', 'PC',  'Pênalti cometido',         -1.0, '{GOL,ZAG,LAT,MEI,ATA}', 15),
  ('OWN_GOAL',         'GC',  'Gol contra',               -3.0, '{GOL,ZAG,LAT,MEI,ATA}', 16),
  ('YELLOW_CARD',      'CA',  'Cartão amarelo',           -1.0, '{GOL,ZAG,LAT,MEI,ATA}', 17),
  ('RED_CARD',         'CV',  'Cartão vermelho',          -3.0, '{GOL,ZAG,LAT,MEI,ATA}', 18),
  ('FOUL_COMMITTED',   'FC',  'Falta cometida',           -0.3, '{GOL,ZAG,LAT,MEI,ATA}', 19),
  ('OFFSIDE',          'IMP', 'Impedimento',              -0.1, '{GOL,ZAG,LAT,MEI,ATA}', 20);
