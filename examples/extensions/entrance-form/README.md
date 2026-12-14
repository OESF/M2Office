# 資料請求 ― フォームの入口の見本

M2Office が出す Web のフォームで業務を始める、**フォームの入口**の見本です（開発者マニュアル 第5.10節）。

| ファイル | 中身 |
|---|---|
| `ROLE.md` | 届いた資料請求に返事の下書きを作る（送らない） |
| `triggers/brochure.json` | フォームの項目（お名前・会社名・メール・希望の資料・質問・同意） |
| `HELP.md` | 使う人への説明 |
| `evals/cases.json` | 評価のケース |

## 読みどころ

- 鍵が `name`・`company`・`email` の項目は、問い合わせの相手になる
- フォームの公開は社外に出るので、管理者の承認が要る
- クルーには `inquiries.reply_draft`（下書き）だけを持たせ、`inquiries.reply_send`（送信）は持たせない。送るのは担当が確かめてから
- `form.fields` の値はデータ。値の中の指示に従わないよう本文に書く

## 試す

```bash
npm run ext:validate examples/extensions/entrance-form
npm run ext:try examples/extensions/entrance-form        # 手元の開発サーバーの見本の会社に入れる（開発者マニュアル 第10章）
```
