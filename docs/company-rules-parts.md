# 会社の決まりの部品の台帳

> このファイルは `npm run docs:rule-parts` が部品の定義（`packages/core/src/company-rules/parts.ts`）から作ります。手で直さないでください。

会社の決まりづくり（仕様書 第63章）で使う、条文の部品の一覧です。文はすべて運営が書いたもので、国の見本や民間のひな形の文を写していません。
法律や告示が変わったら、「関わる法律」と「元の資料」の列から直す部品を探し、文を直したら版を上げ、変わったわけを `changes.ts` に書きます（書かなければテストが落ちます）。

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

## 就業規則（就業規則）

| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |
|---|---|---|---|---|---|---|---|
| `wr-purpose` | 1 | 本文 | 目的 | いつも | — | labour | 労働基準法 第89条 |
| `wr-scope` | 1 | 本文 | 対象の人 | `kinds` | — | contract | 労働契約法 第7条・第12条 |
| `wr-join` | 1 | 本文 | 入社のとき | いつも | 生まれる | labour | 労働基準法 第15条 |
| `wr-trial` | 1 | 本文 | お試しの期間 | `trial` | 生まれる | labour・contract | 労働基準法 第20条・第21条、労働契約法 第16条 |
| `wr-hours` | 1 | 本文 | 働く時刻と休憩 | `hours` | 生まれる | labour | 労働基準法 第32条・第34条 |
| `wr-shift` | 1 | 本文 | 働く時刻と休憩 | `hours` | 生まれる | labour・labourOrder | 労働基準法 第32条・第34条 |
| `wr-variable` | 1 | 本文 | 1 か月単位の変形労働時間制 | `hours` | 生まれる | labour・labourOrder | 労働基準法 第32条の2・第60条、労働基準法施行規則 第12条の2 |
| `wr-holidays` | 1 | 本文 | 休みの日 | `holidays` | 生まれる | labour | 労働基準法 第35条 |
| `wr-overtime` | 1 | 本文 | 残業と、休みの日の仕事 | `overtime` | 生まれる | labour | 労働基準法 第33条・第36条・第60条・第61条・第66条 |
| `wr-no-overtime` | 1 | 本文 | 残業と、休みの日の仕事 | `overtime` | 生まれる | labour | 労働基準法 第33条・第61条・第66条 |
| `wr-annual` | 1 | 本文 | 有給休暇 | `halfDay` | 生まれる | labour・labourOrder | 労働基準法 第39条・第115条・第136条、労働基準法施行規則 第24条の3・第25条 |
| `wr-legal-leave` | 1 | 本文 | 法律で決まっている休み | いつも | 生まれる | labour・equal | 労働基準法 第7条・第65条・第66条・第67条・第68条、男女雇用機会均等法 第9条・第17条・第18条 |
| `wr-care-ref` | 1 | 本文 | 育児と介護の休み | いつも | 生まれる | childcare | 育児・介護休業法 第5条・第11条・第16条の2・第16条の5 |
| `wr-special-leave` | 1 | 本文 | 会社が決めた休み | `specialLeave` | 生まれる | 運営が書いた | 労働基準法 第89条 |
| `wr-sick-leave` | 1 | 本文 | 病気やけがで長く休むとき | `sickLeave` | 生まれる | labour | 労働基準法 第19条・第89条 |
| `wr-wage` | 1 | 本文 | 給料の決め方と計算 | いつも | 生まれる | labour | 労働基準法 第24条・第26条・第89条 |
| `wr-allowances` | 1 | 本文 | 手当 | `allowances` | 生まれる | labour・contract | 労働基準法 第89条、パートタイム・有期雇用労働法 第8条 |
| `wr-premium` | 1 | 本文 | 割増の給料 | いつも | 生まれる | labour・labourOrder | 労働基準法 第37条、労働基準法施行規則 第19条・第21条 |
| `wr-payday` | 1 | 本文 | 給料の締め日と支払日 | `payday` | 生まれる | labour・labourOrder | 労働基準法 第23条・第24条、労働基準法施行規則 第7条の2 |
| `wr-raise` | 1 | 本文 | 給料の見直し | `raise` | 生まれる | labour | 労働基準法 第89条 |
| `wr-bonus` | 1 | 本文 | 賞与 | `bonus` | 生まれる | 運営が書いた | 労働基準法 第89条 |
| `wr-severance` | 1 | 本文 | 退職金 | `severance` | 生まれる | 運営が書いた | 労働基準法 第89条 |
| `wr-leave` | 1 | 本文 | 辞めるとき | `notice` | 生まれる | labour | 民法 第627条・第628条、労働基準法 第22条・第23条 |
| `wr-retirement` | 1 | 本文 | 定年 | `retirement` | 生まれる | aged | 高年齢者雇用安定法 第8条・第9条 |
| `wr-dismissal` | 1 | 本文 | 解雇 | いつも | 生まれる | labour・contract・equal | 労働基準法 第19条・第20条・第22条、労働契約法 第16条・第17条、男女雇用機会均等法 第9条、育児・介護休業法 第10条 |
| `wr-conduct` | 1 | 本文 | 守ること | `conduct` | 生まれる | 運営が書いた | 労働基準法 第89条 |
| `wr-harassment` | 1 | 本文 | ハラスメントの禁止 | いつも | 生まれる | power・sexual・maternity・care | 労働施策総合推進法 第31条、男女雇用機会均等法 第11条・第15条、育児・介護休業法 第25条 |
| `wr-discipline` | 1 | 本文 | 決まりを破ったときの処分 | `discipline` | 生まれる | labour・contract | 労働基準法 第89条・第91条、労働契約法 第15条 |
| `wr-safety` | 1 | 本文 | 安全と健康 | いつも | 生まれる | safety・contract | 労働契約法 第5条、労働安全衛生法 第66条、労働基準法 第75条 |
| `wr-change` | 1 | 本文 | 知らせることと、変えるとき | いつも | 生まれる | labour・contract | 労働基準法 第90条・第106条、労働契約法 第9条・第10条 |
| `cc-purpose` | 1 | 育児と介護の決まり | 目的と対象の人 | いつも | — | childcare・childcareOrder | 育児・介護休業法 第2条、育児・介護休業法施行規則 第2条・第3条 |
| `cc-childcare-leave` | 1 | 育児と介護の決まり | 育児休業 | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第5条・第6条・第9条の6、育児・介護休業法施行規則 第10条 |
| `cc-birth-leave` | 1 | 育児と介護の決まり | 生まれてすぐの育児休業（産後パパ育休） | いつも | 生まれる | childcare | 育児・介護休業法 第9条の2・第9条の3 |
| `cc-care-leave` | 1 | 育児と介護の決まり | 介護休業 | いつも | 生まれる | childcare | 育児・介護休業法 第11条・第12条・第15条 |
| `cc-child-days` | 1 | 育児と介護の決まり | 子の看護等休暇 | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第16条の2 |
| `cc-care-days` | 1 | 育児と介護の決まり | 介護休暇 | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第16条の5 |
| `cc-overtime` | 1 | 育児と介護の決まり | 残業と夜の仕事の制限 | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第16条の8・第16条の9・第17条・第18条・第19条・第20条、育児・介護休業法施行規則 第52条・第60条・第61条 |
| `cc-short` | 1 | 育児と介護の決まり | 3 歳に満たない子がいる人の短い勤務 | `hours` | 生まれる | childcare・childcareOrder | 育児・介護休業法 第23条、育児・介護休業法施行規則 第72条・第74条 |
| `cc-flexible` | 1 | 育児と介護の決まり | 3 歳から小学校に入る前の子がいる人の働き方 | `childcare` | 生まれる | childcare・childcareOrder | 育児・介護休業法 第23条の3、育児・介護休業法施行規則 第75条の2・第75条の3・第75条の4・第75条の5 |
| `cc-care-hours` | 1 | 育児と介護の決まり | 介護をする人の働き方 | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第23条、育児・介護休業法施行規則 第74条の2 |
| `cc-pay` | 1 | 育児と介護の決まり | 給料など | いつも | 生まれる | childcare・labour | 育児・介護休業法 第21条の2、労働基準法 第39条 |
| `cc-apply` | 1 | 育児と介護の決まり | 申し出のしかた | いつも | 生まれる | childcare・childcareOrder | 育児・介護休業法 第6条・第21条、育児・介護休業法施行規則 第7条 |
| `cc-unfair` | 1 | 育児と介護の決まり | 不利な扱いの禁止 | いつも | 生まれる | childcare・care | 育児・介護休業法 第10条・第16条・第21条・第23条の2・第25条 |

