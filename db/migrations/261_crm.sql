-- お客様との関係（CRM。内蔵の拡張。仕様書 第60章、第 0.758.0 版で確定、Q-591〜Q-601、ADR-0193）。段 1。
--
-- tenant_settings.crm: 会社の設定（入り切り）。
-- crm_accounts: お客様 1 件。まとめたお客様は merged_into にまとめた先を持ち、一覧には出さない（まとめ直しを戻せるようにする）。
-- crm_links: お客様に結んだ、ほかの業務の記録（連絡先・取引先・問い合わせ・来訪・契約）。元の記録への外部キーは張らない
--   （元の業務を切っても、元の記録を消しても、お客様の記録を残すため）。1 つの記録は 1 つのお客様にだけ結ぶ。
-- crm_deals: 商談。段階は会社の段階の並びの鍵で持つ。見込みの額はお金の確定ではない。
-- crm_stages: 会社の段階の並び（AI が作る。会話で直す）。人が表を作る画面は持たない。
-- crm_events: 出来事。メールと予定から付けたものは、許した本人（user_id）を持ち、本人が止めたら消せるようにする。本文は持たない。
-- crm_followups: フォロー（次にやること）。同じきっかけのフォローは、済むまで 1 つだけ。
-- crm_lessons: 覚えた直し（同じ会社・別の会社・フォローしない理由）。
-- crm_consents: メールと予定を記録に使うかの本人の答えと、読んだ位置。
-- home_id: 初めに結んだお客様。まとめたお客様を「別の会社」と戻すときに、元へ戻すものを見分ける。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。
--   消すなら drop table crm_followups, crm_events, crm_deals, crm_links, crm_lessons, crm_stages, crm_consents, crm_accounts;
--   alter table tenant_settings drop column crm;

alter table tenant_settings add column if not exists crm jsonb;

