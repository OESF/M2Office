-- 宣言で作る拡張機能の M4-1（仕様書 第50.19.10節、ADR-0154、Q-416・Q-417。第 0.627.0 版）
--
-- 会社が出すひな形（クラウド版だけ）:
--   1. AI が会社の情報を除いた「出す形」を、会社の中の下書き（extension_share_drafts。7 日で消える）に置く
--   2. 管理者が中身と除いたものを見て承認したときだけ、決めた関数 m2o_submit_extension_template で運営の受け付け（ops.extension_templates）に置く。
--      会社の API は受け付けに置くだけで、受け付けを読めない
--   3. 運営は決めた関数（ops.*）で受け付けを読み、受けるか断るかを決める。決めたら出した会社の管理者に知らせる。決めてから 30 日で消す
-- 会社をまたいだ数（Q-417）: ひな形ごとと全体の数だけを、会社の名前を付けずに返す（ops.extension_template_stats・ops.extension_build_stats）。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と関数は読まれない）。消すなら
--   drop function if exists m2o_submit_extension_template(text, text, text, text, jsonb, jsonb, jsonb, text);
--   drop function if exists ops.list_extension_templates(); drop function if exists ops.get_extension_template(text);
--   drop function if exists ops.decide_extension_template(text, text, text, text);
--   drop function if exists ops.extension_template_stats(); drop function if exists ops.extension_build_stats();
--   drop table ops.extension_templates; drop table extension_share_drafts;

-- 出す形の下書き（会社の中。管理者が承認するまで送らない）
create table if not exists extension_share_drafts (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  extension_id  text not null,
  -- 出す形の名前（template.{name} の name）と見出し・説明
  name          text not null,
  title         text not null,
  summary       text not null default '',
  -- 出す形のファイル（パス → base64）
  files         jsonb not null,
  -- AI が除いたもの・直したもの（管理者に見せる）
  removed       jsonb not null default '[]'::jsonb,
  changed       jsonb not null default '[]'::jsonb,
  created_by    text not null,
  created_at    timestamptz not null default now()
);
create index if not exists extension_share_drafts_tenant_idx on extension_share_drafts (tenant_id, created_at);

alter table extension_share_drafts enable row level security;
drop policy if exists tenant_isolation on extension_share_drafts;
create policy tenant_isolation on extension_share_drafts using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on extension_share_drafts to m2office_app;

-- 運営の受け付け（第23.8.2節「ひな形」）。出した会社の ID は、断ったときの知らせにだけ使い、運営の画面には出さない
create table if not exists ops.extension_templates (
  id            text primary key,
  tenant_id     text not null references tenants(id) on delete cascade,
  name          text not null,
  title         text not null,
  summary       text not null default '',
  files         jsonb not null,
  removed       jsonb not null default '[]'::jsonb,
  changed       jsonb not null default '[]'::jsonb,
  submitted_by  text not null,
  submitted_at  timestamptz not null default now(),
  -- pending（確かめ待ち）・accepted（受けた）・rejected（断った）
  state         text not null default 'pending' check (state in ('pending', 'accepted', 'rejected')),
  reason        text,
  decided_by    text,
  decided_at    timestamptz
);
create index if not exists extension_templates_state_idx on ops.extension_templates (state, submitted_at desc);