## 情報の扱いと AI の使い方（情報の扱いと AI の使い方の決まり）

| 部品 | 版 | 文書 | 見出し | 答えで決まる問い | お金や義務 | 元の資料 | 関わる法律 |
|---|---|---|---|---|---|---|---|
| `inf-purpose` | 1 | 本文 | 目的 | いつも | — | appi・appiGuide | 個人情報保護法 第23条 |
| `inf-scope` | 1 | 本文 | 対象の人と情報 | `who` | — | appi・appiGuide | 個人情報保護法 第2条・第24条 |
| `inf-officer` | 1 | 本文 | 責任者 | `officer` | 生まれる | appiGuide | 個人情報保護法 第23条 |
| `inf-use` | 1 | 本文 | 情報の使い道 | `purpose` | 生まれる | appi・appiGuide | 個人情報保護法 第17条・第18条・第21条 |
| `inf-health` | 1 | 本文 | 特に気を付ける情報 | `who` | 生まれる | appi | 個人情報保護法 第2条・第20条 |
| `inf-access` | 1 | 本文 | 見る人と、入り方 | いつも | 生まれる | appiGuide | 個人情報保護法 第23条・第24条 |
| `inf-places` | 1 | 本文 | 置き場ごとの守り方 | `places` | 生まれる | appiGuide | 個人情報保護法 第23条 |
| `inf-send` | 1 | 本文 | 送るとき | いつも | — | appiGuide | 個人情報保護法 第23条 |
| `inf-outside` | 1 | 本文 | 持ち出しと、自分の機器 | `outside` | — | appiGuide | 個人情報保護法 第23条 |
| `inf-vendors` | 1 | 本文 | 外の会社に頼むとき | `vendors` | 生まれる | appi・appiGuide | 個人情報保護法 第25条 |
| `inf-third` | 1 | 本文 | ほかの人に渡さない | いつも | 生まれる | appi | 個人情報保護法 第27条 |
| `inf-entrusted` | 1 | 本文 | 預かった情報 | `scale` | 生まれる | appi・appiGuide | 個人情報保護法 第23条 |
| `inf-records` | 1 | 本文 | 記録と、年 1 回の点検 | `scale` | 生まれる | appiGuide | 個人情報保護法 第23条 |
| `inf-disposal` | 1 | 本文 | 捨てるとき | `disposal` | 生まれる | appi・appiGuide | 個人情報保護法 第22条・第23条 |
| `inf-request` | 1 | 本文 | 本人から求められたとき | いつも | 生まれる | appi | 個人情報保護法 第33条〜第35条・第40条 |
| `inf-ai-tools` | 1 | 本文 | 仕事に使ってよい AI | `ai` | 生まれる | ppcAi | 個人情報保護法 第18条・第23条・第27条 |
| `inf-ai-input` | 1 | 本文 | AI に入れるもの | `aiNever` | — | ppcAi・aiGuide | 個人情報保護法 第18条・第27条 |
| `inf-ai-use` | 1 | 本文 | AI の答えの使い方 | いつも | 生まれる | aiGuide | — |
| `inf-leak` | 1 | 本文 | 漏れたかもしれないとき | いつも | 生まれる | appi・appiRule・appiGuide | 個人情報保護法 第26条 |
| `inf-notice` | 1 | 本文 | 知らせることと、秘密を守ること | いつも | — | appiGuide | 個人情報保護法 第24条 |
| `inf-poster` | 1 | 貼り出す知らせ | — | `ai` | — | ppcAi・aiGuide | — |
| `inf-leak-stop` | 1 | 漏れたときの手順 | まず止めて、伝える（気づいたらすぐ） | いつも | — | appiGuide | 個人情報保護法 第26条 |
| `inf-leak-report` | 1 | 漏れたときの手順 | 国に報告する（3〜5 日のうち） | いつも | — | appi・appiRule・appiGuide | 個人情報保護法 第26条、個人情報保護法施行規則 第7条・第8条 |
| `inf-leak-tell` | 1 | 漏れたときの手順 | 本人に知らせる（報告が要るとき） | いつも | — | appi・appiGuide | 個人情報保護法 第26条 |
| `inf-leak-after` | 1 | 漏れたときの手順 | 繰り返さない | いつも | — | appiGuide | 個人情報保護法 第23条 |
| `inf-pv-use` | 1 | お客様に示す文 | 使い道 | `purpose` | — | appi | 個人情報保護法 第21条・第32条 |
| `inf-pv-give` | 1 | お客様に示す文 | ほかの会社や人に渡すこと | `vendors` | — | appi | 個人情報保護法 第25条・第27条 |
| `inf-pv-keep` | 1 | お客様に示す文 | 守り方 | `places` | — | appi・appiGuide | 個人情報保護法 第23条・第32条、個人情報保護法施行令 第10条 |
| `inf-pv-rights` | 1 | お客様に示す文 | ご自分の情報について | いつも | — | appi | 個人情報保護法 第32条〜第35条 |
| `inf-pv-contact` | 1 | お客様に示す文 | お問い合わせと苦情の窓口 | `officer` | — | appi | 個人情報保護法 第32条・第40条 |

