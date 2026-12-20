-- 会計の「届出と申告の期限」（仕様書 第58.23節、ADR-0189）。
--
-- bk_deadlines: 期限ごとの、会社が入れたこと（出した日・今年は出さない・総会の日・前の年度の税額）と、知らせた段。
--   期限の日は残さない。年度の始まりの月と法令の表から、毎回計算する。
--   key は「種類:年度の終わりの月」（例 simple:2027-03）。前の年度の税額は「prior:年度の終わりの月」。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table bk_deadlines;

create table if not exists bk_deadlines (
  tenant_id   text not null references tenants(id) on delete cascade,
  key         text not null check (char_length(key) between 3 and 80),
  data        jsonb not null default '{}',
  -- 知らせた段（1 = 1 か月前、2 = 2 週間前、3 = 3 日前の平日）
  notified    text[] not null default '{}',
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, key)
);

alter table bk_deadlines enable row level security;
drop policy if exists tenant_isolation on bk_deadlines;
create policy tenant_isolation on bk_deadlines using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update on bk_deadlines to m2office_app;
