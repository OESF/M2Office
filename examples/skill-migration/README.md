# 公開スキルをロールに移す例 ― 議事録の作成

一般のスキル（`SKILL.md`）を、M2Office のロール（`ROLE.md`）に移す見本です（開発者マニュアル 第5章）。

| フォルダ | 中身 |
|---|---|
| [original/](original/) | 一般のスキルの形。手元のパソコンで、`Read`・`Write`・`Bash` とプログラム（`scripts/tidy_transcript.py`）を使って、書き起こしのファイルから議事録のファイルを作る |
| [migrated/](migrated/) | M2Office のロールに移したもの。ドライブの書き起こしを読み、議事録の文書と ToDo を作る |

## 1. そのまま取り込むと何が起こるか

`original/` を確かめると、次の注意が出ます（`npm run ext:validate examples/skill-migration/original`）。

```
✓ 議事録の作成（skill.meeting-minutes 1.0.0）
    注意: model は使いません（M2Office は会社の Gemini で動きます）
    注意: 次のファイルは取り込みませんでした（プログラムは実行せず、画像などは持ち込みません）: scripts/tidy_transcript.py。本文がこれらに頼る部分は動きません
    注意: allowed-tools の Read・Write・Bash(…) は M2Office のツールではないため使いません
```

- **取り込みはできます。** ただし、手元の道具とプログラムが無いので、本文の手順 1・2・4 は動きません
- 管理者ページや秘書から取り込むと、M2Office が推論で**当て直し**ます（第11.4節）。ライセンスが改変を認めるもの（この例は Apache-2.0）だけです。当て直しは推論なので、結果は人が確かめます
- 手で移すと、何を何に置き換えたかを自分で決められます。それが `migrated/` です

## 2. 何をどう置き換えたか

| 元のスキル | 移したロール | 理由 |
|---|---|---|
| `allowed-tools: Read` で手元のファイルを読む | `drive.search`・`drive.read` でドライブの文書を読む | M2Office は手元のファイルを持たない。会社の文書はドライブにある |
| `Bash` で `scripts/tidy_transcript.py` を動かし、つなぎ言葉を除く | 本文に「つなぎ言葉と時刻の印を無視する」と書く | プログラムは M2Office の中で動かさない（不変則 I-7）。この程度の整えは、推論が読みながらできる |
| `Write` で `minutes-<日付>.md` に保存 | `docs.create` で議事録の文書を作る | 置き場をドライブにし、リンクで答えられるようにする |
| 宿題は一覧にするだけ | 頼んだ人の宿題を `tasks.create` で ToDo にする | M2Office の道具を足すと、業務がつながる（第11.6節） |
| `model: claude-sonnet` | 消した | M2Office は会社の推論で動く。書いても使わない |
| ― | `metadata.m2office-id`・`m2office-examples` を足した | 会社の中で区別するための ID と、秘書が頼みを振り分けるときの例 |
| ― | `evals/cases.json` を足した | 動きを確かめる評価のケース（第8.6節・第10.4節） |
| ― | 「社外に送らない」を守ることに足した | 送る道具を持たせていないことを、本文でも明らかにする |
| 版 `1.0.0` | 版 `2.0.0` | 使う道具が変わったので、大きいほうに上げる |
| ― | `metadata.m2office-icon: meeting` を足した（版 `2.1.0`） | 管理者ページのカードと左のメニューに出すアイコン（開発者マニュアル 第4章） |

## 3. 移したものを試す

```bash
npm run ext:validate examples/skill-migration/migrated
npm run ext:try examples/skill-migration/migrated     # 手元の開発サーバーの見本の会社に入れる（第10章）
```

## 4. 移すかどうかの見分け方

- **そのまま動く**: 本文が「どう考え、どう書くか」だけのスキル（文章の書き方・確かめる観点など）
- **移せば動く**: 手元のファイル・Web を読み書きするスキル。この例のように、M2Office の道具に置き換える
- **移せない**: プログラムが仕事の中心のスキル（画像の加工・独自の形式の変換など）。外の MCP サーバーにして、コネクタでつなぐ（第7章、見本は [examples/mcp-servers/parts-catalog](../mcp-servers/parts-catalog/)）

`original/` のプログラムは、一般のスキルの形を見せるためだけに置いています。M2Office はこれを動かしません。
