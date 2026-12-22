-- 並んでいた古い「返事待ち」を一度だけ片付ける（仕様書 第9.5.1.1節。第 0.773.0 版）。
-- ラベルが変わっただけの古いメール（何年も前に送ったもの）と、宛先が自分だけのメールまで「返事待ち」に並べていたため。
-- 見回りを始めた日の 28 日前より前に送ったものは、ふつうの見回りでは並ばないので、この不具合で並んだものと分かる。
-- 片付いた行は、いままでどおり 7 日で消える。Gmail の側は変えない。
--
-- 移行のファイルは毎回すべて当て直されるため、一度だけ行う印（m2o_data_fixes。移行 115）を持つ。
--
-- 巻き戻し: 前の版に戻しても動く（行の状態を変えるだけ）。

do $$
begin
  if exists (select 1 from m2o_data_fixes where id = 'mail-old-waiting-0.773') then return; end if;
  update mail_threads t
     set state = 'done', done_reason = 'old', done_at = now(), draft = '', draft_state = 'none', outgoing = null, updated_at = now()
    from users u, mail_watch w
   where u.tenant_id = t.tenant_id and u.id = t.user_id
     and w.tenant_id = t.tenant_id and w.user_id = t.user_id
     and t.grp = 'waiting' and t.state = 'open'
     and (t.sent_at < coalesce(w.started_at, now()) - interval '28 days'
          or (jsonb_array_length(t.recipients->'to') = 1 and jsonb_array_length(t.recipients->'cc') = 0
              and lower(trim(regexp_replace(t.recipients->'to'->>0, '^.*<([^<>]*)>.*$', '\1'))) = lower(u.email)));
  insert into m2o_data_fixes (id) values ('mail-old-waiting-0.773');
end $$;
