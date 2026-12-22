-- 会社の決まりの見直し（仕様書 第63.19節、第 0.781.0 版）
--
-- company_rule_reviews: 決めた後に見つけた、見直すとよいこと。何の種類を・いつ見つけ・いつ知らせ・どうしたかだけを持つ。
--   中身（人の名前・違いの値・決まりの文）は持たない。画面に出す文は、見るたびに、いまの決まりと設定から作る。
--   key は「種類:決まりの ID:元になった値の短い印」。「このままにする」は、値が変わる（key が変わる）まで効く。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table company_rule_reviews。

create table if not exists company_rule_reviews (
  tenant_id    text not null references tenants(id) on delete cascade,
  key          text not null check (char_length(key) between 1 and 300),
  kind         text not null check (char_length(kind) between 1 and 40),
  status       text not null default 'open' check (status in ('open', 'kept', 'gone')),
  found_at     timestamptz not null default now(),
  notified_at  timestamptz,
  reminded_at  timestamptz,
  closed_by    text,
  closed_at    timestamptz,
  primary key (tenant_id, key)
);
alter table company_rule_reviews enable row level security;
drop policy if exists tenant_isolation on company_rule_reviews;
create policy tenant_isolation on company_rule_reviews using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on company_rule_reviews to m2office_app;
