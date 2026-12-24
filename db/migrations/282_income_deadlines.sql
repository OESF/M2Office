-- 個人事業主の所得税の期限（仕様書 第61.12節・第61.13節、ADR-0206）。事業主本人だけが見る区画。
--
-- bk_income_deadlines: 事業主の期限（確定申告・予定納税・青色申告の申請・専従者給与の届出・開業届）ごとの、出した日・今年は出さない・知らせた段。
--   帳簿の期限（bk_deadlines）と分ける。知らせた印だけでも、前の年の税額のおよそが分かるため。期限の日は残さず、毎回計算する。
--   **行ごとの決まりは bk_income_returns と同じ**（事業主本人と許された人の問い合わせにだけ行を返す）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれない）。消すなら drop table bk_income_deadlines;

create table if not exists bk_income_deadlines (
  tenant_id      text not null references tenants(id) on delete cascade,
  owner_user_id  text not null,
  key            text not null check (char_length(key) between 3 and 80),
  data           jsonb not null default '{}',
  -- 知らせた段（1 = 1 か月前、2 = 2 週間前、3 = 3 日前の平日）
  notified       text[] not null default '{}',
  updated_by     text not null,
  updated_at     timestamptz not null default now(),
  primary key (tenant_id, owner_user_id, key)
);

alter table bk_income_deadlines enable row level security;
drop policy if exists tenant_isolation on bk_income_deadlines;
create policy tenant_isolation on bk_income_deadlines
  using (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_income_deadlines.tenant_id and o.owner_user_id = bk_income_deadlines.owner_user_id and m2o_current_user() = any(o.allowed))))
  with check (tenant_id = m2o_current_tenant() and (owner_user_id = m2o_current_user()
    or exists (select 1 from bk_owners o where o.tenant_id = bk_income_deadlines.tenant_id and o.owner_user_id = bk_income_deadlines.owner_user_id and m2o_current_user() = any(o.allowed))));

grant select, insert, update on bk_income_deadlines to m2office_app;
