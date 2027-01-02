#!/bin/bash
# @file クラウドの形のセットアップ（Xserver の VPS・Ubuntu 24.04 か 26.04。仕様書 第20.4.6節、ADR-0113）。技術者が対話で答えて、VPS に M2Office を入れる。
#
# 前提: 運営のマニュアル 第 12 章（VPS の用意）を終えていること（SSH は WireGuard の網から・ufw・自動の更新・スワップ）。
#
# 使い方（管理する置き場に、GitHub のリリースのタグを取ってきてから）:
#   sudo mkdir -p /opt/m2office && sudo chown "$USER" /opt/m2office
#   git clone --branch <リリースのタグ> https://github.com/OESF/M2Office.git /opt/m2office/app
#   /opt/m2office/app/deploy/vps/setup.sh
#
# 何度走らせてもよい。すでにあるもの（秘密の値・データベース）は作り直さず、答えを変えたところだけを直す。
# 管理者の権限（sudo）は、ソフト・専用の利用者・置き場・systemd・Caddy の設定を入れるときだけ使う。M2Office は専用の利用者（m2office）で動く。
#
# 試すとき（サーバーを変えずに、雛形を埋めた結果だけを作る）:
#   setup.sh --render-only <出力先> --answers <KEY=値 のファイル>
#
# 本物の VPS で初めて確かめるとき（リリースのタグでない main などを入れる。顧客を入れる前だけ）:
#   setup.sh --allow-untagged

set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
REPO_DIR=$(cd "$SCRIPT_DIR/../.." && pwd)
RENDER="$SCRIPT_DIR/../onsite/render.mjs"
KEEP_ENV="$SCRIPT_DIR/../onsite/keep-env.mjs"
ETC_DIR=/etc/m2office
CONF="$ETC_DIR/setup.conf"
ENV_FILE="$ETC_DIR/m2office.env"
RELEASE_DIR="$REPO_DIR/dist-release"
DATA_DIR=/var/lib/m2office
LOG_DIR=/var/log/m2office
CADDY_LOG_DIR=/var/log/caddy
SITE_DIR=/var/www/m2office-site
SERVICE_USER=m2office
NODE_MAJOR=24
PG_MAJOR=17
API_PORT=3101
OPS_PORT=3102
SIGNUP_PORT=3103
WG_NETWORK_DEFAULT=10.66.0.0/24
WG_PORT=51820
# 社外バックアップ（第20.4.6節「控え」）。鍵と合言葉は root だけ（pgBackRest の設定と鍵は postgres も読む）。
# 鍵は postgres が入れる /etc/pgbackrest に置く（/etc/m2office は M2Office の利用者だけが入れるため、postgres は中の鍵を読めない）
GCS_KEY=/etc/pgbackrest/gcs-key.json
OLD_GCS_KEY="$ETC_DIR/backup/gcs-key.json"
BACKUP_ENV="$ETC_DIR/backup.env"
PGBR_CONF=/etc/pgbackrest/pgbackrest.conf
PG_ARCHIVE_CONF="/etc/postgresql/17/main/conf.d/m2office-archive.conf"
# PostgreSQL のメモリの割り当て（第20.4.6節「資源の配分」）
PG_MEMORY_CONF="/etc/postgresql/17/main/conf.d/m2office-memory.conf"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
info() { printf '  %s\n' "$*"; }
warn() { printf '  \033[33m注意:\033[0m %s\n' "$*"; }
die() { printf '\n\033[31mエラー:\033[0m %s\n' "$*" >&2; exit 1; }

# 画面に出さない値（鍵・シークレット）は ask_secret で尋ねる
. "$SCRIPT_DIR/../shared/ask-secret.sh"

# 答えを尋ねる。ask 変数名 "問い" 既定。Enter は既定のまま、「-」は空にする（入れた答えを外すため）
ask() {
  local name=$1 question=$2 def=${3:-} reply
  printf '  %s [%s]: ' "$question" "$def"
  IFS= read -r reply
  [ -z "$reply" ] && reply=$def
  [ "$reply" = - ] && reply=''
  printf -v "$name" '%s' "$reply"
}

rand_hex() { openssl rand -hex "$1"; }

# m2office.env から 1 つの値を読む（root と m2office だけが読めるので sudo）。無ければ空。
env_value() {
  sudo test -f "$ENV_FILE" || { echo ''; return; }
  sudo grep -E "^$1=" "$ENV_FILE" 2>/dev/null | head -1 | cut -d= -f2- || true
}

