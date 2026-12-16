-- クルーをコミュニティに出す（仕様書 第54.7.3節、第 0.698.0 版、Q-498、ADR-0168）
--
-- 会社の「ひな形として出す」（移行 219）を「コミュニティに出す」にまとめる。届いたものは運営の受け付け（マスター管理画面「出されたクルー」）に並び、
-- 運営管理者がコミュニティか公式のひな形かを決める。あわせて次を足す。
--   ・作った人の名前（承認の画面で入れたもの。空なら「M2Office の利用者」）と、AI の点検の結果（運営に見せる）
--   ・載せたあとの取り下げの頼み（kind = 'withdraw'）
--   ・ロールのファイルが ROLE.md になったのに、受け付けと数の関数が SKILL.md だけを見ていたのを直す（どちらも読む）
-- 出した会社の名前は、いまのとおり運営の画面に出さない（第23.6節）。
--
-- 関数は移行 219 と別の名前で作る（移行は毎回すべてを流し直すので、同じ名前で戻り値の形を変えると 219 が失敗するため）。
-- 219 の関数は前の版のために残す（新しい版は使わない）。数の 2 つの関数は、形が同じなので作り直す。
--
-- 巻き戻し: 前の版に戻しても動く（足した列と新しい関数は使われない）。消すなら
--   drop function if exists m2o_submit_crew(text, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, text);
--   drop function if exists m2o_request_crew_withdrawal(text, text, text, text);
--   drop function if exists ops.list_crew_submissions(); drop function if exists ops.get_crew_submission(text);
--   drop function if exists ops.decide_crew_submission(text, text, text, text, text, text);
--   と、足した列を alter table ... drop column で消す。

alter table extension_share_drafts add column if not exists review jsonb not null default '[]'::jsonb;
alter table extension_share_drafts add column if not exists own_work boolean not null default false;

