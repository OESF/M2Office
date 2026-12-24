-- 対応待ちの制度の変更を、会社の側が読む口（仕様書 第59.7.1節、ADR-0209、第 0.801.0 版）
--
-- 運営者が「開発に回す」を押した変更と、それを会社に知らせた文（あれば）を返す。中身は公の制度のことだけで、会社のデータを含まない。
-- 会社の画面に出すかは、呼ぶ側の決まったプログラム（packages/core/src/law-bulletins/gaps.ts）が決める。書くことはできない。
--
-- 巻き戻し: 関数を足すだけなので、前の版に戻しても動く（画面に出なくなるだけ）。消すなら drop function m2o_law_gaps();

create or replace function m2o_law_gaps()
  returns table (dedupe_key text, kind text, stage text, title text, what text, from_on text, to_on text, areas text[], url text, unverified text[], told jsonb, retracted boolean)
  language sql stable security definer set search_path = pg_catalog, ops as $$
  select c.dedupe_key, c.kind, c.stage, c.title, c.what, c.from_on::text, c.to_on::text,
         case when cardinality(c.areas) > 0 then c.areas
              when jsonb_typeof(c.triage->'areas') = 'array' then array(select jsonb_array_elements_text(c.triage->'areas')) else '{}'::text[] end,
         c.url, c.unverified,
         (select jsonb_build_object('title', b.title, 'what', b.what, 'from', b.from_on::text, 'to', b.to_on::text, 'areas', to_jsonb(b.areas), 'url', b.source_url)
            from ops.law_bulletins b where b.change_id = c.id and b.state = 'sent' limit 1),
         exists (select 1 from ops.law_bulletins b where b.change_id = c.id and b.state = 'withdrawn')
    from ops.law_changes c where c.status = 'dev' order by c.from_on nulls last, c.created_at, c.id;
$$;
revoke all on function m2o_law_gaps() from public;
grant execute on function m2o_law_gaps() to m2office_app, m2office_ops;
