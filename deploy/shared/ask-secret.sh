#!/bin/bash
# @file 画面に出さない値（鍵・シークレット・合言葉）を尋ねる部品（仕様書 第20.4.6節「画面に出さない値の尋ね方」）。
#
# deploy/vps/setup.sh と deploy/onsite/setup.sh が読み込む。単独では走らせない。
# 入れた値は画面に出ないので、反応が無いと思って何度も貼ると、同じ値がつながって保存される。
# そうならないよう、先に「画面には出ない」と伝え、入れた後に字数を返し、つながった値・空白の混じった値は尋ね直す。
# Gemini の鍵は、その場で Google に尋ねて使えるかも確かめる（送り先は Google だけ。費用はかからない）。

# 同じ値が続けて何回入っているか（1 回なら 1）。8 字より短い繰り返しは数えない
secret_repeats() {
  local v=$1 len=${#1} unit
  for ((unit = 8; unit * 2 <= len; unit++)); do
    if ((len % unit == 0)) && [ "${v:unit}" = "${v:0:len - unit}" ]; then
      echo $((len / unit)); return
    fi
  done
  echo 1
}

# 貼り付けで前後に付いたもの（端末の貼り付けの印・空白・改行）を除く
secret_clean() {
  local v=$1
  v=${v//$'\e[200~'/}; v=${v//$'\e[201~'/}
  v=${v#"${v%%[![:space:]]*}"}; v=${v%"${v##*[![:space:]]}"}
  printf '%s' "$v"
}

# 値の形がおかしければ、その言葉を出す（おかしくなければ何も出さない）
secret_problem() {
  local v=$1 kind=${2:-} n
  n=$(secret_repeats "$v")
  if [ "$n" -gt 1 ]; then echo "同じ値が ${n} 回つながっています"
  elif [[ "$v" == *[[:space:][:cntrl:]]* ]]; then echo '途中に空白か、見えない文字が混じっています'
  elif [ "$kind" = gemini ] && { [ ${#v} -lt 20 ] || [ ${#v} -gt 200 ]; }; then echo "Gemini の鍵の長さではありません（${#v} 字）"
  fi
}

# Gemini の鍵を Google に尋ねる。出すもの: ok（使える）・ng（断られた）・unknown（届かない・ほかの理由で確かめられない）
gemini_key_state() {
  local out code
  # 鍵は命令の引数に書かない（ほかの利用者からプロセスの一覧で見えるため）
  out=$(printf 'x-goog-api-key: %s\n' "$1" | curl -sS -m 15 -H @- -w '\n%{http_code}' \
    "${M2O_GEMINI_CHECK_URL:-https://generativelanguage.googleapis.com/v1beta/models?pageSize=1}" 2>/dev/null) || { echo unknown; return; }
  code=${out##*$'\n'}
  case "$code" in
    200) echo ok ;;
    400 | 401 | 403) echo ng ;;
    *) echo unknown ;;
  esac
}

# ask_secret 変数名 "問い" 既定 [gemini]。Enter は既定のまま、「-」は空にする（入れた答えを外すため）
ask_secret() {
  local name=$1 question=$2 def=${3:-} kind=${4:-} reply problem shown tail
  if [ -n "$def" ]; then
    problem=$(secret_problem "$def" "$kind")
    if [ -n "$problem" ]; then
      warn "いま入っている値は使えません（${problem}）。入れ直してください"
      def=''
    fi
  fi
  shown=''; [ -n "$def" ] && shown='（入っています。変えないなら Enter）'
  while :; do
    printf '  %s%s\n' "$question" "$shown"
    printf '  貼っても画面には何も出ません。1 回だけ貼って Enter を押します: '
    IFS= read -rs reply || { printf '\n'; die '入力が途切れました'; }
    printf '\n'
    reply=$(secret_clean "$reply")
    if [ -z "$reply" ]; then
      if [ -n "$def" ]; then info '→ 前の値のままにします'; else info '→ 空のままにします'; fi
      reply=$def; break
    fi
    if [ "$reply" = - ]; then info '→ 空にします'; reply=''; break; fi
    problem=$(secret_problem "$reply" "$kind")
    if [ -n "$problem" ]; then warn "受け付けませんでした。${problem}。もう一度、1 回だけ貼ってください"; continue; fi
    # 長い値だけ末尾を出す（短い合言葉は、末尾だけでも手がかりになるため）
    tail=''; [ ${#reply} -ge 20 ] && tail="、末尾 ${reply: -4}"
    info "→ 受け取りました（${#reply} 字${tail}）"
    [ "$kind" = gemini ] || break
    case $(gemini_key_state "$reply") in
      ok) info '→ Google に確かめました。使えます'; break ;;
      ng) warn 'Google がこの鍵を認めませんでした。鍵の全体をコピーしたかを確かめて、もう一度貼ってください（出したばかりの鍵は 1 分ほど待ちます。後で入れるなら Enter）' ;;
      *) warn 'Google に確かめられませんでした。このまま進みます（後で「つながるか」を画面で確かめてください）'; break ;;
    esac
  done
  printf -v "$name" '%s' "$reply"
}
