-- 料金と請求を取り除く（仕様書 第23.4節、ADR-0157。第 0.630.0 版）
--
-- すべて無償にしたので、移行 182 の前の版（第 0.525.0 版〜第 0.629.0 版）が作った課金の表・仕掛け・関数を消す。
-- 消す前に、申し込みの設定（受付・規約）と、申し込みで作った会社の記録（規約の同意・長く使われない会社の印）を、
-- 移行 182 の新しい表（ops.signup_settings・ops.signup_accounts）へ移す。
--
-- 移行のファイルは毎回すべて当て直される。前の表が無くなった後は、移すところも消すところも何もしない。
--
-- 巻き戻し: できない（請求の記録を消すため）。前の版に戻すときは、前の版の移行 182 を当て直せば、空の課金の表で動く。

do $$
begin
  -- 申し込みの設定を移す（前の表があるときだけ。1 度だけ）
  if to_regclass('ops.billing_settings') is not null then
    execute $sql$
      update ops.signup_settings n
         set signup_open = b.signup_open, terms_version = b.terms_version,
             terms_text = coalesce(b.terms_text, ''), updated_by = b.updated_by, updated_at = b.updated_at
        from ops.billing_settings b
       where n.id = 1 and b.id = 1
    $sql$;
  end if;
  -- 申し込みで作った会社の記録を移す（請求しないの会社も、申し込みで作ったものなので移す）
  if to_regclass('ops.billing_accounts') is not null then
    execute $sql$
      insert into ops.signup_accounts (tenant_id, terms_version, terms_accepted_at, terms_accepted_by, idle_notice_at, cancelled_at, created_at)
      select tenant_id, terms_version, terms_accepted_at, terms_accepted_by, idle_notice_at, cancelled_at, created_at
        from ops.billing_accounts
      on conflict (tenant_id) do nothing
    $sql$;
    -- 申し込みで作り、まだスターター（試用）のままの会社を稼働中にする（第23.3節。無償なので試用と稼働中を分けない）
    execute $sql$
      update tenants t set status = 'active'
        from ops.billing_accounts a
       where a.tenant_id = t.id and t.status = 'trial'
    $sql$;
  end if;
end $$;

-- 仕掛けを外す（利用者の人数を数える・1 人の制限・初めてのログインの記録）
drop trigger if exists billing_seats on users;
drop trigger if exists billing_starter_guard on users;
drop trigger if exists billing_first_login on sessions;

-- 関数を消す（引数の形に頼らず、名前で探して消す）
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where (n.nspname = 'public' and p.proname like 'm2o\_billing\_%')
        or (n.nspname = 'ops' and p.proname like 'billing\_%')
        or (n.nspname = 'ops' and p.proname in ('signup_card_take', 'signup_card_done', 'signup_charges_due', 'signup_charge_result'))
  loop
    execute format('drop function if exists %s cascade', f.sig);
  end loop;
end $$;

-- 表を消す
drop table if exists ops.billing_card_tickets;
drop table if exists ops.billing_events;
drop table if exists ops.billing_seat_adds;
drop table if exists ops.billing_invoices;
drop table if exists ops.billing_seat_peaks;
drop table if exists ops.billing_accounts;
drop table if exists ops.billing_settings;
drop sequence if exists ops.billing_invoice_seq;

-- 人数を数えるためだけに持っていた列
alter table users drop column if exists first_login_at;

-- 料金の知らせ（種類 billing）は、開く先の画面が無くなったので消す
delete from notifications where kind = 'billing';
