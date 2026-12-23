-- 制度の見張りの仕分けと、開発に回す・月のまとめ（仕様書 第59.12節、ADR-0198、第 0.784.0 版）。運営の表だけで、会社のデータには触れない。
-- 巻き戻し: status の dev と auto を open に戻してから、制約を移行 248 の形に戻し、triage の列と law_digests を消す
--   （前の版は dev と auto を「処理した変更」に並べるだけなので、戻さなくても動く）。

alter table ops.law_changes drop constraint if exists law_changes_status_check;
alter table ops.law_changes add constraint law_changes_status_check check (status in ('open', 'dev', 'done', 'auto', 'ignored'));
-- AI の見立て（関わる・関わらない・迷う、わけ、変わった条、全部を読めたか）。まだ読んでいなければ null
alter table ops.law_changes add column if not exists triage jsonb;
drop index if exists ops.law_changes_open_idx;
create index if not exists law_changes_open_idx on ops.law_changes (created_at desc) where status in ('open', 'dev');

-- 送った月のまとめ。同じ月に 2 度送らないため
create table if not exists ops.law_digests (
  month   text primary key check (month ~ '^\d{4}-\d{2}$'),
  body    text not null,
  sent_at timestamptz not null default now()
);
grant select, insert, update, delete on ops.law_digests to m2office_ops;
