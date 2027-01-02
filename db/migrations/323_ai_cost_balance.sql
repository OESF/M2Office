-- 費用の記録を実際の料金に合わせ、残高切れを運営者に見せる（仕様書 第20.2.8.5節・第20.2.8.6節、ADR-0243）。
--
-- 1. ai_usage.searches: 検索した言葉の数。Google は、頼んだ回数でなくこの数で料金を数え、鍵ごとに月ごとの無料の分がある
-- 2. 運営の鍵の、全社の今月の検索の数を数える関数（会社の中身は返さない）
-- 3. 運営の鍵の残高がなくなった時刻。アプリが決めた関数で印を付け・外し、マスター管理画面が読む
--
-- 巻き戻し: 前の版に戻しても動く（使われなくなるだけ）。消すなら関数 3 つと、列 ai_usage.searches・ops.platform_settings.ai_balance_empty_at を消す

alter table ai_usage add column if not exists searches integer not null default 0;

alter table ops.platform_settings add column if not exists ai_balance_empty_at timestamptz;

create or replace function m2o_ai_platform_searches(p_since timestamptz)
  returns bigint
  language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce(sum(searches), 0)::bigint from ai_usage where platform_key and not local and at >= p_since;
$$;
revoke all on function m2o_ai_platform_searches(timestamptz) from public;
grant execute on function m2o_ai_platform_searches(timestamptz) to m2office_app;

-- 残高がなくなった時刻。なくなっていなければ null
create or replace function m2o_platform_ai_balance()
  returns timestamptz
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select ai_balance_empty_at from ops.platform_settings where id = 1;
$$;
revoke all on function m2o_platform_ai_balance() from public;
grant execute on function m2o_platform_ai_balance() to m2office_app;

-- 印を付ける（p_empty が真。すでに付いていれば、はじめの時刻のまま）・外す
create or replace function m2o_mark_platform_ai_balance(p_empty boolean)
  returns void
  language sql security definer set search_path = pg_catalog, ops as $$
  update ops.platform_settings set ai_balance_empty_at = case when p_empty then coalesce(ai_balance_empty_at, now()) end
   where id = 1 and (ai_balance_empty_at is null) = p_empty;
$$;
revoke all on function m2o_mark_platform_ai_balance(boolean) from public;
grant execute on function m2o_mark_platform_ai_balance(boolean) to m2office_app;
