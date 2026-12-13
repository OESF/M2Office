-- 拡張機能の時刻の入口（仕様書 第54.5.1節、第 0.661.0 版）
--
-- 拡張機能が triggers/*.json に書いた時刻の入口は、拡張機能を入れた人の定時実行として作る。
-- どの拡張機能のどの入口から作ったか（と、宣言の規則・M2Office が止めたか）を定時実行に持たせる。
-- 人が頼んで作った定時実行は null のまま。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない）。消すなら drop index schedules_trigger_uq; alter table schedules drop column trigger;

alter table schedules add column if not exists trigger jsonb;
-- 入口 1 つに定時実行は 1 つ（ワーカーを複数動かしても、二重に作らない）
create unique index if not exists schedules_trigger_uq
  on schedules (tenant_id, (trigger->>'extensionId'), (trigger->>'key')) where trigger is not null;
