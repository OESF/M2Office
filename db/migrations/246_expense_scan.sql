-- 経費の精算の段 3: 紙の原本を捨てられるスキャナ保存（仕様書 第57.9.1節、Q-536〜Q-539、ADR-0175）。
--
-- exp_receipts に足すもの: 画像の縦横と色（中身から読んだ値）・データベースの時計で記録した日時・紙と見比べた人と日時・紙を捨ててよいか（とそのわけ）。
-- 領収書の行は、アプリからは「撮り直しで替えた日時」を 1 回入れることと、見比べた結果を書くことだけができる。ハッシュ・大きさ・入れた日時は書き換えられない。
-- 紙を捨ててよいとした領収書の付いた経費は、アプリからは 10 年たつまで消せない。
--
-- 巻き戻し: 前の版に戻しても動く（足した列は読まれない。引き金は前の版の書き込みを妨げない）。
--   消すなら drop trigger exp_receipts_protect on exp_receipts; drop trigger exp_items_protect on exp_items; drop function m2o_exp_protect();
--   alter table exp_receipts drop column width, drop column height, drop column color, drop column recorded_at, drop column matched_at, drop column matched_by, drop column paper, drop column paper_reason;

alter table exp_receipts
  add column if not exists width        integer,
  add column if not exists height       integer,
  add column if not exists color        boolean,
  add column if not exists recorded_at  timestamptz,
  add column if not exists matched_at   timestamptz,
  add column if not exists matched_by   text,
  add column if not exists paper        text check (paper in ('discard', 'keep')),
  add column if not exists paper_reason text not null default '' check (char_length(paper_reason) <= 200);
update exp_receipts set recorded_at = uploaded_at where recorded_at is null;
alter table exp_receipts alter column recorded_at set default now(), alter column recorded_at set not null;

create or replace function m2o_exp_protect() returns trigger language plpgsql as $$
begin
  if current_user <> 'm2office_app' then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'exp_items' then
    if exists (select 1 from exp_receipts r where r.tenant_id = old.tenant_id and r.item_id = old.id and r.paper = 'discard')
       and old.updated_at > now() - interval '10 years' then
      raise exception '紙を捨ててよいとした領収書の付いた経費は消せません';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    -- アプリの渡した日時ではなく、データベースの時計で残す
    new.recorded_at := now();
    return new;
  end if;
  if (to_jsonb(new) - 'replaced_at' - 'matched_at' - 'matched_by' - 'paper' - 'paper_reason')
     <> (to_jsonb(old) - 'replaced_at' - 'matched_at' - 'matched_by' - 'paper' - 'paper_reason') then
    raise exception '領収書の記録は書き換えられません';
  end if;
  if old.replaced_at is not null then
    raise exception '撮り直しの前の領収書の記録は書き換えられません';
  end if;
  return new;
end $$;

drop trigger if exists exp_receipts_protect on exp_receipts;
create trigger exp_receipts_protect before insert or update on exp_receipts for each row execute function m2o_exp_protect();
drop trigger if exists exp_items_protect on exp_items;
create trigger exp_items_protect before delete on exp_items for each row execute function m2o_exp_protect();
