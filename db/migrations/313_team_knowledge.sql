-- チーム記憶: 秘書が学んだことを、1 つのグループの人だけに見せる（仕様書 第11.14.3節、ADR-0237）
--
-- knowledge_items.group_id: 見せるグループ（user_groups.id）。空なら会社の知識。秘書が学んだこと（category = 'learned'）だけに付ける。
-- 外部キーは付けない。グループを消しても空（会社の全員に見える）に戻さず、行き先の無い ID のまま残して、だれにも見えないようにするため。
--
-- 巻き戻し: 列を足すだけ。ただし、前の版はこの列を見ないので、チーム記憶が会社の全員に見える。戻す前に、しまっておく:
--   update knowledge_items set status = 'archived', status_at = now(), status_reason = 'group' where group_id is not null and status = 'active';

alter table knowledge_items add column if not exists group_id text;
create index if not exists knowledge_items_group on knowledge_items (tenant_id, group_id) where group_id is not null;