create table if not exists crm_accounts (
  id                text primary key,
  tenant_id         text not null references tenants(id) on delete cascade,
  name              text not null check (char_length(name) between 1 and 200),
  -- 同じお客様を見分ける鍵（法人の種類・空白・記号を除き、小文字にした名前）
  name_key          text not null,
  kana              text not null default '' check (char_length(kana) <= 200),
  kind              text not null default 'company' check (kind in ('company', 'person')),
  status            text not null default 'prospect' check (status in ('prospect', 'active', 'dormant', 'none')),
  status_by_person  boolean not null default false,
  owner_id          text not null default '',
  owner_by_person   boolean not null default false,
  industry          text not null default '' check (char_length(industry) <= 100),
  address           text not null default '' check (char_length(address) <= 300),
  website           text not null default '' check (char_length(website) <= 300),
  domains           text[] not null default '{}',
  referral          text not null default '' check (char_length(referral) <= 200),
  summary           text not null default '' check (char_length(summary) <= 2000),
  summary_at        timestamptz,
  merged_into       text,
  last_event_at     timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index if not exists crm_accounts_key on crm_accounts (tenant_id, name_key) where merged_into is null;
create index if not exists crm_accounts_domains on crm_accounts using gin (domains);
create index if not exists crm_accounts_last on crm_accounts (tenant_id, last_event_at desc nulls last) where merged_into is null;
create index if not exists crm_accounts_merged on crm_accounts (tenant_id, merged_into) where merged_into is not null;

create table if not exists crm_links (
  tenant_id   text not null references tenants(id) on delete cascade,
  account_id  text not null references crm_accounts(id) on delete cascade,
  kind        text not null check (kind in ('contact', 'party', 'inquiry', 'visit', 'contract')),
  ref_id      text not null check (char_length(ref_id) <= 300),
  label       text not null default '' check (char_length(label) <= 300),
  reason      text not null check (reason in ('domain', 'email', 'name', 'ai', 'person')),
  -- 初めに結んだお客様（まとめたのを戻すときに、元のお客様へ戻すため）
  home_id     text not null,
  created_at  timestamptz not null default now(),
  primary key (tenant_id, kind, ref_id)
);
create index if not exists crm_links_account on crm_links (tenant_id, account_id);

create table if not exists crm_stages (
  tenant_id   text primary key references tenants(id) on delete cascade,
  stages      jsonb not null,
  source      text not null check (source in ('default', 'ai', 'talk')),
  version     integer not null default 1,
  updated_at  timestamptz not null default now()
);

create table if not exists crm_deals (
  id                 text primary key,
  tenant_id          text not null references tenants(id) on delete cascade,
  account_id         text not null references crm_accounts(id) on delete cascade,
  title              text not null check (char_length(title) between 1 and 200),
  owner_id           text not null default '',
  stage              text not null check (char_length(stage) <= 40),
  stage_by_person    boolean not null default false,
  amount             bigint check (amount is null or amount between 0 and 100000000000),
  amount_estimated   boolean not null default true,
  amount_basis       text not null default '' check (char_length(amount_basis) <= 300),
  probability        integer not null default 0 check (probability between 0 and 100),
  probability_basis  text not null default '' check (char_length(probability_basis) <= 300),
  expected_on        date,
  source             text not null default '' check (char_length(source) <= 100),
  outcome            text check (outcome in ('won', 'lost')),
  lost_reason        text check (lost_reason in ('price', 'timing', 'competitor', 'no_need', 'no_contact', 'other')),
  outcome_note       text not null default '' check (char_length(outcome_note) <= 2000),
  competitor         text not null default '' check (char_length(competitor) <= 200),
  revisit_on         date,
  quote_ids          text[] not null default '{}',
  order_ids          text[] not null default '{}',
  contract_ids       text[] not null default '{}',
  next_step          text not null default '' check (char_length(next_step) <= 300),
  last_activity_at   timestamptz not null default now(),
  closed_at          timestamptz,
  home_id            text not null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists crm_deals_account on crm_deals (tenant_id, account_id, created_at desc);
create index if not exists crm_deals_open on crm_deals (tenant_id, stage) where outcome is null;

create table if not exists crm_events (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  account_id  text not null references crm_accounts(id) on delete cascade,
  deal_id     text references crm_deals(id) on delete set null,
  kind        text not null check (char_length(kind) <= 40),
  at          timestamptz not null,
  direction   text not null default 'none' check (direction in ('in', 'out', 'none')),
  summary     text not null default '' check (char_length(summary) <= 2000),
  source      text not null check (source in ('cards', 'mail', 'calendar', 'reception', 'inquiries', 'sales', 'contracts', 'talk', 'followup')),
  source_id   text not null check (char_length(source_id) <= 300),
  user_id     text not null default '',
  home_id     text not null,
  created_at  timestamptz not null default now(),
  unique (tenant_id, source, source_id)
);
create index if not exists crm_events_account on crm_events (tenant_id, account_id, at desc);
create index if not exists crm_events_user on crm_events (tenant_id, user_id, source) where source in ('mail', 'calendar');

create table if not exists crm_followups (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  account_id    text not null references crm_accounts(id) on delete cascade,
  deal_id       text references crm_deals(id) on delete set null,
  title         text not null check (char_length(title) between 1 and 200),
  reason        text not null default '' check (char_length(reason) <= 500),
  signal        text not null default '' check (char_length(signal) <= 300),
  due_on        date not null,
  owner_id      text not null default '',
  origin        text not null check (origin in ('ai', 'person', 'talk')),
  needs_contact boolean not null default false,
  draft         jsonb,
  run_id        text,
  done_at       timestamptz,
  done_by       text check (done_by in ('event', 'person', 'dropped')),
  notified_at   timestamptz,
  home_id       text not null,
  created_at    timestamptz not null default now()
);
create index if not exists crm_followups_open on crm_followups (tenant_id, owner_id, due_on) where done_at is null;
create index if not exists crm_followups_account on crm_followups (tenant_id, account_id, created_at desc);
-- 同じきっかけのフォローは、済むまで 1 つだけ
create unique index if not exists crm_followups_signal on crm_followups (tenant_id, signal) where done_at is null and signal <> '';

create table if not exists crm_lessons (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  kind        text not null check (kind in ('same', 'different', 'no_followup')),
  a           text not null check (char_length(a) <= 300),
  b           text not null default '' check (char_length(b) <= 300),
  note        text not null default '' check (char_length(note) <= 500),
  until_on    date,
  by_kind     text not null check (by_kind in ('ai', 'person')),
  by_id       text not null default '',
  created_at  timestamptz not null default now()
);
create index if not exists crm_lessons_kind on crm_lessons (tenant_id, kind);

create table if not exists crm_consents (
  tenant_id     text not null references tenants(id) on delete cascade,
  user_id       text not null,
  choice        text not null check (choice in ('yes', 'no')),
  answered_at   timestamptz not null default now(),
  mail_cursor   timestamptz,
  calendar_cursor timestamptz,
  primary key (tenant_id, user_id)
);

do $$
declare t text;
begin
  foreach t in array array['crm_accounts', 'crm_links', 'crm_stages', 'crm_deals', 'crm_events', 'crm_followups', 'crm_lessons', 'crm_consents'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
  end loop;
end $$;
grant select, insert, update, delete on crm_accounts, crm_links, crm_stages, crm_deals, crm_events, crm_followups, crm_lessons, crm_consents to m2office_app;