# ---- 答えのファイルから雛形を埋める（--render-only でも本番でも使う） ----
render_all() {
  local answers=$1 out=$2 node=$3
  mkdir -p "$out/systemd"
  "$node" "$RENDER" "$answers" "$SCRIPT_DIR/m2office.env.template" "$out/m2office.env"
  "$node" "$RENDER" "$answers" "$SCRIPT_DIR/Caddyfile.template" "$out/Caddyfile"
  "$node" "$RENDER" "$answers" "$SCRIPT_DIR/crowdsec/acquis-m2office.yaml" "$out/acquis-m2office.yaml"
  local f
  for f in "$SCRIPT_DIR"/systemd/*.service; do
    "$node" "$RENDER" "$answers" "$f" "$out/systemd/$(basename "$f")"
  done
}

# Cloudflare を前に置くかどうかで、Caddyfile に入れる段を決める（第20.4.6節「Cloudflare をあとから前に置く」）
cloudflare_parts() {
  if [ "${CLOUDFLARE_FRONT:-no}" = yes ]; then
    CLOUDFLARE_SNIPPET=$(sed 's/\t/\\t/g' "$SCRIPT_DIR/cloudflare-front.caddy" | awk '{printf "%s\\n", $0}')
    CLOUDFLARE_GLOBAL='\tservers {\n\t\ttrusted_proxies static 173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22 2400:cb00::/32 2606:4700::/32 2803:f800::/32 2405:b500::/32 2405:8100::/32 2a06:98c0::/29 2c0f:f248::/32\n\t\tclient_ip_headers CF-Connecting-IP\n\t}'
  else
    # Cloudflare を前に置いていないときは、何も断らない段にする（どのサイトも同じ import のままにするため）
    CLOUDFLARE_SNIPPET='(cloudflare_only) {\n\tvars cloudflare_front no\n}'
    CLOUDFLARE_GLOBAL=''
  fi
}

# 紹介のページの公開前の確認（第23.3.1節）。ハッシュが入っていれば、紹介のページの段で BASIC 認証の段を読み込む
site_preview_parts() {
  if [ -n "${SITE_PREVIEW_HASH:-}" ]; then
    SITE_PREVIEW_IMPORT='\t\timport site_preview_auth'
  else
    SITE_PREVIEW_IMPORT=''
  fi
}

if [ "${1:-}" = --render-only ]; then
  out=${2:?出力先を指定してください}; [ "${3:-}" = --answers ] || die '--answers <ファイル> を指定してください'
  answers=${4:?答えのファイルを指定してください}
  # 答えのファイルに CLOUDFLARE_FRONT があれば、その値で Cloudflare の段を作る
  CLOUDFLARE_FRONT=$(grep -E '^CLOUDFLARE_FRONT=' "$answers" | cut -d= -f2- || true)
  cloudflare_parts
  # 公開前の確認の答えが無ければ、空（公開）とみなす
  SITE_PREVIEW_USER=$(grep -E '^SITE_PREVIEW_USER=' "$answers" | cut -d= -f2- || true)
  SITE_PREVIEW_HASH=$(grep -E '^SITE_PREVIEW_HASH=' "$answers" | cut -d= -f2- || true)
  site_preview_parts
  tmp=$(mktemp); cp "$answers" "$tmp"
  # 答えのファイルの終わりに改行が無くても、足す行が前の行につながらないようにする
  printf '\n' >> "$tmp"
  printf "CLOUDFLARE_SNIPPET='%s'\nCLOUDFLARE_GLOBAL='%s'\n" "$CLOUDFLARE_SNIPPET" "$CLOUDFLARE_GLOBAL" >> "$tmp"
  printf "SITE_PREVIEW_USER=%s\nSITE_PREVIEW_HASH=%s\nSITE_PREVIEW_IMPORT='%s'\n" "$SITE_PREVIEW_USER" "$SITE_PREVIEW_HASH" "$SITE_PREVIEW_IMPORT" >> "$tmp"
  render_all "$tmp" "$out" "$(command -v node)"
  rm -f "$tmp"
  echo "雛形を埋めました: $out"
  exit 0
fi

# ---- 1. 確かめる ----
say 'M2Office（クラウドの形）を VPS に入れます'
[ "$(id -u)" -ne 0 ] || die 'root では走らせないでください。自分の名前の利用者で走らせます（要るところだけ sudo を使います）'
. /etc/os-release
[ "${ID:-}" = ubuntu ] && { [ "${VERSION_ID:-}" = 24.04 ] || [ "${VERSION_ID:-}" = 26.04 ]; } || die "Ubuntu 24.04 か 26.04 で走らせてください（いま: ${PRETTY_NAME:-不明}）"
sudo -v || die 'sudo が使えません'
tag=$(git -C "$REPO_DIR" describe --tags --exact-match 2>/dev/null || true)
if [[ "$tag" == v* ]]; then
  info "入れる版: $tag"
elif [ "${1:-}" = --allow-untagged ]; then
  warn "リリースのタグではない版を入れます（$(git -C "$REPO_DIR" rev-parse --short HEAD)）。確かめのためだけに使い、顧客を入れる前にタグに切り替えてください"
else
  die "リリースのタグ（v で始まる版）を取ってきてください（いま: $(git -C "$REPO_DIR" rev-parse --short HEAD)）"
fi
# 言語の設定が日本語でも同じ表示で確かめる（ufw は「状態: アクティブ」と出すため）
sudo LC_ALL=C ufw status | grep -q 'Status: active' || die 'ufw が有効ではありません。先に運営のマニュアル 第 12 章を終えてください'
ip link show wg0 >/dev/null 2>&1 || die 'WireGuard（wg0）がありません。先に運営のマニュアル 第 12 章の手順 8 を終えてください'

# ---- 2. 尋ねる（前の答えを既定にする） ----
sudo mkdir -p "$ETC_DIR" && sudo chmod 750 "$ETC_DIR"
# shellcheck disable=SC1090
sudo test -f "$CONF" && eval "$(sudo cat "$CONF")"
say '答えてください（[ ] の中が既定です）'
ask BASE_DOMAIN '会社のサブドメインの親のドメイン' "${BASE_DOMAIN:-m2office.net}"
ask ACME_EMAIL '証明書（Let'"'"'s Encrypt）の連絡先のメールアドレス' "${ACME_EMAIL:-}"
ask OPS_GOOGLE_DOMAIN 'マスター管理画面に入れる Google Workspace のドメイン（提携会社も入れるならカンマで並べる）' "${OPS_GOOGLE_DOMAIN:-}"
ask WG_NETWORK 'WireGuard の網（運営の画面を開ける範囲）' "${WG_NETWORK:-$WG_NETWORK_DEFAULT}"
ask WAF_ENGINE 'WAF の動き（DetectionOnly: 記録だけ ／ On: 止める）' "${WAF_ENGINE:-DetectionOnly}"
ask CLOUDFLARE_FRONT 'Cloudflare を前に置くか（大量の通信の攻撃を受けたときだけ yes）' "${CLOUDFLARE_FRONT:-no}"
ask BLOCK_COUNTRIES '通信を止める国（国の 2 文字をカンマで並べる。止めないなら none）' "${BLOCK_COUNTRIES:-CN,RU,KP}"
ask GEO_ALLOW '国で止めずに通す相手（アドレスか範囲をカンマで。無ければ空のまま。外すなら -）' "${GEO_ALLOW:-}"
ask DEMO_SUBDOMAIN '体験版の入口の名前（例 demo。使わないなら空のまま。外すなら -）' "${DEMO_SUBDOMAIN:-}"
ask SITE_PREVIEW_USER '紹介のページの公開前の確認の利用者の名前（公開しているなら空のまま。外すなら -）' "${SITE_PREVIEW_USER:-}"
ask SITE_PREVIEW_HASH 'そのパスワードのハッシュ（bcrypt。M2Office-site の scripts/basic-auth-hash.sh で作る。外すなら -）' "${SITE_PREVIEW_HASH:-}"
ask BACKUP_GCS_BUCKET '社外バックアップの Google Cloud Storage のバケットの名前（運営のマニュアル 第 13 章。まだなら空のまま。外すなら -）' "${BACKUP_GCS_BUCKET:-}"
if [ -n "$BACKUP_GCS_BUCKET" ]; then
  ask BACKUP_GCS_PROJECT 'そのバケットのある Google Cloud のプロジェクトの ID' "${BACKUP_GCS_PROJECT:-}"
  { sudo test -f "$GCS_KEY" || sudo test -f "$OLD_GCS_KEY"; } && key_def='（入っています。変えないなら Enter）' || key_def=''
  ask BACKUP_GCS_KEY_SOURCE "バックアップ用のサービスアカウントの鍵（JSON）を VPS に置いた場所${key_def}" ''
fi
GEMINI_API_KEY=$(env_value GEMINI_API_KEY)
ask_secret GEMINI_API_KEY 'Gemini の API の鍵（後でもよい。マスター管理画面でも入れられる）' "$GEMINI_API_KEY" gemini
GOOGLE_LOGIN_CLIENT_ID=$(env_value GOOGLE_LOGIN_CLIENT_ID)
ask GOOGLE_LOGIN_CLIENT_ID 'Google のログインの OAuth クライアントの ID（後でもよい）' "$GOOGLE_LOGIN_CLIENT_ID"
GOOGLE_LOGIN_CLIENT_SECRET=$(env_value GOOGLE_LOGIN_CLIENT_SECRET)
ask_secret GOOGLE_LOGIN_CLIENT_SECRET 'Google のログインの OAuth クライアントのシークレット' "$GOOGLE_LOGIN_CLIENT_SECRET"
# 警戒のときの知らせの受け口（仕様書 第23.8.7節「警戒のときの知らせ」）。URL に鍵が入るので、秘密として尋ね、画面に出さない
M2O_OPS_ALERT_WEBHOOK=$(env_value M2O_OPS_ALERT_WEBHOOK)
ask_secret M2O_OPS_ALERT_WEBHOOK '警戒を知らせる Google Chat か Slack の受け口（Webhook の URL。使わないなら空のまま。外すなら -）' "$M2O_OPS_ALERT_WEBHOOK"
[ -z "$M2O_OPS_ALERT_WEBHOOK" ] || [[ "$M2O_OPS_ALERT_WEBHOOK" =~ ^https://[^[:space:]]+$ ]] || die '警戒を知らせる受け口は https:// で始まる URL にしてください'
ask_secret ESTAT_APP_ID '国の統計（e-Stat）のアプリケーション ID（意思決定支援で使う。使わないなら空のまま。外すなら -）' "$(env_value ESTAT_APP_ID)"
[[ "$BASE_DOMAIN" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || die "ドメインの形が違います: $BASE_DOMAIN"
[[ "$ACME_EMAIL" == *@* ]] || die '証明書の連絡先のメールアドレスを入れてください'
# 運営者に許すドメイン（仕様書 第23.8.9節「提携会社の運営者」）。空白を除いて小文字にそろえ、1 つ以上を求める（空だと誰でも運営者に登録できてしまう）
OPS_GOOGLE_DOMAIN=$(printf '%s' "$OPS_GOOGLE_DOMAIN" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]' | sed -e 's/^,*//' -e 's/,*$//' -e 's/,,*/,/g')
[ -n "$OPS_GOOGLE_DOMAIN" ] || die 'マスター管理画面に入れる Google Workspace のドメインを 1 つ以上入れてください'
IFS=, read -ra ops_domains <<< "$OPS_GOOGLE_DOMAIN"
for d in "${ops_domains[@]}"; do [[ "$d" =~ ^[a-z0-9.-]+\.[a-z]+$ ]] || die "マスター管理画面に入れるドメインの形が違います: $d"; done
[ "$WAF_ENGINE" = DetectionOnly ] || [ "$WAF_ENGINE" = On ] || die 'WAF の動きは DetectionOnly か On です'
# 社外バックアップ（第20.4.6節「控え」）。バケットとプロジェクトの名前の形と、鍵のファイルを確かめる
if [ -n "$BACKUP_GCS_BUCKET" ]; then
  [[ "$BACKUP_GCS_BUCKET" =~ ^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$ ]] || die "バケットの名前の形が違います: $BACKUP_GCS_BUCKET"
  [[ "${BACKUP_GCS_PROJECT:-}" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]] || die "プロジェクトの ID の形が違います: ${BACKUP_GCS_PROJECT:-}"
  if [ -n "${BACKUP_GCS_KEY_SOURCE:-}" ]; then
    [ -f "$BACKUP_GCS_KEY_SOURCE" ] || die "鍵のファイルがありません: $BACKUP_GCS_KEY_SOURCE"
    grep -q '"type": *"service_account"' "$BACKUP_GCS_KEY_SOURCE" || die 'サービスアカウントの鍵（JSON）ではありません'
  else
    sudo test -f "$GCS_KEY" || sudo test -f "$OLD_GCS_KEY" || die 'バックアップ用のサービスアカウントの鍵（JSON）の場所を入れてください'
  fi
else
  BACKUP_GCS_PROJECT=''
fi
[ "$CLOUDFLARE_FRONT" = no ] || [ "$CLOUDFLARE_FRONT" = yes ] || die 'Cloudflare を前に置くかは yes か no です'
# 国で通信を止める（仕様書 第20.4.6節「国で通信を止める」）。国の 2 文字（ISO 3166）にそろえる
BLOCK_COUNTRIES=$(printf '%s' "$BLOCK_COUNTRIES" | tr -d '[:space:]' | tr '[:lower:]' '[:upper:]' | sed -e 's/^,*//' -e 's/,*$//' -e 's/,,*/,/g')
[ -n "$BLOCK_COUNTRIES" ] || die '通信を止める国を入れてください（止めないなら none）'
if [ "$BLOCK_COUNTRIES" != NONE ]; then
  IFS=, read -ra block_ccs <<< "$BLOCK_COUNTRIES"
  for c in "${block_ccs[@]}"; do [[ "$c" =~ ^[A-Z]{2}$ ]] || die "国は 2 文字の記号で入れてください（例 CN）: $c"; done
fi
GEO_ALLOW=$(printf '%s' "$GEO_ALLOW" | tr -d '[:space:]')
[[ "$GEO_ALLOW" =~ ^[0-9a-fA-F.:/,-]*$ ]] || die "国で止めずに通す相手は、アドレスか範囲をカンマで並べてください: $GEO_ALLOW"
# 体験版の入口（仕様書 第23.3.2節）。運営が使う決まった名前とは重ねない。お客様の会社が同じ名前を使っていれば、その会社はこの名前で開けなくなる
DEMO_SUBDOMAIN=$(printf '%s' "$DEMO_SUBDOMAIN" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]')
if [ -n "$DEMO_SUBDOMAIN" ]; then
  [[ "$DEMO_SUBDOMAIN" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || die "体験版の入口の名前の形が違います: $DEMO_SUBDOMAIN"
  case "$DEMO_SUBDOMAIN" in www|ops|signup|api|app|admin) die "体験版の入口に、運営が使う名前は使えません: $DEMO_SUBDOMAIN" ;; esac
fi
# 紹介のページの公開前の確認（第23.3.1節）。利用者の名前とハッシュは、両方入れるか、両方空にする（空なら公開）
SITE_PREVIEW_USER=$(printf '%s' "$SITE_PREVIEW_USER" | tr -d '[:space:]')
SITE_PREVIEW_HASH=$(printf '%s' "$SITE_PREVIEW_HASH" | tr -d '[:space:]')
if [ -n "$SITE_PREVIEW_USER" ] || [ -n "$SITE_PREVIEW_HASH" ]; then
  [ -n "$SITE_PREVIEW_USER" ] && [ -n "$SITE_PREVIEW_HASH" ] || die '公開前の確認の利用者の名前とハッシュは、両方入れてください（公開するなら、両方を - で外します）'
  [[ "$SITE_PREVIEW_USER" =~ ^[A-Za-z0-9._-]{1,64}$ ]] || die "公開前の確認の利用者の名前は、英数字と . _ - で入れてください: $SITE_PREVIEW_USER"
  [[ "$SITE_PREVIEW_HASH" =~ ^\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}$ ]] || die '公開前の確認のハッシュが bcrypt の形ではありません（パスワードそのものではなく、ハッシュを入れます）'
fi
# 秘密の値でない答えだけを残す（次の既定。公開前の確認のハッシュはパスワードではないので残す）
printf "BASE_DOMAIN='%s'\nACME_EMAIL='%s'\nOPS_GOOGLE_DOMAIN='%s'\nWG_NETWORK='%s'\nWAF_ENGINE='%s'\nCLOUDFLARE_FRONT='%s'\nBLOCK_COUNTRIES='%s'\nGEO_ALLOW='%s'\nDEMO_SUBDOMAIN='%s'\nSITE_PREVIEW_USER='%s'\nSITE_PREVIEW_HASH='%s'\nBACKUP_GCS_BUCKET='%s'\nBACKUP_GCS_PROJECT='%s'\n" \
  "$BASE_DOMAIN" "$ACME_EMAIL" "$OPS_GOOGLE_DOMAIN" "$WG_NETWORK" "$WAF_ENGINE" "$CLOUDFLARE_FRONT" "$BLOCK_COUNTRIES" "$GEO_ALLOW" "$DEMO_SUBDOMAIN" "$SITE_PREVIEW_USER" "$SITE_PREVIEW_HASH" "$BACKUP_GCS_BUCKET" "$BACKUP_GCS_PROJECT" | sudo tee "$CONF" >/dev/null
sudo chmod 600 "$CONF"

# ---- 3. ソフトを入れる（公式の置き場から。版の大きな数を固定する） ----
say 'ソフトを入れます（初めては数分かかります）'
sudo apt-get update -qq
sudo apt-get install -y -qq ca-certificates curl gnupg openssl git ffmpeg restic pgbackrest debian-keyring debian-archive-keyring apt-transport-https >/dev/null
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" != "$NODE_MAJOR" ]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | sudo bash - >/dev/null
  sudo apt-get install -y -qq nodejs >/dev/null
fi
info "Node.js: $(node -v)"
if ! dpkg -s "postgresql-$PG_MAJOR" >/dev/null 2>&1; then
  sudo apt-get install -y -qq postgresql-common >/dev/null
  sudo /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
  sudo apt-get install -y -qq "postgresql-$PG_MAJOR" "postgresql-$PG_MAJOR-pgvector" >/dev/null
fi
info "PostgreSQL: $(cd / && sudo -u postgres psql -tAc 'show server_version' | cut -d' ' -f1)"
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq caddy >/dev/null
fi
# WAF（Coraza）を組み込んだ Caddy にする。apt の更新で部品の無い Caddy に戻らないよう止める（Caddy の更新は caddy upgrade で行う）
if ! caddy list-modules 2>/dev/null | grep -q '^http.handlers.waf$'; then
  sudo caddy add-package github.com/corazawaf/coraza-caddy/v2 >/dev/null
fi
sudo apt-mark hold caddy >/dev/null
info "Caddy: $(caddy version | cut -d' ' -f1)（WAF を組み込み）"
if ! command -v cscli >/dev/null; then
  # CrowdSec の置き場には 26.04 用がまだ無いので、24.04（noble）用を使う（Go の単体のプログラムなのでそのまま動く）
  if [ "$VERSION_ID" = 26.04 ]; then
    curl -fsSL https://install.crowdsec.net | sudo env os=ubuntu dist=noble sh >/dev/null
  else
    curl -fsSL https://install.crowdsec.net | sudo sh >/dev/null
  fi
  sudo apt-get install -y -qq crowdsec >/dev/null
fi
# 止める役（サーバーのファイアウォールに入れる）は、本体が動いてから入れる（同時に入れると、本体への登録を飛ばして起動しないことがある）
dpkg -s crowdsec-firewall-bouncer-nftables >/dev/null 2>&1 || sudo apt-get install -y -qq crowdsec-firewall-bouncer-nftables >/dev/null
sudo cscli collections install crowdsecurity/caddy >/dev/null 2>&1 || true
info "CrowdSec: $(cscli version 2>&1 | grep -m1 -i version | awk '{print $NF}')"

# ---- 4. 専用の利用者と置き場 ----
say '専用の利用者と置き場を用意します'
id "$SERVICE_USER" >/dev/null 2>&1 || sudo useradd --system --home "$DATA_DIR" --shell /usr/sbin/nologin "$SERVICE_USER"
sudo install -d -m 750 -o "$SERVICE_USER" -g "$SERVICE_USER" "$DATA_DIR" "$DATA_DIR/files" "$DATA_DIR/machine" "$LOG_DIR"
# 設定の置き場は m2office の組にも入れる（移行を m2office で走らせるため。setup.conf は root だけが読める 600 のまま）
sudo chown root:"$SERVICE_USER" "$ETC_DIR"
sudo install -d -m 755 -o root -g root "$SITE_DIR"
sudo install -d -m 750 -o caddy -g caddy "$CADDY_LOG_DIR"
if [ ! -f "$SITE_DIR/index.html" ]; then
  printf '<!doctype html><meta charset="utf-8"><title>M2Office</title><p>M2Office</p>\n' | sudo tee "$SITE_DIR/index.html" >/dev/null
fi

# ---- 5. 秘密の値（サーバーの上で作る。前に作ったものは変えない） ----
SECRET_KEY=$(env_value M2OFFICE_SECRET_KEY); [ -n "$SECRET_KEY" ] || SECRET_KEY=$(rand_hex 32)
DB_OWNER_PASSWORD=$(env_value MIGRATION_DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#'); [ -n "$DB_OWNER_PASSWORD" ] || DB_OWNER_PASSWORD=$(rand_hex 24)
DB_APP_PASSWORD=$(env_value DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#'); [ -n "$DB_APP_PASSWORD" ] || DB_APP_PASSWORD=$(rand_hex 24)
DB_OPS_PASSWORD=$(env_value OPS_DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#'); [ -n "$DB_OPS_PASSWORD" ] || DB_OPS_PASSWORD=$(rand_hex 24)
DB_SIGNUP_PASSWORD=$(env_value SIGNUP_DATABASE_URL | sed -E 's#^postgres://[^:]+:([^@]+)@.*#\1#'); [ -n "$DB_SIGNUP_PASSWORD" ] || DB_SIGNUP_PASSWORD=$(rand_hex 24)
# 業務を同時に動かす数は、設定のファイルで変えた値を残す（尋ねない。空なら既定）
RUN_LANES=$(env_value RUN_LANES)
RUN_LANES_PER_TENANT=$(env_value RUN_LANES_PER_TENANT)
SIGNUP_SECRET=$(env_value SIGNUP_SECRET); [ -n "$SIGNUP_SECRET" ] || SIGNUP_SECRET=$(rand_hex 32)

# ---- 6. 設定のファイルを雛形から作る ----
say '設定のファイルを作ります'
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cloudflare_parts
site_preview_parts
answers="$work/answers"
umask 077
cat > "$answers" <<ANSWERS
BASE_DOMAIN=$BASE_DOMAIN
ACME_EMAIL=$ACME_EMAIL
OPS_GOOGLE_DOMAIN=$OPS_GOOGLE_DOMAIN
WG_NETWORK=$WG_NETWORK
WAF_ENGINE=$WAF_ENGINE
CLOUDFLARE_FRONT=$CLOUDFLARE_FRONT
DEMO_SUBDOMAIN=$DEMO_SUBDOMAIN
RUN_LANES=$RUN_LANES
RUN_LANES_PER_TENANT=$RUN_LANES_PER_TENANT
CLOUDFLARE_SNIPPET='$CLOUDFLARE_SNIPPET'
CLOUDFLARE_GLOBAL='$CLOUDFLARE_GLOBAL'
SITE_PREVIEW_USER=$SITE_PREVIEW_USER
SITE_PREVIEW_HASH=$SITE_PREVIEW_HASH
SITE_PREVIEW_IMPORT='$SITE_PREVIEW_IMPORT'
GEMINI_API_KEY=$GEMINI_API_KEY
GOOGLE_LOGIN_CLIENT_ID=$GOOGLE_LOGIN_CLIENT_ID
GOOGLE_LOGIN_CLIENT_SECRET=$GOOGLE_LOGIN_CLIENT_SECRET
M2O_OPS_ALERT_WEBHOOK=$M2O_OPS_ALERT_WEBHOOK
ESTAT_APP_ID=$ESTAT_APP_ID
SECRET_KEY=$SECRET_KEY
DB_OWNER_PASSWORD=$DB_OWNER_PASSWORD
DB_APP_PASSWORD=$DB_APP_PASSWORD
DB_OPS_PASSWORD=$DB_OPS_PASSWORD
DB_SIGNUP_PASSWORD=$DB_SIGNUP_PASSWORD
SIGNUP_SECRET=$SIGNUP_SECRET
RELEASE_DIR=$RELEASE_DIR
DATA_DIR=$DATA_DIR
LOG_DIR=$LOG_DIR
CADDY_LOG_DIR=$CADDY_LOG_DIR
SITE_DIR=$SITE_DIR
API_PORT=$API_PORT
OPS_PORT=$OPS_PORT
SIGNUP_PORT=$SIGNUP_PORT
ANSWERS
umask 022
render_all "$answers" "$work/out" "$(command -v node)"
# 手で足した行（尋ねない設定）を、前のファイルから写す。読めなければ、前のファイルを替えずに止まる
if sudo test -f "$ENV_FILE"; then
  sudo cat "$ENV_FILE" > "$work/env.before" || die "いまの設定（${ENV_FILE}）を読めません"
  kept=$("$(command -v node)" "$KEEP_ENV" "$work/env.before" "$work/out/m2office.env") || die '手で足した設定の行を写せません'
  [ -z "$kept" ] || info "手で足した行を残しました: ${kept}"
fi
sudo install -m 640 -o root -g "$SERVICE_USER" "$work/out/m2office.env" "$ENV_FILE"
info "設定: $ENV_FILE"

# ---- 7. データベース ----
say 'データベースを用意します'
# postgres の利用者は自分の家の置き場に入れないので、/ から走らせる
pg() { (cd / && sudo -u postgres psql -v ON_ERROR_STOP=1 -qtA "$@"); }
if [ "$(pg -c "select 1 from pg_roles where rolname = 'm2office'")" != 1 ]; then
  pg -c "create role m2office login createrole password '$DB_OWNER_PASSWORD'"
else
  pg -c "alter role m2office login createrole password '$DB_OWNER_PASSWORD'"
fi
[ "$(pg -c "select 1 from pg_database where datname = 'm2office'")" = 1 ] || pg -c 'create database m2office owner m2office encoding utf8'
# 拡張は管理者の権限で入れる（移行の「create extension if not exists」は入っていれば何もしない）
pg -d m2office -c 'create extension if not exists vector' -c 'create extension if not exists btree_gist'
info 'データベース m2office（127.0.0.1 だけ）'
# メモリの割り当て。入れるのは初めてのときだけで、運営が手で直した値は残す。メモリが小さいサーバーでは、初期値のまま使う
mem_mb=$(awk '/^MemTotal:/ { print int($2 / 1024) }' /proc/meminfo)
if sudo test -f "$PG_MEMORY_CONF"; then
  info "データベースのメモリの割り当て: いまの設定のまま（${PG_MEMORY_CONF}）"
elif [ "$mem_mb" -lt 3500 ]; then
  info "データベースのメモリの割り当て: 初期値のまま（サーバーのメモリが ${mem_mb} MB のため）"
else
  sudo install -m 644 -o postgres -g postgres "$SCRIPT_DIR/postgres/m2office-memory.conf" "$PG_MEMORY_CONF"
  info 'PostgreSQL を起動し直します（メモリの割り当てを入れるため。数秒止まります）'
  sudo systemctl restart postgresql || true
  for _ in $(seq 1 30); do (cd / && sudo -u postgres pg_isready -q) && break; sleep 1; done
  if ! (cd / && sudo -u postgres pg_isready -q); then
    sudo rm -f "$PG_MEMORY_CONF"
    sudo systemctl restart postgresql
    die 'メモリの割り当てを入れると PostgreSQL が起動しないため、外して戻しました。理由は /var/log/postgresql を見てください'
  fi
  info "データベースのメモリの割り当てを入れました（shared_buffers $(pg -c 'show shared_buffers')）"
fi

# ---- 8. 組み立てと移行 ----
say '本番の組み立てを作ります（数分かかります）'
(cd "$REPO_DIR" && npm ci --no-audit --no-fund >/dev/null && npm run build:release -- --install >/dev/null)
info "組み立てました: $RELEASE_DIR"
say 'データベースの形を最新にします'
(cd / && sudo -u "$SERVICE_USER" node --env-file="$ENV_FILE" "$REPO_DIR/scripts/migrate.mjs" | tail -1)

# ---- 8.5 社外バックアップ（Google Cloud Storage。第20.4.6節「控え」、ADR-0120） ----
backup_secret() { sudo grep -E "^$1=" "$2" 2>/dev/null | head -1 | cut -d= -f2- || true; }
if [ -n "$BACKUP_GCS_BUCKET" ]; then
  say '社外バックアップ（Google Cloud Storage）を用意します'
  sudo install -d -m 750 -o root -g postgres /etc/pgbackrest
  if [ -n "${BACKUP_GCS_KEY_SOURCE:-}" ]; then
    sudo install -m 640 -o root -g postgres "$BACKUP_GCS_KEY_SOURCE" "$GCS_KEY"
    info "鍵を入れました: ${GCS_KEY}（置いた $BACKUP_GCS_KEY_SOURCE は消してください）"
  fi
  # v0.28.0 までの置き場（postgres が読めない）に鍵があれば移す。当座のしのぎで postgres に /etc/m2office を通らせていれば外す
  if sudo test -f "$OLD_GCS_KEY"; then
    sudo test -f "$GCS_KEY" || sudo install -m 640 -o root -g postgres "$OLD_GCS_KEY" "$GCS_KEY"
    sudo rm -f "$OLD_GCS_KEY"; sudo rmdir "$ETC_DIR/backup" 2>/dev/null || true
    sudo setfacl -x u:postgres "$ETC_DIR" 2>/dev/null || true
    info "鍵を移しました: ${GCS_KEY}"
  fi
  # 暗号化の合言葉は、初めてのときだけサーバーの上で作る（変えると前のバックアップを開けなくなる）
  RESTIC_PASS=$(backup_secret RESTIC_PASSWORD "$BACKUP_ENV"); [ -n "$RESTIC_PASS" ] || RESTIC_PASS=$(rand_hex 32)
  PGBR_PASS=$(backup_secret repo1-cipher-pass "$PGBR_CONF"); [ -n "$PGBR_PASS" ] || PGBR_PASS=$(rand_hex 32)
  umask 077
  printf '# 社外バックアップ（setup.sh が作る。root だけが読める。仕様書 第20.4.6節）\nRESTIC_REPOSITORY=gs:%s:/restic\nRESTIC_PASSWORD=%s\nRESTIC_CACHE_DIR=/var/cache/m2office-restic\nGOOGLE_PROJECT_ID=%s\nGOOGLE_APPLICATION_CREDENTIALS=%s\nM2O_FILES_DIR=%s/files\n' \
    "$BACKUP_GCS_BUCKET" "$RESTIC_PASS" "$BACKUP_GCS_PROJECT" "$GCS_KEY" "$DATA_DIR" > "$work/backup.env"
  printf '[global]\nrepo1-type=gcs\nrepo1-gcs-bucket=%s\nrepo1-gcs-key=%s\nrepo1-gcs-key-type=service\nrepo1-path=/pgbackrest\nrepo1-cipher-type=aes-256-cbc\nrepo1-cipher-pass=%s\nrepo1-retention-full-type=time\nrepo1-retention-full=14\ncompress-type=zst\nstart-fast=y\nprocess-max=2\nlog-level-console=warn\nlog-level-file=info\n\n[m2office]\npg1-path=/var/lib/postgresql/17/main\n' \
    "$BACKUP_GCS_BUCKET" "$GCS_KEY" "$PGBR_PASS" > "$work/pgbackrest.conf"
  umask 022
  sudo install -m 600 -o root -g root "$work/backup.env" "$BACKUP_ENV"
  sudo install -m 640 -o root -g postgres "$work/pgbackrest.conf" "$PGBR_CONF"
  sudo install -d -m 770 -o postgres -g postgres /var/log/pgbackrest /var/spool/pgbackrest
  # 変更の記録（WAL）を絶えず送る。5 分ごとに区切って送るので、失うのは直前の数分まで。初めて入れたときだけ PostgreSQL を起動し直す
  printf "# 社外バックアップ（setup.sh が作る。仕様書 第20.4.6節「控え」）\narchive_mode = on\narchive_command = 'pgbackrest --stanza=m2office archive-push %%p'\narchive_timeout = 300\nwal_level = replica\n" > "$work/archive.conf"
  if ! sudo cmp -s "$work/archive.conf" "$PG_ARCHIVE_CONF"; then
    sudo install -m 644 -o postgres -g postgres "$work/archive.conf" "$PG_ARCHIVE_CONF"
    info 'PostgreSQL を起動し直します（変更の記録を送る設定を入れるため。数秒止まります）'
    sudo systemctl restart postgresql
    for _ in $(seq 1 30); do (cd / && sudo -u postgres pg_isready -q) && break; sleep 1; done
  fi
  # 置き場を作り（何度走らせてもよい）、送れることを確かめる。送れないまま archive_mode を入れておくと、
  # 送れなかった変更の記録がサーバーの中にたまり続けてディスクを埋めるので、送る設定を外して戻す
  # 失敗したら pgBackRest の言う理由を出す（合言葉と鍵は pgBackRest が伏せる）
  if pgbr_out=$(cd / && sudo -u postgres pgbackrest --stanza=m2office stanza-create 2>&1 && sudo -u postgres pgbackrest --stanza=m2office check 2>&1); then
    info 'データベースの変更の記録を送れることを確かめました'
  else
    sudo rm -f "$PG_ARCHIVE_CONF"
    sudo systemctl restart postgresql
    pgbr_why=$(printf '%s\n' "$pgbr_out" | { grep -E 'ERROR|WARN' || true; } | tail -3 | sed -E 's/^[0-9-]+ [0-9:.]+ P[0-9]+ +//')
    die "データベースのバックアップを Google Cloud Storage へ送れません。送る設定を外して戻しました。バケットの名前・鍵・権限を確かめて走らせ直してください（理由: ${pgbr_why:-pgBackRest が理由を出しませんでした。/var/log/pgbackrest を見てください}）"
  fi
  sudo install -d -m 700 /var/cache/m2office-restic
  if sudo bash -c "set -a; . '$BACKUP_ENV'; restic cat config" >/dev/null 2>&1; then
    info 'ファイルのバックアップの置き場はできています'
  else
    sudo bash -c "set -a; . '$BACKUP_ENV'; restic init" >/dev/null 2>&1 && info 'ファイルのバックアップの暗号化した置き場を作りました' \
      || warn 'ファイルのバックアップの置き場を作れませんでした（バケットの名前と鍵の権限を確かめてください）'
  fi
  sudo install -m 755 "$SCRIPT_DIR/backup/m2office-backup.sh" /usr/local/sbin/m2office-backup
  for u in m2office-backup.service m2office-backup.timer; do sudo install -m 644 "$SCRIPT_DIR/backup/$u" "/etc/systemd/system/$u"; done
  sudo systemctl daemon-reload
  sudo systemctl enable --now m2office-backup.timer >/dev/null 2>&1
  info '毎晩 2 時すぎに取ります。いま取るなら: sudo systemctl start m2office-backup（結果は sudo m2office-backup --status）'
fi

# ---- 9. 動かす ----
say 'M2Office を動かします'
for f in "$work"/out/systemd/*.service; do sudo install -m 644 "$f" "/etc/systemd/system/$(basename "$f")"; done
sudo systemctl daemon-reload
for s in m2office-api m2office-worker m2office-ops m2office-signup; do sudo systemctl enable "$s" >/dev/null 2>&1; sudo systemctl restart "$s"; done
sudo install -m 644 "$work/out/Caddyfile" /etc/caddy/Caddyfile
sudo -u caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1 || die 'Caddy の設定が通りません（sudo -u caddy caddy validate --config /etc/caddy/Caddyfile で理由を見てください）'
sudo systemctl enable caddy >/dev/null 2>&1; sudo systemctl reload-or-restart caddy
# WAF の記録は Caddy の入れ替えの外なので、logrotate で毎日入れ替えて 8 日分を残す（第20.4.6節「ログ」。稼働状況の集める仕組みが 7 日分を読み、
# 週に 1 回の見直しに足りる。道や問い合わせの部分が残りうるので長くは持たない。WAF は開いたまま書くので、写して空にする）
printf '%s/waf-audit.log {\n\tdaily\n\trotate 8\n\tmaxage 8\n\tcompress\n\tdelaycompress\n\tmissingok\n\tnotifempty\n\tcopytruncate\n\tsu caddy caddy\n}\n' "$CADDY_LOG_DIR" | sudo tee /etc/logrotate.d/m2office-waf >/dev/null
sudo install -d -m 755 /etc/crowdsec/acquis.d
sudo install -m 644 "$work/out/acquis-m2office.yaml" /etc/crowdsec/acquis.d/m2office.yaml
sudo systemctl restart crowdsec
# 止める役が本体に登録され、動いていること。無ければ登録し直して起動する（2026-10-29 に実機で、登録が無く一度も動いていなかった）
BOUNCER=crowdsec-firewall-bouncer
for _ in $(seq 1 30); do sudo cscli lapi status >/dev/null 2>&1 && break; sleep 1; done
if ! systemctl is-active --quiet "$BOUNCER" || ! sudo cscli bouncers list -o raw | grep -q "^$BOUNCER"; then
  sudo cscli bouncers delete "$BOUNCER" >/dev/null 2>&1 || true
  key=$(sudo cscli bouncers add "$BOUNCER" -o raw)
  sudo sed -i "s|^api_key:.*|api_key: $key|" "/etc/crowdsec/bouncers/$BOUNCER.yaml"
  unset key
  sudo systemctl enable "$BOUNCER" >/dev/null 2>&1
  sudo systemctl restart "$BOUNCER"
fi
# 80・443 を開ける（WireGuard の UDP と、網の中の SSH は第 12 章で開けてある）
sudo ufw allow 80/tcp >/dev/null && sudo ufw allow 443/tcp >/dev/null

# 国で通信を止める（仕様書 第20.4.6節「国で通信を止める」）。nftables の専用の表に入れ、週に 1 回一覧を取り直す
# nftables.service は有効にしない（/etc/nftables.conf の「全部を消す」で ufw と CrowdSec の表まで消えるため）。表は専用のサービスで入れる
say '国で通信を止めます'
command -v nft >/dev/null 2>&1 || sudo apt-get install -y -qq nftables >/dev/null
printf "BLOCK_COUNTRIES='%s'\nGEO_ALLOW='%s'\n" "$BLOCK_COUNTRIES" "$GEO_ALLOW" | sudo tee "$ETC_DIR/geo.conf" >/dev/null
sudo chmod 644 "$ETC_DIR/geo.conf"
sudo install -m 755 "$SCRIPT_DIR/geo/m2office-geo-update.sh" /usr/local/sbin/m2office-geo-update
for u in m2office-geo.service m2office-geo-update.service m2office-geo-update.timer; do sudo install -m 644 "$SCRIPT_DIR/geo/$u" "/etc/systemd/system/$u"; done
sudo systemctl daemon-reload
sudo systemctl enable m2office-geo.service m2office-geo-update.timer >/dev/null 2>&1
sudo systemctl start m2office-geo-update.timer
[ "$BLOCK_COUNTRIES" = NONE ] || info '国のアドレスの一覧を取ります（1〜2 分）'
sudo /usr/local/sbin/m2office-geo-update >/dev/null || warn '国のアドレスの一覧を取れませんでした。前の一覧があれば、それで止め続けます。後で sudo m2office-geo-update で取り直してください'

# 入口の守りと VPN の様子を集める（仕様書 第23.8.7節「ネットワークの様子」）。root でないと読めない数だけを 5 分ごとにファイルに書き、
# 運営の画面の「稼働状況」の「セキュリティ」に出す（運営の API に root の権限を持たせない）
say '入口の守りと VPN の様子を集める仕組みを入れます'
sudo install -d -m 755 /usr/local/lib/m2office
sudo install -m 644 "$SCRIPT_DIR/edge/m2office-edge-status.mjs" /usr/local/lib/m2office/m2office-edge-status.mjs
for u in m2office-edge-status.service m2office-edge-status.timer; do sudo install -m 644 "$SCRIPT_DIR/edge/$u" "/etc/systemd/system/$u"; done
sudo systemctl daemon-reload
sudo systemctl enable --now m2office-edge-status.timer >/dev/null 2>&1
sudo systemctl start m2office-edge-status.service || warn '入口の守りと VPN の様子を集められませんでした（journalctl -u m2office-edge-status -n 20）'

# ---- 10. 確かめる ----
say '動きを確かめます'
ok=0
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1 && { ok=1; break; }; sleep 1; done
[ "$ok" = 1 ] && info 'API: 動いています' || warn 'API が答えません（journalctl -u m2office-api -n 50 を見てください）'
curl -fsS "http://127.0.0.1:$SIGNUP_PORT/health" >/dev/null 2>&1 && info '申し込みの口: 動いています' || warn '申し込みの口が答えません'
curl -fsS "http://127.0.0.1:$OPS_PORT/health" >/dev/null 2>&1 && info '運営の API: 動いています' || warn '運営の API が答えません（journalctl -u m2office-ops -n 50）'
systemctl is-active --quiet m2office-worker && info 'ワーカー: 動いています' || warn 'ワーカーが動いていません（journalctl -u m2office-worker -n 50）'
systemctl is-active --quiet caddy && info 'Caddy: 動いています' || warn 'Caddy が動いていません（journalctl -u caddy -n 50）'
systemctl is-active --quiet crowdsec && info 'CrowdSec: 動いています' || warn 'CrowdSec が動いていません（journalctl -u crowdsec -n 50）'
sleep 3
if systemctl is-active --quiet "$BOUNCER" && sudo cscli bouncers list -o raw | grep -q "^$BOUNCER"; then
  info 'CrowdSec の止める役: 動いています（決めた相手をサーバーのファイアウォールで止める）'
else
  warn 'CrowdSec の止める役が動いていません。攻撃する相手を見つけても止められません（journalctl -u crowdsec-firewall-bouncer -n 50）'
fi
if [ "$BLOCK_COUNTRIES" = NONE ]; then
  info '国で通信を止める: 止めていません（止める国が none）'
elif sudo nft list table inet m2office_geo >/dev/null 2>&1; then
  sudo /usr/local/sbin/m2office-geo-update --status | sed 's/^/  国で通信を止める: /'
else
  warn '国で通信を止める表が入っていません（sudo m2office-geo-update で入れ、journalctl -u m2office-geo-update で理由を見てください）'
fi
if ss -tln | grep -E "0\.0\.0\.0:($API_PORT|$OPS_PORT|$SIGNUP_PORT)|\[::\]:($API_PORT|$OPS_PORT|$SIGNUP_PORT)" >/dev/null; then
  warn 'API がサーバーの外でも待ち受けています（M2O_LISTEN_HOST を確かめてください）'
else
  info 'API と運営の API は 127.0.0.1 だけで待ち受けています'
fi

say '残りの作業'
info "1. Xserver の DNS に、${BASE_DOMAIN}・www・*.$BASE_DOMAIN の A の記録（この VPS の IP）を作る"
info '2. Xserver の管理画面のパケットフィルターで、TCP 80・443 を開ける（UDP 51820 は第 12 章で開けてある）'
info "3. 開けたら https://$BASE_DOMAIN を開いて確かめる。運営者の端末の hosts に「10.66.0.1 ops.${BASE_DOMAIN}」を足し、WireGuard を入れて https://ops.$BASE_DOMAIN を開く"
info '4. Google のログインの OAuth クライアントに、戻り先（m2office.env の GOOGLE_LOGIN_REDIRECT_URI と OPS_GOOGLE_REDIRECT_URI と SIGNUP_GOOGLE_REDIRECT_URI）を登録する'
info "   最初の運営管理者を作る: cd / && sudo -u $SERVICE_USER node --env-file=$ENV_FILE $REPO_DIR/scripts/create-operator.mjs --email <アドレス> --name <名前> --role admin"
[ -n "$SITE_PREVIEW_HASH" ] && info "紹介のページは公開前の確認の BASIC 認証で守っています（利用者 ${SITE_PREVIEW_USER}）。公開するときは、利用者の名前とハッシュを - で外して走らせ直す"
[ "$WAF_ENGINE" = DetectionOnly ] && info '5. WAF は記録だけです。誤りが無いことを確かめたら、WAF の動きを On にして走らせ直す'
if [ -n "$BACKUP_GCS_BUCKET" ]; then
  printf '  紙の写しに書き写す社外バックアップの合言葉を、いま画面に出しますか [y/N]: '
  IFS= read -r show
  if [ "$show" = y ] || [ "$show" = Y ]; then
    info "バケット: ${BACKUP_GCS_BUCKET}（プロジェクト ${BACKUP_GCS_PROJECT}）"
    info "データベースのバックアップの合言葉（pgBackRest）: $PGBR_PASS"
    info "ファイルのバックアップの合言葉（restic）: $RESTIC_PASS"
    # 戻したデータベースの中の預かった鍵（Google の接続など）は、この鍵で開く（第 17 章「新しい VPS に戻す」）
    info "預かった鍵を開ける鍵（M2OFFICE_SECRET_KEY）: $SECRET_KEY"
    info 'これが無いと、サーバーをなくしたときにバックアップを開けません。運営が紙に書き写して保管し、画面を消してください。提携先には渡しません'
  fi
else
  info '社外バックアップはまだ入れていません。運営のマニュアル 第 13 章で Google Cloud を用意し、バケットの名前を答えて走らせ直してください'
fi
info '更新は update.sh で入れます。夜の自動の更新は、まだ入れません（タグへの署名を始める v1.0 から）'
