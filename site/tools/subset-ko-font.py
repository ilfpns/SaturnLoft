#!/usr/bin/env python3
"""Rebuild site/src/fonts/OMASansKR-var.woff2 — the Hangul subset of Pretendard used by the Korean landing page.

Run again whenever Korean copy in site/src/main.js or site/src/index.html changes (new syllables would fall back to
the system font). Needs fontTools + brotli (pip install fonttools brotli) and the upstream variable font from the
pretendard npm package (dist/public/variable/PretendardVariable.ttf, OFL 1.1).

  python3 site/tools/subset-ko-font.py path/to/PretendardVariable.ttf

The output keeps only the glyphs the page uses, limits the weight axis to 400-700 and is renamed "OMA Sans KR":
Pretendard declares "Pretendard" as a Reserved Font Name, so a modified (subset) version may not carry that name (OFL 1.1 §3).
"""
import pathlib
import re
import sys

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SITE = pathlib.Path(__file__).resolve().parent.parent
OUT = SITE / 'src' / 'fonts' / 'OMASansKR-var.woff2'
FAMILY = 'OMA Sans KR'
# must match the unicode-range of the @font-face in site/src/styles.css
HANGUL = re.compile(r'[ᄀ-ᇿ　-〿㄰-㆏가-힣]')


def main(src: str) -> None:
    text = ''.join((SITE / 'src' / f).read_text('utf-8') for f in ('main.js', 'index.html'))
    chars = sorted(set(HANGUL.findall(text)))
    font = TTFont(src)
    font = instancer.instantiateVariableFont(font, {'wght': (400, 700)})
    opts = subset.Options()
    opts.flavor = 'woff2'
    opts.layout_features = ['kern', 'liga', 'calt', 'ccmp', 'locl', 'mark', 'mkmk']
    opts.name_IDs = [0, 1, 2, 3, 4, 5, 6, 13, 14, 16, 17, 25]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(text=''.join(chars) + ' ')
    sub.subset(font)
    ps = FAMILY.replace(' ', '')
    for rec in font['name'].names:
        if rec.nameID in (1, 16):
            rec.string = FAMILY
        elif rec.nameID in (3, 4):
            rec.string = f'{FAMILY} Variable' if rec.nameID == 4 else f'{ps}-var-subset'
        elif rec.nameID == 6:
            rec.string = f'{ps}-Regular'
        elif rec.nameID == 25:
            rec.string = ps
    if 'fvar' in font:
        for inst in font['fvar'].instances:  # named instances keep their "Pretendard …" postscript names otherwise
            inst.postscriptNameID = 0xFFFF
    font['name'].names = [r for r in font['name'].names if r.nameID < 256 or 'Pretendard' not in r.toUnicode()]
    font.flavor = 'woff2'
    font.save(OUT)
    print(f'{OUT.relative_to(SITE.parent)}: {len(chars)} chars, {OUT.stat().st_size} bytes')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
