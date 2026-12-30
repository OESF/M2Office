-- 顧客管理の段 2（仕様書 第60.18.11節、Q-701〜Q-707、ADR-0229）。段 2 で使う表と列を、まとめて足す。
--
-- crm_accounts.audience: 見せる人（{"groups": [], "users": []}）。空（null）なら会社で共有。主な担当は、ここに無くても見える（第60.18.2節）。
-- crm_accounts.audience_asked_at: 見せる人がだれもいなくなったことを、管理者に知らせた日時（同じことを 2 度知らせない）。
-- crm_accounts.phone_keys / address_keys: 会社の代表の電話と、番地までそろえた住所の鍵（同じ会社かもしれない組を見つけるのに使う。第60.18.7節）。
-- crm_deals.competitor_id: 商談に出てきた競合を、競合の一覧の会社に結ぶ（第60.18.9節）。
-- crm_deal_steps: 商談の段階の動き（どの段階から、どの段階へ、いつ、だれが動かしたか）。前の商談の動きは推測で埋めない（第60.18.3節）。
-- crm_relations: お客様どうしの関係（親会社・子会社・紹介してくれた先・代理店）。相手がお客様にいなければ、名前だけを持つ（第60.18.7節）。
-- crm_months: 月の初めの見込みの控えと、締めた数字、振り返りの文（第60.18.3節・第60.18.4節）。
-- crm_events の元に、議事録（minutes）を足す（第60.18.6節）。
-- 営業の責任者と年度の始まりの月は、tenant_settings.crm（jsonb）に入るので、列は足さない。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く。ただし前の版は「見せる人」を知らないので、決めたお客様も会社の全員に見える。
--   消すなら drop table crm_deal_steps, crm_relations, crm_months;
--   alter table crm_accounts drop column audience, drop column audience_asked_at, drop column phone_keys, drop column address_keys;
--   alter table crm_deals drop column competitor_id;

alter table crm_accounts add column if not exists audience jsonb;
alter table crm_accounts add column if not exists audience_asked_at timestamptz;
alter table crm_accounts add column if not exists phone_keys text[] not null default '{}';
alter table crm_accounts add column if not exists address_keys text[] not null default '{}';
create index if not exists crm_accounts_limited on crm_accounts (tenant_id) where audience is not null;

alter table crm_deals add column if not exists competitor_id text;

alter table crm_events drop constraint if exists crm_events_source_check;
alter table crm_events add constraint crm_events_source_check
  check (source in ('cards', 'mail', 'calendar', 'reception', 'inquiries', 'sales', 'contracts', 'talk', 'followup', 'minutes')) not valid;

create table if not exists crm_deal_steps (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  deal_id     text not null references crm_deals(id) on delete cascade,
  -- 前の段階の鍵。商談ができたときは空
  from_stage  text check (char_length(from_stage) <= 40),
  to_stage    text not null check (char_length(to_stage) <= 40),
  -- 動かした元（AI が話や書いた一言から読んだ・人が直した・見積書や受注などの出来事）
  by_kind     text not null check (by_kind in ('ai', 'person', 'event')),
  by_id       text not null default '',
  at          timestamptz not null,
  created_at  timestamptz not null default now()
);
create index if not exists crm_deal_steps_deal on crm_deal_steps (tenant_id, deal_id, at);

create table if not exists crm_relations (
  id                text primary key,
  tenant_id         text not null references tenants(id) on delete cascade,
  account_id        text not null references crm_accounts(id) on delete cascade,
  -- 相手のお客様。お客様にいなければ空で、名前だけを持つ
  other_account_id  text references crm_accounts(id) on delete cascade,
  other_name        text not null default '' check (char_length(other_name) <= 200),
  -- 相手が何に当たるか（親会社・子会社・紹介してくれた先・代理店）
  kind              text not null check (kind in ('parent', 'child', 'referrer', 'agent')),
  source            text not null check (source in ('cards', 'talk', 'person')),
  source_id         text not null default '' check (char_length(source_id) <= 300),
  home_id           text not null,
  created_at        timestamptz not null default now(),
  check (other_account_id is not null or other_name <> '')
);
create index if not exists crm_relations_account on crm_relations (tenant_id, account_id);
create index if not exists crm_relations_other on crm_relations (tenant_id, other_account_id) where other_account_id is not null;

create table if not exists crm_months (
  tenant_id    text not null references tenants(id) on delete cascade,
  month        text not null check (month ~ '^\d{4}-\d{2}$'),
  -- 月の初めの見込みの控えと、月が終わってから締めた数字
  opening      jsonb,
  closing      jsonb,
  review       text not null default '',
  notified_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (tenant_id, month)
);

do $$
declare t text;
begin
  foreach t in array array['crm_deal_steps', 'crm_relations', 'crm_months'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on crm_deal_steps, crm_relations, crm_months to m2office_app;