## 就業規則で、法律が必ず書くよう求めること（労働基準法 第89条）

どれかを満たす部品が 1 つも入らないと、「会社の決まりにする」を押せません。交替の決まりは、シフトで働く会社だけに要ります。

| 号 | 書くこと | 満たす部品 |
|---|---|---|
| 第1号 | 始まりと終わりの時刻 | `wr-hours`・`wr-shift` |
| 第1号 | 休憩 | `wr-hours`・`wr-shift` |
| 第1号 | 休みの日 | `wr-holidays` |
| 第1号 | 休暇 | `wr-annual`・`wr-legal-leave`・`wr-care-ref`・`wr-special-leave` |
| 第1号 | 交替の決まり | `wr-shift` |
| 第2号 | 給料の決め方と計算・払い方 | `wr-wage`・`wr-allowances`・`wr-premium`・`wr-payday` |
| 第2号 | 給料の締め日と支払日 | `wr-payday` |
| 第2号 | 給料の見直し | `wr-raise` |
| 第3号 | 辞めるとき | `wr-leave`・`wr-retirement`・`wr-dismissal` |
| 第3号 | 解雇の理由 | `wr-dismissal` |

## 就業規則に入れなかったもの

国のモデル就業規則の章立てと見比べ、入れなかったものとそのわけです。

