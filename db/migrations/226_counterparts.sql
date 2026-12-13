-- 知っている相手とメールの窓口の社外の人（仕様書 第53.5節・第54.5.3節、第 0.663.0 版）
--
-- counterparts: 会社と関わりのある社外の相手。会社の記録（名刺・販売の書類・返事をした問い合わせ・契約）から 1 日 1 回集める（Q-440）。
--   アドレスか会社のドメインで持つ。人が秘書に頼んで直したもの（corrected_by）は、集め直しで上書きしない。
-- mail_entrance_log: 社外の人のメールの記録（external）・問い合わせの ID・受け取りの連絡を送ったか（acked）を足す。
--
-- 巻き戻し: 前の版に戻しても動く（足した表と列は読まれない）。消すなら drop table counterparts;
--   alter table mail_entrance_log drop column external, drop column inquiry_id, drop column acked;

create table if not exists counterparts (
  tenant_id     text not null references tenants(id) on delete cascade,
  match         text not null check (match in ('address', 'domain')),
  value         text not null,
  name          text not null default '',
  company       text not null default '',
  relation      text not null check (relation in ('partner', 'customer', 'supplier', 'advisor', 'other')),
  sources       text[] not null default '{}',
  status        text not null default 'active' check (status in ('active', 'excluded')),
  corrected_by  text,
  updated_at    timestamptz not null default now(),
  primary key (tenant_id, match, value)
);

alter table counterparts enable row level security;
drop policy if exists tenant_isolation on counterparts;
create policy tenant_isolation on counterparts
  using (tenant_id = m2o_current_tenant())
  with check (tenant_id = m2o_current_tenant());
grant select, insert, update, delete on counterparts to m2office_app;

alter table mail_entrance_log add column if not exists external boolean not null default false;
alter table mail_entrance_log add column if not exists inquiry_id text;
alter table mail_entrance_log add column if not exists acked boolean not null default false;
create index if not exists mail_entrance_log_external_day on mail_entrance_log (tenant_id, extension_id, trigger_key, created_at) where external;
create index if not exists mail_entrance_log_ack on mail_entrance_log (tenant_id, reply_to, created_at) where acked;
