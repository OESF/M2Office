-- 実行の記録の片付けと、本人による削除（仕様書 第6.2.4.2節・第19.3節、ADR-0222）。
-- records_purged_at: 1 年を過ぎて、段の途中の記録を消した日時。owner_removed_at: 本人が実行履歴から削除した日時（本人の一覧に出さない）。
-- 巻き戻し: 列を消す。前の版に戻しても動く（消した記録は戻らない。削除した実行は、中身の無い行として本人の一覧に戻る）。

alter table runs add column if not exists records_purged_at timestamptz;
alter table runs add column if not exists owner_removed_at timestamptz;
create index if not exists runs_owner_removed_idx on runs (tenant_id, owner_removed_at) where owner_removed_at is not null;
