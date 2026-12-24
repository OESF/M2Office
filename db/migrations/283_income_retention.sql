-- 残す期間を過ぎた確定申告の答えを消す（仕様書 第61.13節、ADR-0208）。
--
-- m2o_income_kept_until: その年の答えを残す、最後の日。申告の期限（翌年 3 月 15 日）から 7 年が過ぎた 3 月の終わりまで。
--   遅れて出した年は、出した日から 7 年後まで（還付の申告は、税務署が直せる期間を出した日から数えるため）。
--   同じ計算が packages/core/src/accounting/returns/income-keep.ts にある（食い違えばテストが落ちる）。
-- m2o_purge_income: いまの会社の、期間を過ぎた行だけを消す。
--   **アプリには削除の権限を渡さない。日付も受け取らず、データベースの時計で決める**（プログラムの誤りで、残すべき年を消さないため）。
--   行ごとの決まりでは前の事業主の行がアプリから見えないので、持ち主の権限で動かす。会社の ID で必ず絞る（不変則 I-2）。
--
-- 巻き戻し: 前の版に戻しても動く（呼ばれなくなるだけ）。消すなら drop function m2o_purge_income(); drop function m2o_income_kept_until(integer, text);
--   **消えた行は戻らない**（バックアップからだけ戻せる）。

create or replace function m2o_income_kept_until(p_year integer, p_filed_on text)
  returns date
  language sql immutable set search_path = pg_catalog as $$
  select greatest(make_date(p_year + 8, 3, 31), case when p_filed_on ~ '^\d{4}-\d{2}-\d{2}$' then (p_filed_on::date + interval '7 years')::date end);
$$;

create or replace function m2o_purge_income()
  returns setof integer
  language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  t text := m2o_current_tenant();
  today date := (now() at time zone 'Asia/Tokyo')::date;
begin
  if coalesce(t, '') = '' then return; end if;
  return query delete from bk_income_returns r where r.tenant_id = t and m2o_income_kept_until(r.year, r.filed->>'on') < today returning r.year;
  -- 期限の記録（出した日・知らせた印）は、同じ年の答えが残っている間は残す
  delete from bk_income_deadlines d
   where d.tenant_id = t and d.key ~ '^[a-z-]+:\d{4}-\d{2}$'
     and m2o_income_kept_until(split_part(split_part(d.key, ':', 2), '-', 1)::integer, null) < today
     and not exists (select 1 from bk_income_returns r where r.tenant_id = t and r.owner_user_id = d.owner_user_id and r.year = split_part(split_part(d.key, ':', 2), '-', 1)::integer);
end;
$$;
revoke all on function m2o_purge_income() from public;
grant execute on function m2o_purge_income() to m2office_app;