-- 会社の側: 承認した出す形を受け付けに置く。呼べるのは、その会社に決めた取引の中だけ（行単位の制限と同じ会社）
create or replace function m2o_submit_extension_template(
  p_tenant text, p_name text, p_title text, p_summary text, p_files jsonb, p_removed jsonb, p_changed jsonb, p_by text
) returns text
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v_id text := gen_random_uuid()::text;
begin
  if p_tenant is null or p_tenant <> m2o_current_tenant() then raise exception 'tenant_mismatch'; end if;
  if coalesce(btrim(p_name), '') = '' or p_name !~ '^[a-z0-9][a-z0-9-]{0,62}$' then raise exception 'invalid_name'; end if;
  if jsonb_typeof(p_files) <> 'object' or not (p_files ? 'SKILL.md') then raise exception 'invalid_files'; end if;
  -- 大きさ（ファイルの取り込みと同じ 5 MB を base64 にした大きさまで）と、1 社が確かめ待ちに置ける数
  if octet_length(p_files::text) > 7 * 1024 * 1024 then raise exception 'too_large'; end if;
  if (select count(*) from ops.extension_templates where tenant_id = p_tenant and state = 'pending') >= 20 then raise exception 'too_many'; end if;
  insert into ops.extension_templates (id, tenant_id, name, title, summary, files, removed, changed, submitted_by)
    values (v_id, p_tenant, p_name, left(p_title, 200), left(coalesce(p_summary, ''), 2000), p_files,
            coalesce(p_removed, '[]'::jsonb), coalesce(p_changed, '[]'::jsonb), p_by);
  return v_id;
end;
$$;
revoke all on function m2o_submit_extension_template(text, text, text, text, jsonb, jsonb, jsonb, text) from public;
grant execute on function m2o_submit_extension_template(text, text, text, text, jsonb, jsonb, jsonb, text) to m2office_app;

-- 運営の側: 受け付けの一覧（会社の名前は返さない）。決めてから 30 日を過ぎたものは、ここで消す
create or replace function ops.list_extension_templates()
  returns table (id text, name text, title text, summary text, removed jsonb, changed jsonb, files text[], submitted_at timestamptz,
                 state text, reason text, decided_by text, decided_at timestamptz)
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
begin
  delete from ops.extension_templates t where t.state <> 'pending' and t.decided_at < now() - interval '30 days';
  return query
    select t.id, t.name, t.title, t.summary, t.removed, t.changed, array(select jsonb_object_keys(t.files) order by 1), t.submitted_at,
           t.state, t.reason, t.decided_by, t.decided_at
      from ops.extension_templates t
     order by (t.state = 'pending') desc, t.submitted_at desc
     limit 200;
end;
$$;

-- 運営の側: 1 件の中身（ファイル）。確かめて、受けるならリポジトリに置くために読む
create or replace function ops.get_extension_template(p_id text)
  returns table (id text, name text, title text, summary text, files jsonb, removed jsonb, changed jsonb, submitted_at timestamptz, state text, reason text)
  language sql stable security definer set search_path = pg_catalog, public, ops as $$
  select t.id, t.name, t.title, t.summary, t.files, t.removed, t.changed, t.submitted_at, t.state, t.reason
    from ops.extension_templates t where t.id = p_id;
$$;

