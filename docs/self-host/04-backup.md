# 第 4 章 バックアップと、戻し方

## 1. 3 か所に持つ

| 場所 | 守れるもの | 守れないもの |
|---|---|---|
| 社内のバックアップの置き場（毎晩。自動） | 間違えて消した・データのディスクの故障 | 火事や盗難・サーバーごとの乗っ取り |
| 別の置き場（NAS か S3 互換。毎晩。自動） | サーバーごと失ったとき | 置き場の合言葉を失ったとき |
| 持ち出すディスク（NAS から写す） | 建物ごと失ったとき・ネットワークからの攻撃 | 写した後に変わったデータ |

- 別の置き場へは、暗号化してから送ります。2 回目からは変わったところだけを送ります
- 毎月 1 回、置き場の中身の一部を読み戻して確かめます
- 送れなかったとき・確かめに失敗したときは、会社の管理者に知らせが届きます
- 残す数は、毎日 14 回・毎週 8 回・毎月 12 回です。NAS の側では、サーバーは古いものを消しません

**合言葉を失うと、別の置き場のバックアップも、そこから写したディスクも、誰にも開けません。** M2Office の運営は合言葉を持っていないので、助けられません。セットアップの終わりに出る値を、必ず紙に書き写してください。

## 2. NAS を置き場にする

サーバーが乗っ取られても NAS のバックアップを消させないために、次の 3 つを合わせます。

| 備え | 行うこと |
|---|---|
| 足せるが消せない受け方 | NAS で [restic の rest-server](https://github.com/restic/rest-server) を `--append-only` で動かします。利用者と合言葉を作り、TLS を有効にします。`setup.sh` では、置き場に `rest:https://<NAS>:<ポート>/<場所>/` と答えます |
| 変更できないスナップショット | NAS の機能で、置き場のフォルダのスナップショットを毎日取り、変更も削除もできない設定にします |
| 持ち出すディスク | NAS の機能で、置き場のフォルダを USB のディスクへ定期的に写します。**2 台を交互に使い、1 台はいつも別の場所に置きます**。中身は暗号化されたままです。合言葉の紙は、ディスクと別の場所に置きます |

NAS が自分で作った証明書を使うなら、その証明書のファイルをサーバーに置き、`setup.sh` で答えます。

NAS の空きが足りなくなったら、NAS の管理者が、NAS の上で古いものを間引きます。サーバーからは消せません。

```bash
restic forget --tag m2office --group-by host,tags --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
```

## 3. S3 互換の置き場にする

会社が自分で契約したバケットと、**そのバケットだけを読み書きできる**アクセスキーを用意します。
置き場の側で、消されても前の版に戻せる設定（版の保持）を入れておくことを勧めます。
`setup.sh` では、置き場に `s3:https://<口>/<バケット>/<場所>` と答えます。

## 4. 戻す

サーバーを失ったときの手順です。新しい Mac に `setup.sh` で入れたあと、**M2Office を止めてから**行います（止め方は[第 5 章](05-operate.md)の「7. 止める・動かす」）。

**1. 置き場を決めます。** 使っていたものを 1 つだけ選びます。

S3 互換の置き場から戻すとき:

```bash
export RESTIC_REPOSITORY='s3:https://<口>/<バケット>/<場所>' AWS_ACCESS_KEY_ID='<アクセスキー>' AWS_SECRET_ACCESS_KEY='<シークレット>'
```

NAS から戻すとき:

```bash
export RESTIC_REPOSITORY='rest:https://<NAS>:<ポート>/<場所>/' RESTIC_REST_USERNAME='<利用者>' RESTIC_REST_PASSWORD='<合言葉>'
```

持ち出したディスクから戻すとき:

```bash
export RESTIC_REPOSITORY='/Volumes/<ディスク>/<写した置き場のフォルダ>'
```

**2. 紙に書いたバックアップの合言葉を打ちます。** 画面には出ません。

```bash
read -rs RESTIC_PASSWORD && export RESTIC_PASSWORD
```

**3. 戻せる回を見て、取り出します。**

```bash
restic snapshots --tag m2office
restic restore latest --tag m2office --target /tmp/m2o-restore
```

**4. データベースとファイルを戻します。** いまの中身は、バックアップの中身に置き換わります。

データベースのパスワードを尋ねられたら、**新しいサーバー**の `/Library/M2Office/m2office.env` の `DB_OWNER_PASSWORD_SAVED` の値を打ちます。

```bash
"$(brew --prefix postgresql@17)/bin/pg_restore" --clean --if-exists --no-owner -h 127.0.0.1 -p <データベースのポート> -U m2office -d m2office /tmp/m2o-restore/db.dump
```

```bash
sudo rsync -a /tmp/m2o-restore/files/ <データの置き場>/files/ && sudo chown -R _m2office:_m2office <データの置き場>/files
```

**5. 鍵を戻します。** `/Library/M2Office/m2office.env` の `M2OFFICE_SECRET_KEY` を、紙に書いた値に書き換えてから、M2Office を動かします。違う鍵のままだと、Google の接続など、預かった鍵を開けません。

**6. 取り出したものを消します。** `/tmp/m2o-restore` には、会社のデータがそのまま入っています。

```bash
rm -rf /tmp/m2o-restore
```

社内のバックアップのディスクが残っていれば、そちらから 4 と 5 だけで戻せます。

## 5. 戻す練習をする

バックアップは、戻せて初めて役に立ちます。**年に 1〜2 回**、別の Mac に持ち出したディスクから戻し、かかった時間を書き残してください。