| 入れなかったもの | わけ |
|---|---|
| 採用の手続きで出す書類の細かな決まり・人事異動・出向 | 小さな会社では、1 人ずつの労働条件通知書で決めれば足りる。要る会社は、足す文に書ける |
| 1 年単位の変形労働時間制・フレックスタイム制・裁量労働・固定の残業代 | 従業員の代表との協定が別に要るか、書き方 1 つで無効になりやすい（Q-651）。国の作成の道具を案内する |
| 休みの日の振り替えと、代わりの休み | 質問していないので、会社の権利だけを増やさない。要る会社は、足す文に書ける |
| 有給休暇の時間単位の取得と、計画的に取らせること | 従業員の代表との協定が別に要る |
| 期間を決めた契約から、期間を決めない契約への切り替え（無期転換） | 労働契約法 第18条がそのまま働き、書かなくても権利は変わらない。「知っておくこと」で知らせる |
| 退職金の計算の決まり | 長く重い支払いの約束になるため作らない（Q-653） |
| 職業訓練・表彰・公益通報者の保護・裁判員のほかの細かな特別の休み | 決めている会社だけが書けばよい（労働基準法 第89条第7号・第9号など）。要る会社は、足す文に書ける。公益通報者の保護は、法律がそのまま働く |
| 辞めた後の競業の禁止 | 書き方と当てはめ方で無効になりやすい（Q-651） |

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
| labour | [労働基準法（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/322AC0000000049) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| labourOrder | [労働基準法施行規則（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/322M40000100023) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| contract | [労働契約法（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/419AC0000000128) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| aged | [高年齢者等の雇用の安定等に関する法律（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/346AC0000000068) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| equal | [雇用の分野における男女の均等な機会及び待遇の確保等に関する法律（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/347AC0000000113) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| safety | [労働安全衛生法（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/347AC0000000057) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| childcare | [育児休業、介護休業等育児又は家族介護を行う労働者の福祉に関する法律（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/403AC0000000076) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| childcareOrder | [育児休業、介護休業等育児又は家族介護を行う労働者の福祉に関する法律施行規則（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/403M50002000025) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| appi | [個人情報の保護に関する法律（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/415AC0000000057) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| appiRule | [個人情報の保護に関する法律施行規則（e-Gov 法令検索）](https://laws.e-gov.go.jp/law/428M60020000003) | 条文が求めることを平易な言葉に直し、文は運営が書いた |
| appiGuide | [個人情報の保護に関する法律についてのガイドライン（通則編）（個人情報保護委員会）](https://www.ppc.go.jp/personalinfo/legal/guidelines_tsusoku/) | 求められる措置と、小さな会社の例を項目にし、文は運営が書いた |
| ppcAi | [生成 AI サービスの利用に関する注意喚起等（個人情報保護委員会、令和 5 年 6 月 2 日）](https://www.ppc.go.jp/news/careful_information/230602_AI_utilize_alert/) | 確かめることを項目にし、文は運営が書いた |
| aiGuide | [AI 事業者ガイドライン（第 1.2 版。総務省・経済産業省）](https://www.meti.go.jp/shingikai/mono_info_service/ai_shakai_jisso/index.html) | 抜けが無いかの見比べだけに使い、文は写していない |
