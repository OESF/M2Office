-- 個人事業主の所得税の確定申告（仕様書 第61.11節・第61.13節、ADR-0202）。事業主本人だけが見る区画。
--
-- bk_owners: 個人事業の事業主と、本人が区画を見せると決めた人。会社に 1 行。中身の答えは入れない。
-- bk_income_returns: 事業主ごと・年ごとの、確定申告への答え（家族・源泉徴収票・控除）と、出した日と、出したときの欄の値。マイナンバーは入れない。
--   鍵に事業主を含める。事業主を替えても、前の事業主の答えは、新しい事業主には見えない。
--   **行ごとの決まりで、事業主本人と許された人の問い合わせにだけ行を返す**（会社の管理者・経理の担当には 1 行も返らない）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。
--   消すなら drop table bk_income_returns, bk_owners;（**申告の記録なので、先に控えを出す**）

create table if not exists bk_owners (
  tenant_id      text primary key references tenants(id) on delete cascade,
  owner_user_id  text not null,
  allowed        text[] not null default '{}',
  updated_by     text not null,
  updated_at     timestamptz not null default now()
);

create table if not exists bk_income_returns (
  tenant_id      text not null references tenants(id) on delete cascade,
  owner_user_id  text not null,
  year           integer not null check (year between 2000 and 2200),
  answers        jsonb not null default '{}',
  filed          jsonb,
  -- 期限の知らせを出した段（1 は 1 か月前、2 は 2 週間前）
  reminded       integer not null default 0,
  updated_by     text not null,
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, owner_user_id, year)
);

alter table bk_owners enable row level security;
drop policy if exists tenant_isolation on bk_owners;
create policy tenant_isolation on bk_owners using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());

alter table bk_income_returns enable row level security;
drop policy if exists tenant_isolation on bk_income_returns;
create policy tenant_isolation on bk_income_returns
  using (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_income_returns.tenant_id and o.owner_user_id = bk_income_returns.owner_user_id and m2o_current_user() = any(o.allowed))))
  with check (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_income_returns.tenant_id and o.owner_user_id = bk_income_returns.owner_user_id and m2o_current_user() = any(o.allowed))));

grant select, insert, update on bk_owners, bk_income_returns to m2office_app;
