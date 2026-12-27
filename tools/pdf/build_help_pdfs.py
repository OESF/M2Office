# -*- coding: utf-8 -*-
"""画面のヘルプの「PDF で読む」から開く本（docs/pdf/）を、中身が変わったものだけ作り直す（仕様書 第23.8.16節・第6.10.7.3節）。

サーバーには PDF を組む道具（Google Chrome）が無いので、リリースのときに手元で作り、リポジトリに入れて配る。
PDF は組み直すたびに中の日付が変わるため、毎回作ると、文が同じでもリポジトリが大きくなり続ける。
そこで、本ごとに中身（章の文と図）の要約値を docs/pdf/books.json に残し、変わった本だけを作る。

使い方: python3 tools/pdf/build_help_pdfs.py [--check] [--force]
  --check  作らずに、作り直しが要る本を示す（要る本があれば終了コード 1）
  --force  中身が同じでも、すべて作る（組み方を変えたとき）
"""
import datetime, hashlib, io, json, os, subprocess, sys
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'docs', 'pdf')
LIST = os.path.join(OUT, 'books.json')
# build_manual.py の本の名前 → PDF の名前
BOOKS = {'server-admin': 'server-admin-manual.pdf', 'ops': 'ops-manual.pdf', 'hr-basis': 'hr-payroll-basis.pdf'}
BUILD = [sys.executable, os.path.join(ROOT, 'tools', 'pdf', 'build_manual.py')]


def main():
    known = json.load(io.open(LIST, encoding='utf-8')) if os.path.exists(LIST) else {}
    os.makedirs(OUT, exist_ok=True)

    def one(item):
        book, name = item
        path = os.path.join(OUT, name)
        digest = subprocess.run(BUILD + [book, '--digest'], check=True, capture_output=True, text=True).stdout.strip()
        if '--force' not in sys.argv and os.path.exists(path) and known.get(name, {}).get('source') == digest:
            print(f'変わりなし: docs/pdf/{name}')
            return None
        if '--check' in sys.argv:
            print(f'作り直しが要ります: docs/pdf/{name}')
            return name
        subprocess.run(BUILD + [book], check=True)
        known[name] = {'source': digest, 'sha256': hashlib.sha256(io.open(path, 'rb').read()).hexdigest(), 'builtOn': datetime.date.today().isoformat()}
        return name

    # 本どうしは関わりが無いので、同時に作る
    with ThreadPoolExecutor(len(BOOKS)) as pool:
        stale = [n for n in pool.map(one, BOOKS.items()) if n]
    if '--check' in sys.argv:
        sys.exit(1 if stale else 0)
    io.open(LIST, 'w', encoding='utf-8').write(json.dumps({n: known[n] for n in BOOKS.values()}, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    main()
