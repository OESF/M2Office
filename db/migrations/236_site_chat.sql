-- サイトの問い合わせの窓口（AI のチャット。仕様書 第51章、第 0.629.0 版で確定、Q-419〜Q-424、ADR-0156）
--
-- site_chat_settings: 会社ごとのチャットの設定と状態。config は承認した情報（会社の案内・案内する URL・規約・見た目・置き方）。
--   public_key は貼る 1 行に入る鍵（初めて動かすときに作る）。ip_secret は発信元の印を作る会社ごとの秘密（発信元はそのまま残さない）。
-- site_chat_versions: 設定の前の版（戻せるように。規約の前の版もここに残る。1 年で消す）。
-- site_chat_qa: よくある QA。人が書いたものは登録が承認、AI の案は確かめる（checked）まで使わない。
-- site_chat_conversations・site_chat_turns: 会話の履歴。個人の情報を伏せた形だけを持つ。誰かは持たない。最後のやり取りから 1 年で消す。
-- m2o_site_chat_by_key: 公開の口は、ログインの無い人が鍵で開く。会社の境界を越えて鍵から会社を引くため、鍵で 1 行だけ返す関数にする。
--
-- 巻き戻し: 前の版に戻しても動く（足した表は読まれず、チャットは開かなくなる）。
--   消すなら drop function m2o_site_chat_by_key(text); drop table site_chat_turns; drop table site_chat_conversations;
--   drop table site_chat_qa; drop table site_chat_versions; drop table site_chat_settings;

create table if not exists site_chat_settings (
  tenant_id     text primary key references tenants(id) on delete cascade,
  status        text not null check (status in ('draft', 'live', 'stopped')),
  version       integer not null,
  config        jsonb not null,
  public_key    text unique,
  ip_secret     text not null,
  started_by    text,
  started_at    timestamptz,
  updated_at    timestamptz not null default now()
);

alter table site_chat_settings enable row level security;
drop policy if exists tenant_isolation on site_chat_settings;
create policy tenant_isolation on site_chat_settings
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on site_chat_settings to m2office_app;

create table if not exists site_chat_versions (
  tenant_id     text not null references tenants(id) on delete cascade,
  version       integer not null,
  config        jsonb not null,
  saved_by      text not null,
  saved_at      timestamptz not null default now(),
  primary key (tenant_id, version)
);

alter table site_chat_versions enable row level security;
drop policy if exists tenant_isolation on site_chat_versions;
create policy tenant_isolation on site_chat_versions
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, delete on site_chat_versions to m2office_app;

create table if not exists site_chat_qa (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  question      text not null,
  answer        text not null,
  origin        text not null check (origin in ('human', 'ai')),
  checked       boolean not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists site_chat_qa_tenant on site_chat_qa (tenant_id, created_at);

alter table site_chat_qa enable row level security;
drop policy if exists tenant_isolation on site_chat_qa;
create policy tenant_isolation on site_chat_qa
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on site_chat_qa to m2office_app;

create table if not exists site_chat_conversations (
  id             text primary key,
  tenant_id      text not null references tenants(id) on delete cascade,
  page_path      text not null default '',
  terms_version  integer not null,
  consented_at   timestamptz not null,
  trial          boolean not null default false,
  started_at     timestamptz not null default now(),
  last_at        timestamptz not null default now()
);
create index if not exists site_chat_conversations_last on site_chat_conversations (tenant_id, last_at);

alter table site_chat_conversations enable row level security;
drop policy if exists tenant_isolation on site_chat_conversations;
create policy tenant_isolation on site_chat_conversations
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on site_chat_conversations to m2office_app;

create table if not exists site_chat_turns (
  id               text primary key,
  tenant_id        text not null references tenants(id) on delete cascade,
  conversation_id  text not null references site_chat_conversations(id) on delete cascade,
  seq              integer not null,
  question         text not null,
  answer           text not null,
  qa_ids           text[] not null default '{}',
  links            jsonb not null default '[]',
  answered         boolean not null,
  resolved         boolean,
  masked           boolean not null default false,
  trial            boolean not null default false,
  created_at       timestamptz not null default now(),
  unique (conversation_id, seq)
);
create index if not exists site_chat_turns_day on site_chat_turns (tenant_id, created_at);

alter table site_chat_turns enable row level security;
drop policy if exists tenant_isolation on site_chat_turns;
create policy tenant_isolation on site_chat_turns
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on site_chat_turns to m2office_app;

create or replace function m2o_site_chat_by_key(p_key text)
returns table (tenant_id text, status text, version integer, config jsonb, public_key text, ip_secret text,
  started_by text, started_at timestamptz, updated_at timestamptz)
language sql stable security definer set search_path = public as $$
  select tenant_id, status, version, config, public_key, ip_secret, started_by, started_at, updated_at
    from site_chat_settings where public_key = p_key
$$;
grant execute on function m2o_site_chat_by_key(text) to m2office_app;
