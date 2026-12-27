# -*- coding: utf-8 -*-
"""マニュアル（開発者マニュアル・人事・給与のユーザーマニュアル）を 1 冊にまとめ、PDF にする。

Markdown は章ごとに分けたまま保守し、配布と通読のときだけ 1 本にまとめる。

使い方: python3 tools/pdf/build_manual.py [マニュアルの名前] [出力の PDF] [--owner=作成の法人 --company=会社名 --contact=担当者 --to=宛先 --release=v0.50.0]
  マニュアルの名前: developer（既定。docs/developer/）・crew-guide（クルー開発ガイド。docs/crew-guide/）・getting-started（管理者のはじめかた。docs/getting-started/）・getting-started-user（利用者のはじめかた。docs/getting-started-user/）・hr-payroll（docs/manual/hr-payroll/）・inventory（docs/manual/inventory/）・site-chat（docs/manual/site-chat/）・expenses（経費の精算。docs/manual/expenses/）・accounting（法人会計。docs/manual/accounting/）・sole-accounting（個人事業会計。docs/manual/sole-accounting/）・crm（顧客管理。docs/manual/crm/）・projects（プロジェクト管理。docs/manual/projects/）・ops（運営者。docs/ops-manual/）・
    server-admin（サーバー管理者マニュアル。運営者マニュアルのうちサーバーを預かる人の章を、本の順に番号を振り直して 1 冊にしたもの。印刷用）・
    expenses-phone（経費の精算のうち、アカウントの無い人に配る章だけ）・
    hr-review（人事・給与の計算の根拠の資料。docs/review/hr-payroll/）
  既定の出力先は各マニュアルのディレクトリの PDF（版管理の対象外）
  --release を付けると、表紙の版に M2Office のリリースの版も出す（紹介のサイトのドキュメントで、タグから作るとき。仕様書 第23.3.1.1節）
  前との互換のため、最初の引数が .pdf で終われば開発者マニュアルの出力先とみなす

行うこと:
  1. README（はじめに）と各章を番号順につなぐ
  2. 見出しを 1 段下げる（章 = H2。build.py は H2 ごとに改ページする）
  3. 章どうしのリンクを PDF の中のリンクに、リポジトリのファイルへのリンクをパスの表記に直す。図（`images/名前.svg`）は置き場の絶対パスにして埋め込む
  4. 本の順に並べ替えるもの（book）は、章の番号と、本文の「第 N 章」を振り直す。本に無い章は「運営者マニュアル 第 N 章」と書く
  5. build.py で印刷用 HTML にし、Google Chrome で PDF に書き出す。pages のあるものは、できた PDF から見出しのページを調べ、目次に入れてもう 1 度書き出す
"""
import html, io, json, os, re, subprocess, sys, tempfile, unicodedata

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))

