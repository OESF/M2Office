-- AI が動かす Google の読み書きを、会社ごとに MCP へ切り替えるための土台（仕様書 第14.3.6節、ADR-0199）
--
-- ① 会社の鍵の置き場に、AI のための OAuth クライアント（google_oauth_agent）と、窓口のアカウントの AI のための許可（inquiry_mailbox_agent）を足す
-- ② 会社の状態（rest・ready・mcp）。行が無ければ rest
-- ③ 利用者の、AI のための許可（今の user_google_connections は変えない）
-- ④ 答えを待っている Google の確かめの問い。答えて行い終えたら消す。7 日で消す
-- ⑤ MCP の回数（太平洋時間の日・製品ごと。道具の重みを掛けた数）。REST の回数（google_api_usage）とは分ける
-- ⑥ 期限の日（運営の設定に 1 つ）
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く（rest のままの会社では、足した表は読まれない）。
--   消すなら、足した 4 つの表・関数 m2o_google_mcp_deadline・ops.platform_settings の列 google_mcp_deadline を落とす。

alter table tenant_credentials drop constraint if exists tenant_credentials_kind_check;
alter table tenant_credentials add constraint tenant_credentials_kind_check
  check (kind in ('gemini', 'google_oauth', 'wordpress', 'inquiry_mailbox', 'line', 'places', 'web_review', 'google_chat_app', 'google_login_audit',
                  'google_oauth_agent', 'inquiry_mailbox_agent')) not valid;  -- 後で足した種類の行があっても止まらないよう、ここでは確かめない（最後の形は移行 307）

create table if not exists google_agent_links (
  tenant_id    text primary key references tenants(id) on delete cascade,
  state        text not null default 'rest' check (state in ('rest', 'ready', 'mcp')),
  -- 準備の確かめの結果（製品ごとに、道具の一覧を呼べたか）。中身は残さない
  checks       jsonb not null default '{}'::jsonb,
  checked_at   timestamptz,
  switched_by  text,
  switched_at  timestamptz,
  updated_at   timestamptz not null default now()
);

create table if not exists google_agent_grants (
  tenant_id          text not null references tenants(id) on delete cascade,
  user_id            text not null references users(id) on delete cascade,
  refresh_token_enc  text not null,
  google_email       text,
  scopes             text[] not null default '{}',
  connected_at       timestamptz not null default now(),
  checked_at         timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

create table if not exists google_agent_questions (
  id           text primary key,
  tenant_id    text not null references tenants(id) on delete cascade,
  -- 答えられる人（その Google アカウントの本人）
  user_id      text not null references users(id) on delete cascade,
  run_id       text not null references runs(id) on delete cascade,
  approval_id  text not null references approvals(id) on delete cascade,
  -- どの操作の続きか（段の記録の番号と、その中の何番目か）
  call_key     text not null,
  product      text not null,
  tool         text not null,
  -- Google の文（本人にそのまま見せる）と、選べる答え
  title        text not null,
  message      text not null,
  choices      jsonb not null,
  -- 続きのしるしと、同じ操作の中で済ませた呼び出しの結果（暗号化）
  state_enc    text not null,
  choice       text,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null
);
create unique index if not exists google_agent_questions_approval_idx on google_agent_questions (tenant_id, approval_id);
create index if not exists google_agent_questions_call_idx on google_agent_questions (tenant_id, run_id, call_key);

create table if not exists google_mcp_usage (
  tenant_id  text not null references tenants(id) on delete cascade,
  -- 太平洋時間の日（Google の 1 日の区切り）
  day        date not null,
  product    text not null,
  units      bigint not null default 0,
  primary key (tenant_id, day, product)
);

do $$
declare t text;
begin
  foreach t in array array['google_agent_links', 'google_agent_grants', 'google_agent_questions', 'google_mcp_usage'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;

-- 期限の日。この日からは REST に戻せず、準備がそろっていない会社の、AI が動かす Google の読み書きは止まる
alter table ops.platform_settings add column if not exists google_mcp_deadline date not null default '2027-02-01';

create or replace function m2o_google_mcp_deadline()
  returns text
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select to_char(google_mcp_deadline, 'YYYY-MM-DD') from ops.platform_settings where id = 1;
$$;
revoke all on function m2o_google_mcp_deadline() from public;
grant execute on function m2o_google_mcp_deadline() to m2office_app;
