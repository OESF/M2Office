-- ローカルの形での制度の見回り（仕様書 第59.13節、ADR-0210、第 0.802.0 版）
--
-- ローカルの形には運営の画面が無く、ワーカー（会社の側のロール）が見回る。見回りの記録は、公の制度のことだけを持つ運営の表に置く。
-- この関数を、移行のプログラム（scripts/migrate.mjs）が M2O_DEPLOYMENT から毎回呼ぶ。クラウドの形では、許しを取り上げる
-- （会社の側は、これまでどおり m2o_law_bulletins()・m2o_law_gaps() で読むだけ）。
--
-- 巻き戻し: 関数を足すだけ。前の版に戻しても動く。消すなら select ops.onsite_law_access(false); drop function ops.onsite_law_access(boolean);

create or replace function ops.onsite_law_access(p_onsite boolean)
  returns void
  language plpgsql set search_path = pg_catalog, ops as $$
begin
  if p_onsite then
    grant usage on schema ops to m2office_app;
    grant select, insert, update on ops.law_sources, ops.law_changes, ops.law_runs, ops.law_bulletins to m2office_app;
  else
    revoke select, insert, update on ops.law_sources, ops.law_changes, ops.law_runs, ops.law_bulletins from m2office_app;
    revoke usage on schema ops from m2office_app;
  end if;
end;
$$;
revoke all on function ops.onsite_law_access(boolean) from public;
