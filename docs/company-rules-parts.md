# 会社の決まりの部品の台帳

> このファイルは `npm run docs:rule-parts` が部品の定義（`packages/core/src/company-rules/parts.ts`）から作ります。手で直さないでください。

会社の決まりづくり（仕様書 第63章）で使う、条文の部品の一覧です。文はすべて運営が書いたもので、国の見本や民間のひな形の文を写していません。
法律や告示が変わったら、「関わる法律」と「元の資料」の列から直す部品を探し、文を直したら版を上げます。

## ハラスメントの方針と相談の窓口（ハラスメントの防止に関する方針）

| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |
|---|---|---|---|---|---|---|---|
| `har-purpose` | 1 | 本文 | 目的 | いつも | — | power・sexual・maternity・care・customer・recruit | 労働施策総合推進法 第31条 |
| `har-scope` | 1 | 本文 | 対象の人と場所 | いつも | — | power・sexual | 労働施策総合推進法 第31条 |
| `har-forbidden` | 1 | 本文 | してはいけないこと | いつも | 生まれる | power・sexual・maternity・care | 労働施策総合推進法 第31条、男女雇用機会均等法 第11条、男女雇用機会均等法 第15条、育児・介護休業法 第25条 |
| `har-customer` | 1 | 本文 | お客様などからの迷惑な行い | `customers` | 生まれる | customer | 労働施策総合推進法 第33条・第34条 |
| `har-relief` | 1 | 本文 | お客様に困らされたときの動き方 | `relief` | 生まれる | customer | 労働施策総合推進法 第33条・第34条 |
| `har-severe` | 1 | 本文 | 特に悪質なとき | いつも | 生まれる | customer | 労働施策総合推進法 第33条・第34条 |
| `har-recruit` | 1 | 本文 | 採用の面接や見学のとき | `recruit` | — | recruit | 男女雇用機会均等法 第13条・第14条 |
| `har-contact` | 1 | 本文 | 相談の窓口 | `contact` | 生まれる | power・sexual・customer・recruit・labourBureau | 労働施策総合推進法 第31条 |
| `har-after` | 1 | 本文 | 相談を受けた後 | いつも | 生まれる | power・sexual・customer・recruit | 労働施策総合推進法 第31条 |
| `har-discipline-rules` | 1 | 本文 | 行った人への対処 | `workRules` | 生まれる | power・sexual | 労働基準法 第89条、労働契約法 第15条 |
| `har-discipline` | 1 | 本文 | 行った人への対処 | `workRules` | 生まれる | power・sexual | 労働契約法 第15条 |
| `har-privacy` | 1 | 本文 | 秘密を守る | いつも | 生まれる | power・sexual・customer・recruit | 労働施策総合推進法 第31条 |
| `har-no-retaliation` | 1 | 本文 | 不利な扱いをしない | いつも | 生まれる | power・sexual・maternity・care・customer・recruit | 労働施策総合推進法 第31条 第2項、労働施策総合推進法 第33条・第34条、男女雇用機会均等法 第11条、男女雇用機会均等法 第15条、育児・介護休業法 第25条、男女雇用機会均等法 第13条・第14条 |
| `har-notice` | 1 | 本文 | 知らせること | いつも | — | power・sexual・customer | 労働施策総合推進法 第31条 |
| `har-poster` | 1 | 貼り出す知らせ | — | いつも | — | power・sexual・customer・recruit | — |
| `har-poster-contact` | 1 | 貼り出す知らせ | 相談の窓口 | `contact` | — | power・labourBureau | — |
| `har-guide-listen` | 1 | 相談を受けた人の手順 | 話を聞く | いつも | — | power・sexual・customer | 労働施策総合推進法 第31条 |
| `har-guide-check` | 1 | 相談を受けた人の手順 | 確かめて、守る | いつも | — | power・sexual・customer | 労働施策総合推進法 第31条 |
| `har-guide-record` | 1 | 相談を受けた人の手順 | 記録と秘密 | いつも | — | power・sexual・customer | 労働施策総合推進法 第31条 |

## 旅費と経費の決まり（旅費・経費規程）

| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |
|---|---|---|---|---|---|---|---|
| `exp-purpose` | 1 | 本文 | 目的 | いつも | — | 運営が書いた | — |
| `exp-scope` | 1 | 本文 | 対象の人 | いつも | — | 運営が書いた | — |
| `exp-basic` | 1 | 本文 | 会社が払うもの | `items` | 生まれる | 運営が書いた | — |
| `exp-consult` | 1 | 本文 | 買う前の相談 | `consult` | — | 運営が書いた | — |
| `exp-route` | 1 | 本文 | 交通費 | `items` | 生まれる | 運営が書いた | — |
| `exp-seat` | 1 | 本文 | 新幹線や飛行機の席 | `seat` | 生まれる | 運営が書いた・travelTax | 所得税法 第9条 |
| `exp-lodging` | 1 | 本文 | 宿泊費 | `lodging` | 生まれる | 運営が書いた・travelTax | 所得税法 第9条 |
| `exp-allowance` | 1 | 本文 | 出張の日当 | `allowance` | 生まれる | 運営が書いた・travelTax | 所得税法 第9条 |
| `exp-car` | 1 | 本文 | 自分の車を使うとき | `car` | 生まれる | 運営が書いた | 民法 第715条、自動車損害賠償保障法 第3条 |
| `exp-no-car` | 1 | 本文 | 自分の車を使うとき | `car` | — | 運営が書いた | — |
| `exp-deadline` | 1 | 本文 | 出し方と、払う日 | `deadline` | 生まれる | 運営が書いた | — |
| `exp-late` | 1 | 本文 | 期限に遅れたとき | `deadline` | — | 運営が書いた | — |
| `exp-lost` | 1 | 本文 | 領収書を無くしたとき | `lostReceipt` | 生まれる | 運営が書いた | — |
| `exp-other` | 1 | 本文 | 書いていないこと | いつも | — | 運営が書いた | — |

## 決裁の基準（決裁基準）

| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |
|---|---|---|---|---|---|---|---|
| `app-purpose` | 1 | 本文 | 目的 | いつも | — | 運営が書いた | — |
| `app-president` | 1 | 本文 | 決める人 | `delegate` | — | 運営が書いた | — |
| `app-delegate` | 1 | 本文 | 任せる人と額 | `limit` | 生まれる | 運営が書いた | — |
| `app-delegate-ask` | 1 | 本文 | 任せる人 | `limit` | — | 運営が書いた | — |
| `app-always` | 1 | 本文 | 必ず社長が決めるもの | `always` | 生まれる | 運営が書いた | — |
| `app-recurring` | 1 | 本文 | 毎月決まって払うもの | `recurring` | — | 運営が書いた | — |
| `app-absence` | 1 | 本文 | 社長が不在のとき | `absence` | 生まれる | 運営が書いた | — |
| `app-emergency` | 1 | 本文 | 急ぎのとき | いつも | 生まれる | 運営が書いた | — |
| `app-record` | 1 | 本文 | 記録 | いつも | — | 運営が書いた | — |

## 元の資料

| 名前 | 資料 | 使い方 |
|---|---|---|
| power | [事業主が職場における優越的な関係を背景とした言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 2 年厚生労働省告示第 5 号）](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html) | 求められる措置を項目にし、文は運営が書いた |
| sexual | [事業主が職場における性的な言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（平成 18 年厚生労働省告示第 615 号）](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html) | 求められる措置を項目にし、文は運営が書いた |
| maternity | [事業主が職場における妊娠、出産等に関する言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（平成 28 年厚生労働省告示第 312 号）](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html) | 求められる措置を項目にし、文は運営が書いた |
| care | [子の養育又は家族の介護を行い、又は行うこととなる労働者の職業生活と家庭生活との両立が図られるようにするために事業主が講ずべき措置等に関する指針（平成 21 年厚生労働省告示第 509 号）](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/koyou_roudou/koyoukintou/seisaku06/index.html) | 求められる措置を項目にし、文は運営が書いた |
| customer | [事業主が職場における顧客等の言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 8 年厚生労働省告示第 51 号）](https://www.mhlw.go.jp/content/11900000/001662584.pdf) | 求められる措置を項目にし、文は運営が書いた |
| recruit | [事業主が求職活動等における性的な言動に起因する問題に関して雇用管理上講ずべき措置等についての指針（令和 8 年厚生労働省告示第 52 号）](https://www.mhlw.go.jp/content/11900000/001662589.pdf) | 求められる措置を項目にし、文は運営が書いた |
| labourBureau | [総合労働相談コーナーのご案内（厚生労働省）](https://www.mhlw.go.jp/general/seido/chihou/kaiketu/soudan.html) | 公的な相談先の名前 |
| travelTax | [所得税基本通達 9-3（国税庁）](https://www.nta.go.jp/law/tsutatsu/kihon/shotoku/02/02.htm) | 考え方だけ。文は運営が書いた |