alter table ops.extension_templates add column if not exists extension_id text;
alter table ops.extension_templates add column if not exists author text;
alter table ops.extension_templates add column if not exists review jsonb not null default '[]'::jsonb;
-- submit（出したもの）・withdraw（載せたものの取り下げの頼み）
alter table ops.extension_templates add column if not exists kind text not null default 'submit';
-- 受けたときの置き場（community・template）と、置いた名前（リポジトリのフォルダの名前）
alter table ops.extension_templates add column if not exists destination text;
alter table ops.extension_templates add column if not exists published_name text;
do $$ begin
  alter table ops.extension_templates add constraint extension_templates_kind_check check (kind in ('submit', 'withdraw'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table ops.extension_templates add constraint extension_templates_destination_check check (destination is null or destination in ('community', 'template'));
exception when duplicate_object then null; end $$;

-- 会社の側: 承認した出す形を受け付けに置く
create or replace function m2o_submit_crew(
  p_tenant text, p_extension text, p_name text, p_title text, p_summary text, p_files jsonb, p_removed jsonb, p_changed jsonb,
  p_review jsonb, p_author text, p_by text
) returns text
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v_id text := gen_random_uuid()::text;
begin
  if p_tenant is null or p_tenant <> m2o_current_tenant() then raise exception 'tenant_mismatch'; end if;
  if coalesce(btrim(p_name), '') = '' or p_name !~ '^[a-z0-9][a-z0-9-]{0,62}$' then raise exception 'invalid_name'; end if;
  if jsonb_typeof(p_files) <> 'object' or not (p_files ? 'ROLE.md' or p_files ? 'SKILL.md') then raise exception 'invalid_files'; end if;
  -- 大きさ（ファイルの取り込みと同じ 5 MB を base64 にした大きさまで）と、1 社が確かめ待ちに置ける数
  if octet_length(p_files::text) > 7 * 1024 * 1024 then raise exception 'too_large'; end if;
  if (select count(*) from ops.extension_templates where tenant_id = p_tenant and state = 'pending') >= 20 then raise exception 'too_many'; end if;
  insert into ops.extension_templates (id, tenant_id, extension_id, name, title, summary, files, removed, changed, review, author, submitted_by)
    values (v_id, p_tenant, p_extension, p_name, left(p_title, 200), left(coalesce(p_summary, ''), 2000), p_files,
            coalesce(p_removed, '[]'::jsonb), coalesce(p_changed, '[]'::jsonb), coalesce(p_review, '[]'::jsonb),
            left(nullif(btrim(coalesce(p_author, '')), ''), 60), p_by);
  return v_id;
end;
$$;
revoke all on function m2o_submit_crew(text, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, text) from public;
grant execute on function m2o_submit_crew(text, text, text, text, text, jsonb, jsonb, jsonb, jsonb, text, text) to m2office_app;

-- 会社の側: コミュニティに載せたものの取り下げを頼む。載せたものが無ければ not_published、頼み済みなら already_requested
create or replace function m2o_request_crew_withdrawal(p_tenant text, p_extension text, p_reason text, p_by text)
  returns text
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v ops.extension_templates%rowtype;
  v_id text := gen_random_uuid()::text;
begin
  if p_tenant is null or p_tenant <> m2o_current_tenant() then raise exception 'tenant_mismatch'; end if;
  select * into v from ops.extension_templates
   where tenant_id = p_tenant and extension_id = p_extension and kind = 'submit' and state = 'accepted' and destination = 'community'
   order by decided_at desc limit 1;
  if v.id is null then raise exception 'not_published'; end if;
  if exists (select 1 from ops.extension_templates where tenant_id = p_tenant and kind = 'withdraw' and state = 'pending' and published_name = v.published_name) then
    raise exception 'already_requested';
  end if;
  insert into ops.extension_templates (id, tenant_id, extension_id, name, title, summary, files, kind, published_name, submitted_by)
    values (v_id, p_tenant, p_extension, v.name, v.title, left(coalesce(btrim(p_reason), ''), 2000), '{}'::jsonb, 'withdraw', v.published_name, p_by);
  return v_id;
end;
$$;
revoke all on function m2o_request_crew_withdrawal(text, text, text, text) from public;
grant execute on function m2o_request_crew_withdrawal(text, text, text, text) to m2office_app;

-- 運営の側: 受け付けの一覧（会社の名前は返さない）。決めてから 30 日を過ぎたものは、ここで消す（載せたものの記録は取り下げのために残す）
create or replace function ops.list_crew_submissions()
  returns table (id text, name text, title text, summary text, removed jsonb, changed jsonb, files text[], submitted_at timestamptz,
                 state text, reason text, decided_by text, decided_at timestamptz,
                 kind text, author text, review jsonb, destination text, published_name text)
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
begin
  delete from ops.extension_templates t
   where t.state <> 'pending' and t.decided_at < now() - interval '30 days'
     and not (t.kind = 'submit' and t.state = 'accepted' and t.destination = 'community');
  -- 載せたものは、中身を消して記録だけを残す
  update ops.extension_templates t set files = jsonb_build_object('ROLE.md', '')
   where t.kind = 'submit' and t.state = 'accepted' and t.destination = 'community' and t.decided_at < now() - interval '30 days'
     and t.files <> jsonb_build_object('ROLE.md', '');
  return query
    select t.id, t.name, t.title, t.summary, t.removed, t.changed, array(select jsonb_object_keys(t.files) order by 1), t.submitted_at,
           t.state, t.reason, t.decided_by, t.decided_at, t.kind, t.author, t.review, t.destination, t.published_name
      from ops.extension_templates t
     where not (t.state <> 'pending' and t.decided_at < now() - interval '30 days')
     order by (t.state = 'pending') desc, t.submitted_at desc
     limit 200;
end;
$$;

-- 運営の側: 1 件の中身（ファイル）。確かめて、載せる形にするために読む
create or replace function ops.get_crew_submission(p_id text)
  returns table (id text, name text, title text, summary text, files jsonb, removed jsonb, changed jsonb, submitted_at timestamptz, state text, reason text,
                 kind text, author text, review jsonb, destination text, published_name text)
  language sql stable security definer set search_path = pg_catalog, public, ops as $$
  select t.id, t.name, t.title, t.summary, t.files, t.removed, t.changed, t.submitted_at, t.state, t.reason,
         t.kind, t.author, t.review, t.destination, t.published_name
    from ops.extension_templates t where t.id = p_id;
$$;

-- 運営の側: 受ける・断る。出した会社の管理者に知らせ、会社の監査ログに残す（断るときは理由が要る）。
-- 出したもの（submit）を受けるときは、置き場（community・template）が要る。置いた名前を省けば、届いた名前にする
create or replace function ops.decide_crew_submission(p_id text, p_decision text, p_reason text, p_operator text, p_destination text, p_name text)
  returns void
  language plpgsql security definer set search_path = pg_catalog, public, ops as $$
declare
  v ops.extension_templates%rowtype;
  v_name text;
  v_title text;
  v_body text;
begin
  if p_decision not in ('accepted', 'rejected') then raise exception 'invalid_decision'; end if;
  if p_decision = 'rejected' and coalesce(btrim(p_reason), '') = '' then raise exception 'reason_required'; end if;
  select * into v from ops.extension_templates where id = p_id for update;
  if v.id is null then raise exception 'not_found'; end if;
  if v.state <> 'pending' then raise exception 'already_decided'; end if;
  if v.kind = 'submit' and p_decision = 'accepted' and coalesce(p_destination, '') not in ('community', 'template') then raise exception 'destination_required'; end if;
  v_name := coalesce(nullif(btrim(coalesce(p_name, '')), ''), v.published_name, v.name);
  if v.kind = 'submit' and p_decision = 'accepted' and v_name !~ '^[a-z0-9][a-z0-9-]{0,62}$' then raise exception 'invalid_name'; end if;
  update ops.extension_templates
     set state = p_decision, reason = nullif(btrim(coalesce(p_reason, '')), ''), decided_by = p_operator, decided_at = now(),
         destination = case when v.kind = 'submit' and p_decision = 'accepted' then p_destination else destination end,
         published_name = case when v.kind = 'submit' and p_decision = 'accepted' then v_name else published_name end
   where id = p_id;
  if v.kind = 'withdraw' then
    v_title := case when p_decision = 'accepted' then 'クルー「' || v.title || '」をコミュニティから下げました' else 'クルー「' || v.title || '」の取り下げは行いませんでした' end;
    v_body := case when p_decision = 'accepted'
      then 'コミュニティの目録から下げました。入れている会社では使えなくなり、管理者に理由が届きます。会社のクルーは変わりません。'
      else '理由: ' || btrim(p_reason) || E'\n\n会社のクルーは変わりません。' end;
  elsif p_decision = 'accepted' then
    v_title := 'クルー「' || v.title || '」を受け付けました';
    v_body := case when p_destination = 'community'
      then 'コミュニティのリポジトリに「' || v_name || '」として載せます。ほかの会社の管理者が、クルーの「追加」のコミュニティから入れられるようになります。会社のクルーは変わりません。'
      else '公式のひな形にして、次の版でほかの会社にも配ります。会社のクルーは変わりません。' end;
  else
    v_title := 'クルー「' || v.title || '」は受け付けませんでした';
    v_body := '理由: ' || btrim(p_reason) || E'\n\n会社のクルーは変わりません。直して出し直すこともできます。';
  end if;
  perform ops._tenant_notice(
    v.tenant_id,
    case when v.kind = 'withdraw' then 'extension.withdraw_' || p_decision
         when p_decision = 'accepted' then 'extension.template_accepted' else 'extension.template_rejected' end,
    'ops:' || p_operator, v_title, v_body,
    jsonb_build_object('submission', v.id, 'name', v_name, 'decision', p_decision, 'kind', v.kind, 'destination', p_destination)
  );
end;
$$;

-- 会社をまたいだ数（Q-417）。ロールが ROLE.md のクルーも数える（SKILL.md は前の形）
create or replace function ops.extension_template_stats()
  returns table (template_id text, copied_tenants integer, matured_tenants integer, retained_tenants integer, tidied integer)
  language sql stable security definer set search_path = pg_catalog, public as $$
  with copies as (
    select p.tenant_id, p.extension_id,
           substring(convert_from(decode(coalesce(p.files ->> 'ROLE.md', p.files ->> 'SKILL.md'), 'base64'), 'UTF8') from 'm2office-copied-from:\s*"?(template\.[a-z0-9-]+)@') as template_id
      from tenant_extension_packages p
     where p.files ? 'ROLE.md' or p.files ? 'SKILL.md'
  ), firsts as (
    select c.tenant_id, c.extension_id, c.template_id,
           coalesce((select min(v.saved_at) from tenant_extension_versions v where v.tenant_id = c.tenant_id and v.extension_id = c.extension_id), now()) as copied_at
      from copies c where c.template_id is not null
  )
  select f.template_id,
         count(distinct f.tenant_id)::integer,
         count(distinct f.tenant_id) filter (where f.copied_at <= now() - interval '30 days')::integer,
         count(distinct f.tenant_id) filter (where f.copied_at <= now() - interval '30 days' and exists (
           select 1 from extension_use_days u
            where u.tenant_id = f.tenant_id and u.extension_id = f.extension_id and u.day >= (f.copied_at + interval '30 days')::date))::integer,
         count(*) filter (where exists (select 1 from extension_tidied t where t.tenant_id = f.tenant_id and t.extension_id = f.extension_id))::integer
    from firsts f
   group by f.template_id
   order by 2 desc, 1;
$$;

create or replace function ops.extension_build_stats()
  returns table (built integer, from_template integer, settled integer, tenants integer)
  language sql stable security definer set search_path = pg_catalog, public as $$
  with skills as (
    select p.tenant_id, p.extension_id, convert_from(decode(coalesce(p.files ->> 'ROLE.md', p.files ->> 'SKILL.md'), 'base64'), 'UTF8') as text
      from tenant_extension_packages p
     where p.files ? 'ROLE.md' or p.files ? 'SKILL.md'
  ), built as (
    select s.tenant_id, s.extension_id, s.text ~ 'm2office-copied-from:\s*"?template\.' as from_template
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

revoke all on function ops.list_crew_submissions() from public;
revoke all on function ops.get_crew_submission(text) from public;
revoke all on function ops.decide_crew_submission(text, text, text, text, text, text) from public;
revoke all on function ops.extension_template_stats() from public;
revoke all on function ops.extension_build_stats() from public;
grant execute on function ops.list_crew_submissions() to m2office_ops;
grant execute on function ops.get_crew_submission(text) to m2office_ops;
grant execute on function ops.decide_crew_submission(text, text, text, text, text, text) to m2office_ops;
grant execute on function ops.extension_template_stats() to m2office_ops;
grant execute on function ops.extension_build_stats() to m2office_ops;
