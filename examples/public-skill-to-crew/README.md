# 公開されているスキルをクルーにする例 ― チームの週報（3P）

GitHub に公開されているスキルを M2Office に取り込み、それをクルーのロール（`ROLE.md`）に書き直した見本です。
進め方と、ファイルごとの解説は、[クルー開発ガイド 第 9 章](../../docs/crew-guide/09-public-skill.md)にあります。

| フォルダ | 中身 |
|---|---|
| [team-3p/](team-3p/) | 書き直したクルー。毎週金曜の 16 時に、カレンダー・ToDo・メールの件名と先週の週報からチームの週報（3P）を書き、承認の後にチームの Chat のスペースに投稿する |

## 出どころ

| 項目 | 内容 |
|---|---|
| 元のスキル | [anthropics/skills](https://github.com/anthropics/skills) の `skills/internal-comms` |
| 版 | コミット `b9e19e6f44773509fbdd7001d77ff41a49a486c1` |
| 元のライセンス | Apache License 2.0（元のフォルダの `LICENSE.txt`） |
| 借りたもの | 週報を 3 つの項目（進んだこと・予定・困っていること）で書くこと、読む人に合わせて短く書くこと、事実だけを書くこと、という考え方 |
| 写していないもの | 元の文。指示の文は M2Office のために日本語で書き直した |

元のスキルのファイルは、このリポジトリに置いていません。

## 試す

```bash
npm run ext:validate examples/public-skill-to-crew/team-3p
```

```bash
npm run ext:try examples/public-skill-to-crew/team-3p
```

入れたあと、会社の設定の「チームの名前」と「投稿するスペース」を入れるまで、クルーは動きません。
