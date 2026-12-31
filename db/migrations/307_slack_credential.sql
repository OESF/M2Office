-- 受付の知らせを Slack にも送るため、会社の鍵の置き場に種類 slack（会社の Slack のアプリのボットの鍵。暗号にして持つ）を足す（仕様書 第56.31.1節）
--
-- 巻き戻し: slack の行を消してから、制約を移行 275 の形に戻す。前の版は slack の行を読まないので、そのままでも動く。

alter table tenant_credentials drop constraint if exists tenant_credentials_kind_check;
alter table tenant_credentials add constraint tenant_credentials_kind_check
  check (kind in ('gemini', 'google_oauth', 'wordpress', 'inquiry_mailbox', 'line', 'places', 'web_review', 'google_chat_app', 'google_login_audit',
                  'google_oauth_agent', 'inquiry_mailbox_agent', 'slack'));
