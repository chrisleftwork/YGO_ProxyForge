"""
Builds token_stats.json: Attribute / Level / ATK / DEF for every Token card.

YGOPRODeck returns Token cards with no attribute, level, atk or def. The stats
are printed on the card that summons the Token instead, e.g. Multiplication of
Ants: 'Special Summon 2 "Army Ant Tokens" (Insect/EARTH/Level 4/ATK 500/DEF 1200)'.
This script reads every card's text and pulls those stats out for each Token.

Usage:
    python tools/gen_token_stats.py            # downloads the card list
    python tools/gen_token_stats.py all.json   # uses a saved cardinfo.php response
"""

from __future__ import annotations

import json
import re
import sys
import urllib.request
from collections import Counter
from pathlib import Path

API = "https://db.ygoprodeck.com/api/v7/cardinfo.php"
OUT = Path(__file__).resolve().parent.parent / "token_stats.json"

ATTRS = "LIGHT|DARK|EARTH|WATER|FIRE|WIND|DIVINE"
STAT = r"(\d+|\?)"
# (Race[/Tuner]/ATTRIBUTE/Level N/ATK x/DEF y); old texts write "3 Stars" for the Level
STATS_RE = re.compile(
    rf"\((?P<race>[^()]*?)/(?P<attr>{ATTRS})/"
    rf"(?:Level (?P<level>\d+|\?)|(?P<stars>\d+) Stars?)/ATK {STAT}/DEF {STAT}\)",
    re.I,
)
SOURCE_RE = re.compile(r'Special Summoned with the effect of "([^"]+)"')


def load_cards(path: str | None) -> list[dict]:
    if path:
        return json.loads(Path(path).read_text(encoding="utf-8"))["data"]
    req = urllib.request.Request(API, headers={"User-Agent": "ygo-proxyforge-tools"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return json.load(resp)["data"]


def stat_value(raw: str) -> str | int:
    return "?" if raw == "?" else int(raw)


def main() -> None:
    cards = load_cards(sys.argv[1] if len(sys.argv) > 1 else None)
    tokens = [c for c in cards if (c.get("type") or "").lower() == "token"]

    # Every stats block in every card text, with the 120 characters before it
    blocks = []
    for card in cards:
        desc = card.get("desc") or ""
        for m in STATS_RE.finditer(desc):
            blocks.append((card["name"], desc[max(0, m.start() - 120) : m.start()], m))

    result: dict[str, dict] = {}
    missing: list[str] = []
    for tok in tokens:
        name = tok["name"]
        stem = re.escape(name)
        # The Token's quoted name (singular or plural) right before the stats block
        near = re.compile(rf"\"{stem}s?\"\s*$", re.I)
        # Prefer the card the Token's own text names as its source
        src = SOURCE_RE.search(tok.get("desc") or "")
        source = src.group(1) if src else None
        found = Counter()
        for card_name, before, m in blocks:
            if near.search(before):
                weight = 100 if card_name == source else 1
                level = m["level"] or m["stars"]
                found[(m["attr"].upper(), level, m.group(5), m.group(6))] += weight
        if not found:
            missing.append(name)
            continue
        (attr, level, atk, defense), _ = found.most_common(1)[0]
        result[str(tok["id"])] = {
            "name": name,
            "attribute": attr,
            "level": stat_value(level),
            "atk": stat_value(atk),
            "def": stat_value(defense),
        }
        if len(found) > 1:
            print(f"note: {name} has several stat lines, using the most common: {dict(found)}")

    result = dict(sorted(result.items(), key=lambda kv: kv[1]["name"]))
    OUT.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"{len(result)} of {len(tokens)} Tokens written to {OUT.name}")
    if missing:
        print("No stats found (variable or generic Tokens):")
        for name in sorted(missing):
            print(f"  - {name}")


if __name__ == "__main__":
    main()
