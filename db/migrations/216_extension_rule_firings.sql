-- 宣言で作る拡張機能の決まりが動いた記録（仕様書 第50.6.3節、ADR-0154 の追記、Q-402〜Q-404）
--
-- 同じ決まり・同じ記録・同じ日付（日付のきっかけ）か同じ回（時刻のきっかけ・変わったとき）では 1 度だけ動かす。
-- 動いたことを先に書き（重なれば書けない）、そのあとで知らせ・値を変える・業務を始めるを行い、結果を書き足す。
-- 失敗の知らせを 1 日 1 回にするための印も、ここに `record_id = '!failure'` として残す。90 日で消す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table extension_rule_firings;

create table if not exists extension_rule_firings (
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  rule_key      text not null,
  -- きっかけの記録（時刻の決まりは空）
  record_id     text not null default '',
  -- 日付のきっかけは日付、時刻のきっかけは回の日、変わったときは書いた時刻
  occurrence    text not null,
  fired_at      timestamptz not null default now(),
  -- 'ok'（すべて済んだ）・'partial'（一部だけ）・'failed'・'skipped'・'running'
  result        text not null default 'running',
  detail        jsonb not null default '{}'::jsonb,
  primary key (tenant_id, extension_id, rule_key, record_id, occurrence)
);
create index if not exists extension_rule_firings_fired_idx on extension_rule_firings (tenant_id, fired_at);

alter table extension_rule_firings enable row level security;
drop policy if exists tenant_isolation on extension_rule_firings;
create policy tenant_isolation on extension_rule_firings using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on extension_rule_firings to m2office_app;
