#!/bin/bash
# @file ローカルの形の更新（仕様書 第8.6.4節、ADR-0077）。署名つきのリリースのタグを取ってきて、組み立て直して入れる。
#
# 使い方:
#   sudo deploy/onsite/update.sh                  # いちばん新しいリリースのタグを入れる（技術者が手で）
#   sudo deploy/onsite/update.sh --tag v0.19.0    # 決めたタグを入れる
#   sudo deploy/onsite/update.sh --check          # 新しいタグがあるかと、その署名だけを見る
#   sudo deploy/onsite/update.sh --allow-unsigned # 署名の鍵が入っていないサーバーで、手で入れる（自動では使えない）
#   （夜の自動の更新は launchd が --auto で呼ぶ。会社の管理者が「サーバー」で止めていれば飛ばす。
#     入れるのは 1 桁目が同じ版だけ。1 桁目が上がった版は「サーバー」に出し、技術者が更新情報を読んでから手で入れる。ADR-0224）
#
# 流れ: タグを取る → 署名を確かめる → バックアップを取る → 止める → 切り替えて組み立て直す → データベースの移行 → 動かす → 確かめる。
# 確かめに失敗したら、前のタグと更新の前のバックアップに戻し、結果を「サーバー」の置き場の update.json に書く（ワーカーが会社の管理者に知らせる）。

set -uo pipefail

# 走っている間に自分自身（リポジトリの中のこのファイル）が入れ替わるため、写しに移って走る
if [ -z "${M2O_UPDATE_COPY:-}" ]; then
  copy=$(mktemp -t m2o-update); cp "$0" "$copy"
  M2O_UPDATE_COPY=1 exec /bin/bash "$copy" "$@"
fi

AUTO=0; CHECK=0; ALLOW_UNSIGNED=0; WANT=''; CONF=''
while [ $# -gt 0 ]; do
  case "$1" in
    --auto) AUTO=1 ;;
    --check) CHECK=1 ;;
    --allow-unsigned) ALLOW_UNSIGNED=1 ;;
    --tag) WANT=${2:-}; shift ;;
    --config) CONF=${2:-}; shift ;;
    *) echo "知らない指定: $1" >&2; exit 2 ;;
  esac
  shift
done
[ "$(id -u)" -eq 0 ] || { echo '管理者の権限（sudo）で走らせてください' >&2; exit 1; }
CONF=${CONF:-/Library/M2Office/setup.conf}
[ -f "$CONF" ] || { echo "答えのファイルがありません: ${CONF}（先に setup.sh を走らせてください）" >&2; exit 1; }
# shellcheck disable=SC1090
. "$CONF"

