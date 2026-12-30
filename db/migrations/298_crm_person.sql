-- 顧客管理の段 2 の順 4（仕様書 第60.18.10節・第60.18.18節、ADR-0229）。
--
-- crm_forgotten: 本人の求めか、残す期間の後に削除した記録の、元の ID だけの覚え。残した書類（見積書・受注・契約など）や議事録を
--   次に束ね直したときに、同じ出来事をもう一度付けないために使う。名前・用件は持たない。
-- crm_months.expired_notified_at: 5 年たったお客様を、その月に管理者へ知らせた日時（月に 1 回にするため）。
-- m2o_private_contact_holders: 「自分だけ」の名刺に同じ人がいる利用者。中身は返さず、持ち主と連絡先の ID だけを返す
--   （その持ち主に削除を頼む知らせを送るため。管理者の画面には出さない）。
-- m2o_purge_bare_contacts: 名刺の無い連絡先（問い合わせから作ったもの）も、ごみ箱に 30 日で消す。
--
-- 巻き戻し: 足すだけなので、前の版に戻しても動く。ただし前の版は crm_forgotten を読まないので、
--   削除した人の書類が残っていれば、その出来事がもう一度付く。
--   消すなら drop table crm_forgotten; alter table crm_months drop column expired_notified_at;
--   drop function m2o_private_contact_holders(text, text[], text, text); drop function m2o_purge_bare_contacts();

create table if not exists crm_forgotten (
  tenant_id   text not null references tenants(id) on delete cascade,
  source      text not null check (char_length(source) <= 40),
  source_id   text not null check (char_length(source_id) <= 300),
  at          timestamptz not null default now(),
  primary key (tenant_id, source, source_id)
);
alter table crm_forgotten enable row level security;
drop policy if exists tenant_isolation on crm_forgotten;
create policy tenant_isolation on crm_forgotten using (tenant_id = m2o_current_tenant()) with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on crm_forgotten to m2office_app;

alter table crm_months add column if not exists expired_notified_at timestamptz;

create or replace function m2o_private_contact_holders(p_tenant text, p_emails text[], p_name text, p_company text)
  returns table (owner_user_id text, contact_id text)
  language sql stable security definer set search_path = public as $$
  select k.owner_user_id, k.id
    from contacts k
    join users u on u.id = k.owner_user_id and u.tenant_id = k.tenant_id and u.status = 'active'
   where p_tenant = m2o_current_tenant() and k.tenant_id = p_tenant and k.scope = 'personal' and k.status = 'active'
     and (exists (select 1 from unnest(k.emails) e where lower(e) = any(p_emails))
          or (p_name <> '' and p_company <> ''
              and regexp_replace(k.name, '[[:space:]　]', '', 'g') = regexp_replace(p_name, '[[:space:]　]', '', 'g') and k.company = p_company))
$$;
revoke all on function m2o_private_contact_holders(text, text[], text, text) from public;
grant execute on function m2o_private_contact_holders(text, text[], text, text) to m2office_app;

create or replace function m2o_purge_bare_contacts() returns table (tenant_id text)
  language sql security definer set search_path = public as $$
  delete from contacts k
   where k.status = 'trash' and k.trashed_at < now() - interval '30 days'
     and not exists (select 1 from contact_cards c where c.contact_id = k.id)
  returning k.tenant_id
$$;
revoke all on function m2o_purge_bare_contacts() from public;
grant execute on function m2o_purge_bare_contacts() to m2office_app;
