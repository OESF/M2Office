# -*- coding: utf-8 -*-
"""書き起こしのつなぎ言葉と時刻の印を取り除く（一般のスキルの形の見本。M2Office では動かさない）。

使い方: python3 scripts/tidy_transcript.py <書き起こしのファイル>
"""
import re
import sys

FILLERS = re.compile(r'(えー+|あのー?|そのー|えっと|まあ)[、,]?\s*')
STAMP = re.compile(r'^\[?\d{1,2}:\d{2}(:\d{2})?\]?\s*')


def tidy(text: str) -> str:
    """つなぎ言葉と行の頭の時刻の印を除き、空の行を詰める。"""
    lines = [FILLERS.sub('', STAMP.sub('', line)).strip() for line in text.splitlines()]
    return '\n'.join(line for line in lines if line)


if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as f:
        print(tidy(f.read()))