# マニュアルごとの置き場と表紙
MANUALS = {
    'developer': {
        'dir': os.path.join(ROOT, 'docs', 'developer'), 'pdf': 'developer-manual.pdf',
        'title': 'M2Office 開発者マニュアル', 'subtitle': 'クルーとコネクタの作り方',
    },
    # 公式のひな形を 1 つずつ読み解く教科書。紹介のサイトのドキュメントの 6 冊目（仕様書 第23.3.1.1節）
    'crew-guide': {
        'dir': os.path.join(ROOT, 'docs', 'crew-guide'), 'pdf': 'crew-guide.pdf',
        'title': 'M2Office クルー開発ガイド', 'subtitle': 'ひな形を読み解く',
    },
    'inventory': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'inventory'), 'pdf': 'inventory-manual.pdf',
        'title': 'M2Office 在庫管理 ユーザーマニュアル', 'subtitle': '担当者の手引きと研修の教材',
    },
    # 会社の Web サイトに置く AI のチャット（仕様書 第51章）。管理者と問い合わせの担当者、貼る制作会社に渡す
    'site-chat': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'site-chat'), 'pdf': 'site-chat-manual.pdf',
        'title': 'M2Office サイトのチャット ユーザーマニュアル', 'subtitle': '置き方・育て方・困ったとき',
    },
    # 従業員の経費の精算（仕様書 第57章）。立て替えた人・手伝う社員・経費の担当が、自分の章だけを読む
    'expenses': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'expenses'), 'pdf': 'expenses-manual.pdf',
        'title': 'M2Office 経費の精算 ユーザーマニュアル', 'subtitle': '領収書を撮って出す・確かめる・会計に渡す',
    },
    # 会計（仕様書 第58章）。経理の担当・社長・見るだけの人が、いまの時期に合う章だけを読む
    'accounting': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'accounting'), 'pdf': 'accounting-manual.pdf',
        'title': 'M2Office 法人会計 ユーザーマニュアル', 'subtitle': '法人会計は評価のためのベータ版です（正式版ではありません）',
    },
    # 個人事業会計（仕様書 第61章）。パソコンと簿記に慣れない個人事業主が、手に持って読むので字を大きくする
    'sole-accounting': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'sole-accounting'), 'pdf': 'sole-accounting-manual.pdf',
        'title': 'M2Office 個人事業会計 ユーザーマニュアル', 'subtitle': 'あなたでもできる、帳簿と確定申告（ベータ版・評価用）',
        'large': True,
    },
    # 顧客管理（仕様書 第60章）。電話と足で動く営業の人が、スマホに話すだけで使えるように書く
    'crm': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'crm'), 'pdf': 'crm-manual.pdf',
        'title': 'M2Office 顧客管理 ユーザーマニュアル', 'subtitle': '会ったら話す。それだけで、記録と段取りは AI が引き受けます',
        # パソコンに慣れない人が手に持って読むので、配る紙と同じ大きさの字にする（表紙と目次は残す）
        'large': True,
    },
    # プロジェクト管理（仕様書 第62章）。責任者とメンバーが、自分の場面の章だけを読む。現場や店の人も手に持って読むので字を大きくする
    'projects': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'projects'), 'pdf': 'projects-manual.pdf',
        'title': 'M2Office プロジェクト管理 ユーザーマニュアル', 'subtitle': '一言書けば計画ができ、話せば進み具合が残り、遅れは AI が知らせます',
        'large': True,
    },
    # アカウントの無い人（パート・アルバイトなど）はヘルプを読めないため、その人の章だけを配る（第57.3.1節）。1 章だけなので、表紙・目次・章の番号を付けず、字を大きくする
    'expenses-phone': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'expenses'), 'pdf': 'expenses-phone.pdf',
        'title': 'スマホで経費を入れる', 'subtitle': 'M2Office のアカウントが無い方へ',
        'chapters': ['04-phone.md'], 'intro': False, 'numbers': False, 'leaflet': True,
    },
    # 運営者向け。会社の利用者のヘルプ（docs/manual/）には入れない
    'ops': {
        'dir': os.path.join(ROOT, 'docs', 'ops-manual'), 'pdf': 'ops-manual.pdf',
        'title': 'M2Office マスター管理画面 運営者マニュアル', 'subtitle': '会社の作成・見守り・停止と再開・代理アクセス',
    },
    # サーバーを預かる人の 1 冊。画面のヘルプはサーバーが動いているときしか読めないため、印刷して手元に置き、引き継ぎにも使う（仕様書 第23.8.16節「印刷した控え」）。
    # book は部ごとの章の並び。運営者マニュアルの章をそのまま使い、番号だけを本の中の順に振り直す（同じ手順を 2 か所に書かない）
    'server-admin': {
        'dir': os.path.join(ROOT, 'docs', 'ops-manual'), 'pdf': 'server-admin-manual.pdf',
        'title': 'M2Office サーバー管理者マニュアル', 'subtitle': '毎日の仕事・更新・バックアップ・復旧・引き継ぎを 1 冊に',
        'intro_file': 'server-admin-intro.md', 'pages': True, 'rest': '運営者マニュアル',
        'book': [
            ('全体を知る・毎日の仕事', ['18-architecture.md', '21-server-admin.md', '07-server.md']),
            ('いざというとき', ['22-emergency.md', '17-backup-recovery.md', '14-incidents.md', '11-system-logs.md']),
            ('用意する・入れる・更新する', ['12-vps-setup.md', '13-vps-m2office-setup.md', '10-deploy.md']),
            ('GitHub・台帳・引き継ぎ', ['23-github-release.md', '24-ledger.md', '25-handover.md']),
            ('マスター管理画面に入る人', ['01-login.md', '02-operators.md']),
        ],
    },
    # クラウド版を使い始める会社の管理者に渡す手引き（申し込み・はじめの設定・招待・Google とのつなぎ方）。画面のヘルプは使い始めてからしか読めないため、印刷して渡す
    'getting-started': {
        'dir': os.path.join(ROOT, 'docs', 'getting-started'), 'pdf': 'getting-started.pdf',
        'title': 'M2Office はじめかた（管理者）', 'subtitle': 'クラウド版の申し込みから使い始めるまで',
    },
    # 同じく、会社の利用者に渡す手引き（ログイン・画面の見方・秘書への頼み方・承認・お知らせ・誰に何が見えるか）
    'getting-started-user': {
        'dir': os.path.join(ROOT, 'docs', 'getting-started-user'), 'pdf': 'getting-started-user.pdf',
        'title': 'M2Office はじめかた（利用者）', 'subtitle': 'ログインから秘書に仕事を頼むまで',
    },
    'hr-payroll': {
        'dir': os.path.join(ROOT, 'docs', 'manual', 'hr-payroll'), 'pdf': 'hr-payroll-manual.pdf',
        'title': 'M2Office 人事・給与 ユーザーマニュアル', 'subtitle': '担当者の手引きと研修の教材',
    },
    # 利用する会社が顧問の税理士事務所に出す資料。会社名・担当者・宛先は作るときに入れる（入れなければ書き込む空欄）
    'hr-review': {
        'dir': os.path.join(ROOT, 'docs', 'review', 'hr-payroll'), 'pdf': 'hr-payroll-review.pdf',
        'title': 'M2Office 人事・給与 計算の根拠', 'subtitle': '計算の決まり・法令の表・確かめていただきたい点',
        'owner_label': '差出人', 'fill': True,
    },
}
# --company=・--contact=・--to= は、利用する会社が出す資料（fill のあるもの）に入れる会社名・担当者・宛先
OPTS = {k: v for k, v in (a[2:].split('=', 1) for a in sys.argv[1:] if a.startswith('--') and '=' in a)}
args = [a for a in sys.argv[1:] if not a.startswith('--')]
NAME = 'developer' if not args or args[0].endswith('.pdf') else args.pop(0)
if NAME not in MANUALS:
    sys.exit(f'知らないマニュアルです: {NAME}（{"・".join(MANUALS)}）')