MACHINE_DIR="$DATA_DIR/machine"
NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)
OWNER=$(stat -f %Su "$REPO_DIR")
log() { printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
as_owner() { sudo -H -u "$OWNER" env PATH="$NPM_DIR:/usr/bin:/bin:/usr/sbin:/sbin" "$@"; }
git_() { as_owner git -C "$REPO_DIR" "$@"; }

# タグの署名を確かめる。$1 はタグの名前、$2 は鍵の一覧（allowed_signers）。
# 署名の中に書かれた名前も見る（署名のある古いタグを、新しい番号の名前で置き直されたものを入れないため）。
# 鍵の一覧の置き場は、リポジトリの持ち主から読めないことがあるので、読める写しを渡す
tag_signed() {
  local tag=$1 list ok=1
  list=$(mktemp /tmp/m2o-signers.XXXXXX) || return 1
  if cat "$2" > "$list" && chmod 644 "$list" \
    && git_ -c gpg.format=ssh -c "gpg.ssh.allowedSignersFile=$list" verify-tag "refs/tags/$tag" >/dev/null 2>&1 \
    && [ "$(git_ for-each-ref --format='%(tag)' "refs/tags/$tag")" = "$tag" ]; then ok=0; fi
  rm -f "$list"
  return $ok
}

# 入れる版を選ぶ。標準入力はタグの一覧（新しい順）。自動のときは、いまの版と 1 桁目が同じものだけから選ぶ
pick_tag() {
  local auto=$1 current=$2 tags
  tags=$(grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$')
  if [ "$auto" = 1 ]; then tags=$(printf '%s\n' "$tags" | grep -E "^${current%%.*}\."); fi
  printf '%s\n' "$tags" | head -1
}

# 結果を update.json に足す（新しい 10 回分を残す）。1 桁目が上がった版が出ていれば、その版も書く（`nextMajor`）
record() {
  local result=$1 from=$2 to=$3 error=${4:-}
  "$NODE_BIN" -e '
    const fs = require("fs"); const [file, at, result, from, to, latest, error] = process.argv.slice(1);
    let d = { history: [] }; try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    const r = { at, from, to, result, ...(error ? { error } : {}) };
    if (result === "none") d.checkedAt = at; else d.history = [...(d.history ?? []), r].slice(-10);
    const major = (v) => Number((/^v(\d+)\./.exec(v) ?? [])[1] ?? NaN);
    if (latest) { if (major(latest) > major(result === "updated" ? to : from)) d.nextMajor = latest; else delete d.nextMajor; }
    fs.writeFileSync(file, JSON.stringify(d));
  ' "$MACHINE_DIR/update.json" "$NOW" "$result" "$from" "$to" "$LATEST" "$error"
  chown "$SERVICE_USER:$SERVICE_USER" "$MACHINE_DIR/update.json" 2>/dev/null || true
}

# 自動の更新は、会社の管理者が止めている間は飛ばす
if [ "$AUTO" = 1 ]; then
  [ "${AUTO_UPDATE:-no}" = yes ] || { log '自動の更新は切っています'; exit 0; }
  held=$("$NODE_BIN" -e 'try { const h = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); process.stdout.write(h.until && Date.parse(h.until) > Date.now() ? h.until : ""); } catch {}' "$MACHINE_DIR/update-hold.json")
  [ -z "$held" ] || { log "会社の管理者が $held まで止めています"; exit 0; }
fi

LATEST=''
FROM=$(git_ describe --tags --exact-match HEAD 2>/dev/null || git_ rev-parse --short HEAD)
# タグの付いていないところから動いているときは、直前のタグの 1 桁目とみなす
BASE=$(git_ describe --tags --abbrev=0 --match 'v[0-9]*' HEAD 2>/dev/null || true)
log "いまの版: $FROM"
git_ fetch --tags --force --quiet origin || { record failed "$FROM" '' 'リリースのタグを取れませんでした'; log 'タグを取れませんでした'; exit 1; }
TAGS=$(git_ tag -l 'v[0-9]*' --sort=-v:refname)
LATEST=$(printf '%s\n' "$TAGS" | pick_tag 0 '')
TO=${WANT:-$(printf '%s\n' "$TAGS" | pick_tag "$AUTO" "$BASE")}
[ -n "$TO" ] || { log 'リリースのタグがありません'; exit 0; }
if [ "$TO" = "$FROM" ]; then
  log "新しい版はありません（${FROM}）"
  [ "$AUTO" = 1 ] && record none "$FROM" "$TO"
  exit 0
fi
log "新しい版: $TO"
if [ -n "$BASE" ] && [ "${TO%%.*}" != "${BASE%%.*}" ]; then log "注意: 1 桁目が変わる版です。先に更新情報を読んでください（docs/release-process.md 第3章）"; fi
if [ "$CHECK" = 1 ]; then
  if [ -z "${ALLOWED_SIGNERS:-}" ] || [ ! -f "$ALLOWED_SIGNERS" ]; then log '署名を確かめる鍵は入っていません'
  elif tag_signed "$TO" "$ALLOWED_SIGNERS"; then log '署名を確かめました（まだ入れていません）'
  else log "タグ $TO の署名を確かめられません。このままでは入りません"; fi
  exit 0
fi

# 署名を確かめる（鍵は setup.sh が入れたときのものに固定している）
if [ -n "${ALLOWED_SIGNERS:-}" ] && [ -f "$ALLOWED_SIGNERS" ]; then
  if ! tag_signed "$TO" "$ALLOWED_SIGNERS"; then
    record failed "$FROM" "$TO" 'タグの署名を確かめられませんでした'
    log "タグ $TO の署名を確かめられません。入れません"; exit 1
  fi
  log '署名を確かめました'
elif [ "$AUTO" = 1 ] || [ "$ALLOW_UNSIGNED" = 0 ]; then
  record failed "$FROM" "$TO" '署名を確かめる鍵が入っていません'
  log '署名を確かめる鍵が入っていません。手で入れるときは --allow-unsigned を付けてください'; exit 1
else
  log '注意: 署名を確かめずに入れます（--allow-unsigned）'
fi

# バックアップ（データベース）。直近の 3 回を残す
OWNER_URL=$(grep -E '^MIGRATION_DATABASE_URL=' "$ENV_FILE" | cut -d= -f2-)
# バックアップは会社の全データなので、作る人だけが読める権限で作る。前に入れたサーバーの置き場の権限もここでそろえる
umask 077
chmod 700 "$DATA_DIR" "$DATA_DIR/files" "$DATA_DIR/logs" "$DATA_DIR/machine" ${BACKUP_DIR:+"$BACKUP_DIR"} 2>/dev/null || true
mkdir -p "${BACKUP_DIR:-$DATA_DIR}/pre-update"
DUMP="${BACKUP_DIR:-$DATA_DIR}/pre-update/$(date +%Y%m%d-%H%M%S)-$FROM.dump"
# パスワードはコマンドの引数に出さず（ps で見えるため）、環境の変数で渡す
OWNER_PASS=$("$NODE_BIN" -e 'process.stdout.write(decodeURIComponent(new URL(process.argv[1]).password))' "$OWNER_URL")
OWNER_NOPASS=$("$NODE_BIN" -e 'const u = new URL(process.argv[1]); u.password = ""; process.stdout.write(u.toString())' "$OWNER_URL")
PGPASSWORD="${OWNER_PASS}" "$PG_BIN/pg_dump" -Fc -f "$DUMP" "${OWNER_NOPASS}" || { record failed "$FROM" "$TO" '更新の前のバックアップを取れませんでした'; log 'バックアップを取れません。入れません'; exit 1; }
ls -1t "$(dirname "$DUMP")"/*.dump 2>/dev/null | tail -n +4 | xargs rm -f
# バックアップを取る間だけ umask 077 にした。戻さずに組み立てると、サービスの利用者がプログラムを読めなくなる（2026-10-29 にクラウドの形で起きた）
umask 022
log "バックアップを取りました: $DUMP"

daemon() { launchctl "$1" system "/Library/LaunchDaemons/$2.plist" >/dev/null 2>&1 || launchctl "$1" "system/$2" >/dev/null 2>&1 || true; }
# サーバーのログのファイルの入れ替え（第16.10.2節）。前に入れたサーバーに無ければ入れる（セットアップを流し直さなくても週に 1 回入れ替わる）
# サーバーのログの置き場を設定に足す（前に入れたサーバーの設定には無い。次に API が動き直したときから「サーバー」でダウンロードできる）
grep -q '^M2O_LOG_DIR=' "$ENV_FILE" || printf 'M2O_LOG_DIR=%s/logs\n' "$DATA_DIR" >> "$ENV_FILE"
LOGROTATE_PLIST=/Library/LaunchDaemons/jp.m2office.logrotate.plist
if [ ! -f "$LOGROTATE_PLIST" ]; then
  sed -e "s#{{REPO_DIR}}#$REPO_DIR#g" -e "s#{{DATA_DIR}}#$DATA_DIR#g" "$REPO_DIR/deploy/onsite/launchd/jp.m2office.logrotate.plist" > "$LOGROTATE_PLIST" \
    && chown root:wheel "$LOGROTATE_PLIST" && chmod 644 "$LOGROTATE_PLIST" && daemon bootstrap jp.m2office.logrotate && log 'ログのファイルの入れ替えを入れました'
fi
stop_app() { launchctl bootout system/jp.m2office.api >/dev/null 2>&1 || true; launchctl bootout system/jp.m2office.worker >/dev/null 2>&1 || true; }
start_app() { daemon bootstrap jp.m2office.api; daemon bootstrap jp.m2office.worker; }
build() {
  git_ checkout --quiet --detach "$1" && (cd "$REPO_DIR" && as_owner npm ci --no-audit --no-fund >/dev/null 2>&1 && as_owner npm run build:release -- --install >/dev/null 2>&1)
}
migrate() { sudo -u "$SERVICE_USER" env PATH="$NPM_DIR:/usr/bin:/bin" "$NODE_BIN" --env-file="$ENV_FILE" "$REPO_DIR/scripts/migrate.mjs" >/dev/null; }
healthy() {
  local i
  for i in $(seq 1 60); do curl -fsS "http://127.0.0.1:$API_PORT/health" >/dev/null 2>&1 && return 0; sleep 2; done
  return 1
}
rollback() {
  local why=$1
  log "失敗しました（${why}）。前の版 $FROM に戻します"
  stop_app
  build "$FROM" || log '前の版の組み立てにも失敗しました。技術者が手で戻してください'
  "$PG_BIN/pg_restore" --clean --if-exists --no-owner -d "$OWNER_URL" "$DUMP" >/dev/null 2>&1 || log 'バックアップの戻しで警告がありました'
  start_app
  if healthy; then record rolled-back "$FROM" "$TO" "$why"; log "前の版 $FROM に戻しました"
  else record failed "$FROM" "$TO" "${why}。前の版に戻しても動きません"; log '前の版に戻しても動きません。技術者が手で確かめてください'; fi
  exit 1
}

stop_app
log "$TO に切り替えて組み立てます"
build "$TO" || rollback '組み立てに失敗しました'
migrate || rollback 'データベースの移行に失敗しました'
start_app
healthy || rollback '新しい版が動きませんでした'
record updated "$FROM" "$TO"
log "$TO を入れました"
