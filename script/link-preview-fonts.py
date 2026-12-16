#!/usr/bin/env python3
"""Builds the fonts the server draws link preview images with, into
crates/aquamarine-server/assets/link-preview/.

Needs fontTools and brotli (pip install fonttools brotli), Fedora's
google-noto-sans-cjk-vf-fonts and google-noto-vf packages, and these files
in the directory given as the first argument:

  Geist.ttf        fonts/Geist/variable/Geist[wght].ttf from vercel/geist-font
  GeistMono.ttf    fonts/GeistMono/variable/GeistMono[wght].ttf from vercel/geist-font
  Noto-COLRv1.ttf  2D/fonts/Noto-COLRv1.ttf from googlefonts/noto-emoji

Each font is cut to one weight and the characters it is needed for, then
stored brotli-compressed.
"""
import pathlib
import sys

import brotli
from fontTools import subset
from fontTools.ttLib import TTCollection, TTFont
from fontTools.varLib import instancer

OUT = pathlib.Path(__file__).resolve().parent.parent / "crates/aquamarine-server/assets/link-preview"
CJK_TTC = "/usr/share/fonts/google-noto-sans-cjk-vf-fonts/NotoSansCJK-VF.ttc"
NOTO_VF = "/usr/share/fonts/google-noto-vf"
# Scripts Geist lacks, drawn with Noto at the title's weight.
NOTO_SCRIPTS = ["Arabic", "Hebrew", "Devanagari", "Bengali", "Tamil", "Thai", "Armenian", "Georgian"]
TITLE, BODY = 600, 400


def legacy_charset(codec, lead, trail):
    """Every character a double-byte legacy encoding can write: the
    characters common enough to have been in the national standards."""
    out = set()
    for a in lead:
        for b in trail:
            try:
                out.update(bytes([a, b]).decode(codec))
            except UnicodeDecodeError:
                pass
    return out


def cjk_characters():
    chars = set()
    chars |= legacy_charset("gb2312", range(0xA1, 0xF8), range(0xA1, 0xFF))
    chars |= legacy_charset("big5", range(0xA4, 0xC7), list(range(0x40, 0x7F)) + list(range(0xA1, 0xFF)))
    chars |= legacy_charset("euc_jp", range(0xA1, 0xF5), range(0xA1, 0xFF))
    chars |= legacy_charset("euc_kr", range(0xA1, 0xFE), range(0xA1, 0xFF))
    ranges = [
        (0x3000, 0x303F),  # CJK punctuation
        (0x3040, 0x30FF),  # kana
        (0x31F0, 0x31FF),
        (0x3130, 0x318F),  # Hangul compatibility jamo
        (0xFF00, 0xFFEF),  # full-width forms
    ]
    for lo, hi in ranges:
        chars.update(map(chr, range(lo, hi + 1)))
    return {ord(c) for c in chars if ord(c) > 0x2E7F}


def static(font, weight):
    return instancer.instantiateVariableFont(font, {"wght": weight}, updateFontNames=False)


def cut(font, unicodes=None, text=None, features=("*",)):
    options = subset.Options()
    options.layout_features = list(features)
    options.hinting = False
    options.name_IDs = [0, 1, 2, 3, 4, 5, 6]
    options.notdef_outline = True
    options.desubroutinize = False
    s = subset.Subsetter(options)
    s.populate(unicodes=unicodes or [], text=text or "")
    s.subset(font)
    return font


def save(font, name):
    path = OUT / name
    font.save(path)
    raw = path.read_bytes()
    path.unlink()
    packed = brotli.compress(raw, quality=11)
    (OUT / f"{name}.br").write_bytes(packed)
    print(f"{name}: {len(raw)} bytes, {len(packed)} compressed")


def main():
    src = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)

    geist = TTFont(src / "Geist.ttf")
    everything = list(geist.getBestCmap())
    save(cut(static(TTFont(src / "Geist.ttf"), TITLE), everything), "geist-600.ttf")
    save(cut(static(TTFont(src / "Geist.ttf"), BODY), everything), "geist-400.ttf")
    save(cut(static(TTFont(src / "GeistMono.ttf"), TITLE), text="aquamarine"), "geist-mono-600.ttf")

    # The JP face draws Chinese titles too. Its locale and vertical
    # alternates would double the glyph count, so only ccmp and kern stay.
    cjk = TTCollection(CJK_TTC).fonts[0]
    save(cut(static(cjk, TITLE), sorted(cjk_characters()), features=("ccmp", "kern")), "noto-sans-cjk-600.otf")

    # Greek and the rest of Latin and Cyrillic.
    sans = TTFont(f"{NOTO_VF}/NotoSans[wght].ttf")
    missing = sorted(set(sans.getBestCmap()) - set(everything))
    save(cut(static(sans, TITLE), missing), "noto-sans-600.ttf")

    for script in NOTO_SCRIPTS:
        font = TTFont(f"{NOTO_VF}/NotoSans{script}[wght].ttf")
        save(cut(static(font, TITLE), list(font.getBestCmap())), f"noto-sans-{script.lower()}-600.ttf")

    emoji = TTFont(src / "Noto-COLRv1.ttf")
    save(emoji, "noto-color-emoji.ttf")


if __name__ == "__main__":
    main()