MANUAL = MANUALS[NAME]
DOC_DIR = MANUAL['dir']
OUT = os.path.abspath(args[0]) if args else os.path.join(DOC_DIR, MANUAL['pdf'])
CHROME = os.environ.get('CHROME', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

chapters = sorted(f for f in os.listdir(DOC_DIR) if re.match(r'^\d{2}-.+\.md$', f))
if MANUAL.get('chapters'):
    chapters = [f for f in MANUAL['chapters'] if f in chapters]
if MANUAL.get('book'):
    listed = [f for _, files in MANUAL['book'] for f in files]
    missing = [f for f in listed if f not in chapters]
    if missing:
        sys.exit(f'本に載せる章がありません: {"・".join(missing)}')
    chapters = listed
# 画面のヘルプの章の番号 → 本の中の番号（book のときだけ）
renumber = {int(f[:2]): i for i, f in enumerate(chapters, 1)} if MANUAL.get('book') else {}
INTRO = MANUAL.get('intro_file', 'README.md')
anchor = {f: f'ch{f[:2]}' for f in chapters}
anchor[INTRO] = 'intro'


def spec_version():
    m = re.search(r'^version:\s*(\S+)', io.open(os.path.join(ROOT, 'specification.md'), encoding='utf-8').read(), re.M)
    return m.group(1) if m else ''


def renumber_refs(line):
    """本文の「第 N 章」を本の中の番号にする。コード（`…`）の中は変えない。本に無い章は、どの本の章かを書き添える。"""
    if not renumber:
        return line
    rest = MANUAL['rest']

    def one(m):
        n = int(m.group(2))
        if n in renumber:
            return f'{m.group(1)}第 {renumber[n]} 章'
        # 「第 3 章〜第 6 章」の後ろには、書き添えを繰り返さない
        return m.group(0) if m.group(1) else f'{rest} 第 {n} 章'

    parts = re.split(r'(`[^`]*`)', line)
    return ''.join(p if i % 2 else re.sub(r'(〜?)第 (\d+) 章', one, p) for i, p in enumerate(parts))


def chapter_table():
    """本の章と、画面のヘルプの章の番号を並べた表。"""
    rows = ['| 本の章 | 題 | 画面のヘルプの章 |', '|---|---|---|']
    for part, files in MANUAL['book']:
        rows.append(f'| **{part}** | | |')
        for f in files:
            n = int(f[:2])
            title = re.sub(r'^# 第 \d+ 章 ', '', io.open(os.path.join(DOC_DIR, f), encoding='utf-8').readline().strip())
            rows.append(f'| [第 {renumber[n]} 章](#{anchor[f]}) | {title} | 第 {n} 章 |')
    return '\n'.join(rows)


def convert(name, text, first_heading):
    """見出しを 1 段下げ、リンクを直す。コードブロックの中は触らない。"""
    out, in_code, done_first, indent = [], False, False, 0
    for line in text.split('\n'):
        if line.lstrip().startswith('```'):
            # 箇条書きの中の字下げした囲みは、変換の部品が囲みと認めないので、字下げを外す（番号は次の行の数字のまま続く）
            if not in_code:
                indent = len(line) - len(line.lstrip())
            in_code = not in_code
            out.append(line[indent:])
            continue
        if in_code:
            out.append(line[indent:] if not line[:indent].strip() else line)
            continue
        line = renumber_refs(line)
        # 印刷では、チェックリストの「[ ]」を四角にする
        line = re.sub(r'^(\s*)- \[ \] ', r'\1- □ ', line)
        m = re.match(r'^(#{1,5})\s+(.*)$', line)
        if m:
            level, title = len(m.group(1)), m.group(2)
            if not MANUAL.get('numbers', True):
                title = re.sub(r'^(第 \d+ 章|\d+\.\d+) ', '', title)
            if level == 1 and not done_first:
                done_first = True
                out.append(f'## {first_heading or title} {{#{anchor[name]}}}')
                continue
            out.append('#' * min(level + 1, 6) + ' ' + title)
            continue
        out.append(fix_links(fix_images(line)))
    return '\n'.join(out)


def fix_images(line):
    """図（`![説明](images/名前.svg)`）を、置き場の絶対パスにする（印刷用 HTML は別の場所で作るため。仕様書 第23.8.16節「図」）。"""
    def repl(m):
        path = os.path.normpath(os.path.join(DOC_DIR, m.group(2)))
        if not os.path.exists(path):
            sys.exit(f'図がありません: {os.path.relpath(path, ROOT)}')
        return f'![{m.group(1)}](file://{path})'
    # ほかのマニュアルの図（`../ops-manual/images/…`）も、同じ 1 枚を使う（図を写して食い違わせない）
    return re.sub(r'!\[([^\]]*)\]\(((?:\.\./[a-z-]+/)?images/[^)\s]+)\)', repl, line)


def fix_links(line):
    def repl(m):
        label, target = m.group(1), m.group(2)
        if target.startswith(('http://', 'https://', '#')):
            return m.group(0)
        path = target.split('#')[0]
        base = os.path.basename(path)
        if os.path.dirname(path) in ('', '.') and base in anchor:
            return f'[{label}](#{anchor[base]})'
        # リポジトリのファイル・ディレクトリは、PDF では開けないのでパスを添えた表記にする
        rel = os.path.relpath(os.path.normpath(os.path.join(DOC_DIR, path)), ROOT)
        return label if label.strip('`') == rel.rstrip('/') else f'{label}（`{rel}`）'
    return re.sub(r'(?<!!)\[([^\]]+)\]\(([^)\s]+)\)', repl, line)


def render(md_path, html_path, pages_path=None):
    """Markdown を印刷用 HTML にし、PDF に書き出す。"""
    subprocess.run([sys.executable, os.path.join(os.path.dirname(__file__), 'build.py'), md_path, html_path] + ([pages_path] if pages_path else []), check=True)
    subprocess.run([
        CHROME, '--headless=new', '--disable-gpu', '--no-sandbox', '--no-pdf-header-footer',
        '--run-all-compositor-stages-before-draw', '--virtual-time-budget=25000',
        f'--print-to-pdf={OUT}', f'file://{html_path}',
    ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def heading_pages(html_path):
    """目次に並ぶ見出し（ID）ごとに、PDF の何ページめにあるかを調べる。見出しは目次の順に現れるので、前の見出しの後ろから探す。"""
    toc = re.search(r'<section class="toc">.*?</section>', io.open(html_path, encoding='utf-8').read(), re.S).group(0)
    # PDF の字は形の似た別の文字（「入」の部首など）で取れることがあるので、両方をそろえてから比べる
    flat = lambda s: re.sub(r'\s+', '', unicodedata.normalize('NFKC', s))
    heads = [(i, flat(html.unescape(re.sub(r'<[^>]+>', '', t)))) for i, t in re.findall(r'<a href="#([^"]+)">(.*?)</a>', toc)]
    text = subprocess.run(['pdftotext', '-layout', OUT, '-'], check=True, capture_output=True, text=True).stdout
    pages = [[flat(line) for line in p.split('\n')] for p in text.split('\f')]
    # 1 つめの見出しが出る 1 度めは目次の中、2 度めが本文
    first = [n for n, p in enumerate(pages) if heads[0][1] in p][1]
    found, page, row = {}, first, 0
    for ident, title in heads:
        # 長い見出しは 2 行に折れるので、行の頭どうしで比べる
        at = next(((n, r) for n in range(page, len(pages)) for r, line in enumerate(pages[n])
                   if (n, r) >= (page, row) and line and (line == title or (len(line) >= 12 and title.startswith(line)))), None)
        if at is None:
            sys.exit(f'目次の見出しのページが分かりません: {title}')
        page, row = at[0], at[1] + 1
        found[ident] = page + 1
    return found


def main():
    parts = []
    if MANUAL.get('intro', True):
        intro = io.open(os.path.join(DOC_DIR, INTRO), encoding='utf-8').read()
        parts.append(convert(INTRO, intro, 'はじめに'))
        if MANUAL.get('book'):
            parts[0] = parts[0].replace('{{章の対応}}', chapter_table())
    for f in chapters:
        parts.append(convert(f, io.open(os.path.join(DOC_DIR, f), encoding='utf-8').read(), None))

    version = spec_version()
    # 運営主体の法人名は配備ごとに設定する（仕様書 第23.8.14節）。資料には書かず、当面は空欄（表紙に出さない）
    owner = OPTS.get('owner', '')
    contact = ''
    if MANUAL.get('fill'):
        # 本文の {{会社名}}・{{担当者}}・{{宛先}} を入れる。入れなければ手で書き込む空欄にする
        blank = '＿＿＿＿＿＿＿＿＿＿'
        values = {'会社名': OPTS.get('company', blank), '担当者': OPTS.get('contact', blank), '宛先': OPTS.get('to', blank)}
        parts = [re.sub(r'\{\{(会社名|担当者|宛先)\}\}', lambda m: values[m.group(1)], p) for p in parts]
        owner = OPTS.get('company', blank)
        contact = OPTS.get('contact', blank)
    front = '\n'.join([
        '---',
        f"title: {MANUAL['title']}",
        f"version: M2Office {OPTS['release']}（仕様書 第 {version} 版に対応）" if OPTS.get('release') else f'version: 仕様書 第 {version} 版に対応',
        f"subtitle: {MANUAL['subtitle']}",
        f'updated: {__import__("datetime").date.today().isoformat()}',
        f'owner: {owner}',
        f"owner_label: {MANUAL.get('owner_label', '作成')}",
        f'contact: {contact}',
        'wrap_code: true',
        f"leaflet: {'true' if MANUAL.get('leaflet') else 'false'}",
        f"large: {'true' if MANUAL.get('large') else 'false'}",
        f"pages: {'true' if MANUAL.get('pages') else 'false'}",
        '---',
        f"# {MANUAL['title']}",  # build.py が表紙に回して本文から除く
        '',
    ])
    work = tempfile.mkdtemp(prefix='m2o-manual-')
    md_path, html_path = os.path.join(work, 'manual.md'), os.path.join(work, 'manual.html')
    io.open(md_path, 'w', encoding='utf-8').write(front + '\n\n'.join(parts) + '\n')
    render(md_path, html_path)
    if MANUAL.get('pages'):
        # 目次のページの番号は、組んでみないと分からない。1 度めの PDF から調べ、桁の決まった欄に入れて組み直す（行数が変わらないので、ページはずれない）
        pages_path = os.path.join(work, 'pages.json')
        io.open(pages_path, 'w', encoding='utf-8').write(json.dumps(heading_pages(html_path)))
        render(md_path, html_path, pages_path)
    print('PDF 生成:', OUT, f'({os.path.getsize(OUT):,} バイト)')


if __name__ == '__main__':
    main()
