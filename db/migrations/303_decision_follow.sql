-- 意思決定支援の、決めたことの記録・確かめること・振り返り・前の判断（仕様書 第43.20.4節〜第43.20.7節）。
--
-- decision_outcomes: 決めたこと。変えたら行を足し、いちばん新しい行が今の判断。
-- decision_checks: 確かめること（1 つの判断に 5 つまで）。source は読む数字の名前か 'ask'（人に聞く）。
-- decision_check_values: 読んだ値。value が null なら「取得できなかった」で、missing に理由。同じ月・同じ日の値は 1 行。
-- decision_lookbacks: 振り返り。briefed_at は朝のブリーフに出した日時。
-- decision_sessions: 振り返りの進み（follow_state）と振り返る日（look_on）、もとにした前の相談（from_id）、作ったプロジェクト（project_id）。
-- decision_materials.kind: 「前の判断」（previous）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。前の版は「前の判断」の材料の名前を出せないが、中身は残る。

alter table decision_sessions add column if not exists follow_state text not null default 'none' check (follow_state in ('none', 'making', 'watching', 'dropped', 'later', 'done', 'stopped'));
alter table decision_sessions add column if not exists look_on date;
alter table decision_sessions add column if not exists follow_fix text not null default '';
alter table decision_sessions add column if not exists follow_problem text not null default '';
alter table decision_sessions add column if not exists look_delayed text not null default '';
alter table decision_sessions add column if not exists asked_at timestamptz;
alter table decision_sessions add column if not exists watched_at timestamptz;
alter table decision_sessions add column if not exists follow_tried_at timestamptz;
alter table decision_sessions add column if not exists follow_tries integer not null default 0;
alter table decision_sessions add column if not exists nudged_at timestamptz;
alter table decision_sessions add column if not exists from_id text;
alter table decision_sessions add column if not exists project_id text;
create index if not exists decision_sessions_follow on decision_sessions (tenant_id, follow_state) where follow_state in ('making', 'watching', 'dropped', 'later');

create table if not exists decision_outcomes (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  session_id  text not null references decision_sessions(id) on delete cascade,
  choice      text not null check (choice in ('go', 'conditional', 'drop', 'later')),
  note        text not null default '',
  until       date,
  created_by  text not null,
  created_at  timestamptz not null default now()
);
create index if not exists decision_outcomes_session on decision_outcomes (session_id, created_at desc);

create table if not exists decision_checks (
  id               text primary key,
  tenant_id        text not null references tenants(id) on delete cascade,
  session_id       text not null references decision_sessions(id) on delete cascade,
  sort             integer not null default 0,
  what             text not null,
  source           text not null,
  param            text not null default '',
  param_name       text not null default '',
  unit             text not null default '',
  baseline         double precision,
  baseline_period  text not null default '',
  baseline_missing text not null default '',
  stop_when        text check (stop_when in ('below', 'above')),
  stop_value       double precision,
  stop_months      integer not null default 1 check (stop_months between 1 and 12),
  stop_text        text not null default '',
  due              date not null,
  crossed          boolean not null default false,
  crossed_at       timestamptz,
  briefed_at       timestamptz,
  question         text not null default '',
  answer           text,
  created_at       timestamptz not null default now()
);
create index if not exists decision_checks_session on decision_checks (session_id, sort);

create table if not exists decision_check_values (
  tenant_id   text not null references tenants(id) on delete cascade,
  check_id    text not null references decision_checks(id) on delete cascade,
  period      text not null,
  value       double precision,
  missing     text not null default '',
  crossed     boolean not null default false,
  read_at     timestamptz not null default now(),
  primary key (check_id, period)
);

create table if not exists decision_lookbacks (
  id          text primary key,
  tenant_id   text not null references tenants(id) on delete cascade,
  session_id  text not null references decision_sessions(id) on delete cascade,
  day         date not null,
  kind        text not null check (kind in ('result', 'premise')),
  gist        text not null default '',
  figures     jsonb not null default '[]',
  sections    jsonb not null default '[]',
  changed     boolean not null default true,
  briefed_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists decision_lookbacks_session on decision_lookbacks (session_id, created_at desc);

alter table decision_materials drop constraint if exists decision_materials_kind_check;
alter table decision_materials add constraint decision_materials_kind_check check (kind in ('attachment', 'company', 'knowledge', 'data', 'drive', 'human', 'books', 'sales', 'previous')) not valid;  -- 後で足した種類（統計・ページ）の行があっても止まらないよう、ここでは確かめない（最後の形は移行 305）

do $$
declare t text;
begin
  foreach t in array array['decision_outcomes', 'decision_checks', 'decision_check_values', 'decision_lookbacks'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format('create policy tenant_isolation on %I using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant())', t);
    execute format('grant select, insert, update, delete on %I to m2office_app', t);
  end loop;
end $$;
