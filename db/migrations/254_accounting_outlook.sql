-- 会計の「年度の見込み」（仕様書 第58.21節、ADR-0185）。会社が足した予定・選んだ特例・質問への答えと、知らせた記録。
--
-- 見込みの額は保存しない。開くたびに、帳簿とこの答えから計算する。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table bk_outlooks;

create table if not exists bk_outlooks (
  tenant_id   text not null references tenants(id) on delete cascade,
  year_to     text not null check (year_to ~ '^[0-9]{4}-[0-9]{2}$'),
  answers     jsonb not null default '{}',
  -- 知らせたもの（three = 残り 3 か月、last = 最後の月、due = 期限の 14 日前）
  notified    text[] not null default '{}',
  updated_by  text,
  updated_at  timestamptz not null default now(),
  primary key (tenant_id, year_to)
);

alter table bk_outlooks enable row level security;
drop policy if exists tenant_isolation on bk_outlooks;
create policy tenant_isolation on bk_outlooks using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update on bk_outlooks to m2office_app;