-- 運営の側: 受ける・断る。出した会社の管理者に知らせ、会社の監査ログに残す（断るときは理由が要る）
create or replace function ops.decide_extension_template(p_id text, p_decision text, p_reason text, p_operator text)
  returns void
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v ops.extension_templates%rowtype;
begin
  if p_decision not in ('accepted', 'rejected') then raise exception 'invalid_decision'; end if;
  if p_decision = 'rejected' and coalesce(btrim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  select * into v from ops.extension_templates where id = p_id for update;
  if v.id is null then raise exception 'not_found'; end if;
  if v.state <> 'pending' then raise exception 'already_decided'; end if;
  update ops.extension_templates
     set state = p_decision, reason = nullif(btrim(coalesce(p_reason, '')), ''), decided_by = p_operator, decided_at = now()
   where id = p_id;
  perform ops._tenant_notice(
    v.tenant_id,
    case when p_decision = 'accepted' then 'extension.template_accepted' else 'extension.template_rejected' end,
    'ops:' || p_operator,
    case when p_decision = 'accepted'
      then 'ひな形「' || v.title || '」を受け付けました'
      else 'ひな形「' || v.title || '」は受け付けませんでした' end,
    case when p_decision = 'accepted'
      then '出していただいたひな形を、公式の配布元に置き、次の版でほかの会社にも配ります。会社の拡張機能は変わりません。'
      else '理由: ' || btrim(p_reason) || E'\n\n会社の拡張機能は変わりません。直して出し直すこともできます。' end,
    jsonb_build_object('submission', v.id, 'name', v.name, 'decision', p_decision)
  );
end;
$$;

-- 会社をまたいだ数（Q-417）: ひな形ごと。写した会社の数・30 日後も使っている会社の数・片付けられた数。会社の名前は返さない
create or replace function ops.extension_template_stats()
  returns table (template_id text, copied_tenants integer, matured_tenants integer, retained_tenants integer, tidied integer)
  language sql stable security definer set search_path = pg_catalog, public as $$
  with copies as (
    select p.tenant_id, p.extension_id,
           substring(convert_from(decode(p.files ->> 'SKILL.md', 'base64'), 'UTF8') from 'm2office-copied-from:\s*"?(template\.[a-z0-9-]+)@') as template_id
      from tenant_extension_packages p
     where p.files ? 'SKILL.md'
  ), firsts as (
    select c.tenant_id, c.extension_id, c.template_id,
           coalesce((select min(v.saved_at) from tenant_extension_versions v where v.tenant_id = c.tenant_id and v.extension_id = c.extension_id), now()) as copied_at
      from copies c where c.template_id is not null
  )
  select f.template_id,
         count(distinct f.tenant_id)::integer,
         -- 写してから 30 日たった会社
         count(distinct f.tenant_id) filter (where f.copied_at <= now() - interval '30 days')::integer,
         -- そのうち、30 日を過ぎてからも使った会社（定着）
         count(distinct f.tenant_id) filter (where f.copied_at <= now() - interval '30 days' and exists (
           select 1 from extension_use_days u
            where u.tenant_id = f.tenant_id and u.extension_id = f.extension_id and u.day >= (f.copied_at + interval '30 days')::date))::integer,
         count(*) filter (where exists (select 1 from extension_tidied t where t.tenant_id = f.tenant_id and t.extension_id = f.extension_id))::integer
    from firsts f
   group by f.template_id
   order by 2 desc, 1;
$$;

-- 会社をまたいだ数（Q-417）: 全体。AI が作った拡張機能の数・ひな形から作った数・定着した数（3 つ以上の週に使ったもの。第50.19.6節）
create or replace function ops.extension_build_stats()
  returns table (built integer, from_template integer, settled integer, tenants integer)
  language sql stable security definer set search_path = pg_catalog, public as $$
  with skills as (
    select p.tenant_id, p.extension_id, convert_from(decode(p.files ->> 'SKILL.md', 'base64'), 'UTF8') as text
      from tenant_extension_packages p
     where p.files ? 'SKILL.md'
  ), built as (
    select s.tenant_id, s.extension_id, s.text ~ 'm2office-copied-from:\s*"?template\.' as from_template
      -- 印（m2office-built）か、印より前の版で作ったものの本文の決まった一文（builder の isBuiltExtension と同じ見分け）
      from skills s where s.text ~ 'm2office-built:\s*"?true' or strpos(s.text, '- 数や中身を覚えて答えない。その場で表を探して答える') > 0
  )
  select count(*)::integer,
         count(*) filter (where b.from_template)::integer,
         count(*) filter (where (
           select count(distinct date_trunc('week', u.day)) from extension_use_days u
            where u.tenant_id = b.tenant_id and u.extension_id = b.extension_id) >= 3)::integer,
         count(distinct b.tenant_id)::integer
    from built b;
$$;

revoke all on function ops.list_extension_templates() from public;
revoke all on function ops.get_extension_template(text) from public;
revoke all on function ops.decide_extension_template(text, text, text, text) from public;
revoke all on function ops.extension_template_stats() from public;
revoke all on function ops.extension_build_stats() from public;
grant execute on function ops.list_extension_templates() to m2office_ops;
grant execute on function ops.get_extension_template(text) to m2office_ops;
grant execute on function ops.decide_extension_template(text, text, text, text) to m2office_ops;
grant execute on function ops.extension_template_stats() to m2office_ops;
grant execute on function ops.extension_build_stats() to m2office_ops;
