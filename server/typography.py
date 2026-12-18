"""C08 v1 effect layout. Keep the policy in step with js/typography.js.

The Pillow renderer supplies actual run measurements and painting information.
Layout itself has no font-loading, network, image or job side effects.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections.abc import Callable
from typing import Any


EDITION_LABELS = {
    "first-en": "1st Edition",
    "first-fr": "1ère Édition",
    "first-de": "1\u2006. Auflage",
    "first-it": "1ª Edizione",
    "first-pt": "1ª Edição",
    "first-es": "1ª Edición",
    "limited": "LIMITED EDITION",
    "speed": "SPEED DUEL",
    "terminal": "DUEL TERMINAL",
}
EDITION_CHOICES = ("none", *EDITION_LABELS, "custom")

_TOKEN = re.compile(r"</?[bi]>")
_ESCAPABLE = frozenset("\\<>[]")
# Unicode White_Space, not Python's str.isspace() (which also includes U+001C–1F).
_WHITESPACE = re.compile(r"^[\u0009-\u000D\u0020\u0085\u00A0\u1680\u2000-\u200A"
                         r"\u2028\u2029\u202F\u205F\u3000]*$")


def _scalar_string(value: Any) -> bool:
    return isinstance(value, str) and not any(0xD800 <= ord(ch) <= 0xDFFF for ch in value)


def _valid_edition(value: Any, group: bool = False) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"choice", "custom"}
        and (value["choice"] in EDITION_CHOICES or (group and value["choice"] == "inherit"))
        and _scalar_string(value["custom"])
    )


def resolve_edition(group: dict, global_edition: dict) -> dict:
    """Resolve active printing from checked C08 inputs, keeping custom literal."""
    if not _valid_edition(group, True) or not _valid_edition(global_edition):
        raise ValueError("Invalid edition")
    selected = global_edition if group["choice"] == "inherit" else group
    choice = selected["choice"]
    is_custom = choice == "custom"
    text = selected["custom"] if is_custom else EDITION_LABELS.get(choice, "")
    wide = choice in ("speed", "terminal")
    font = "edition_wide" if wide else "edition"
    stretch = 1.29 if wide else 1.11 if choice == "limited" else 1.08 if choice.startswith("first-") else 1
    parts = [{"text": text, "font": font, "size": 29 if wide else 22, "rise": 0}] if text else []
    if choice in ("first-en", "first-fr"):
        raised = "st" if choice == "first-en" else "ère"
        parts = [
            {"text": "1", "font": font, "size": 22, "rise": 0},
            {"text": raised, "font": font, "size": 16, "rise": 6},
            {"text": text[1 + len(raised):], "font": font, "size": 22, "rise": 0},
        ]
    return {"choice": choice, "text": text, "isCustom": is_custom, "stretch": stretch, "parts": parts}


def _whitespace(text: str) -> bool:
    return _WHITESPACE.fullmatch(text) is not None


def _styled_runs(chars: list[dict], offset: int) -> list[dict]:
    runs: list[dict] = []
    for index, char in enumerate(chars):
        if runs and runs[-1]["bold"] == char["bold"] and runs[-1]["italic"] == char["italic"]:
            runs[-1]["text"] += char["text"]
            runs[-1]["end"] += 1
        else:
            runs.append({
                "text": char["text"], "bold": char["bold"], "italic": char["italic"],
                "start": offset + index, "end": offset + index + 1,
            })
    return runs


def _literal_line(raw: str, italic: bool, malformed: bool = False) -> tuple[list[dict], bool, bool]:
    chars = [{"text": ch, "bold": False, "italic": italic} for ch in raw]
    return chars, False, malformed


def _scan_line(raw: str, syntax: bool, italic: bool) -> tuple[list[dict], bool, bool]:
    """Decode a logical line atomically; malformed syntax remains wholly literal."""
    if not syntax:
        return _literal_line(raw, italic)
    chars: list[dict] = []
    stack: list[str] = []
    grouped = raw.startswith("[")
    closed = False

    def invalid():
        return _literal_line(raw, italic, True)

    def append(ch):
        chars.append({"text": ch, "bold": "b" in stack, "italic": italic or "i" in stack})

    index = 1 if grouped else 0
    while index < len(raw):
        ch = raw[index]
        if ch == "\\" and index + 1 < len(raw) and raw[index + 1] in _ESCAPABLE:
            append(raw[index + 1])
            index += 2
            continue
        if ch == "<":
            match = _TOKEN.match(raw, index)
            if not match:
                return invalid()
            token = match.group()
            style = token[-2]
            if token[1] == "/":
                if not stack or stack.pop() != style:
                    return invalid()
            else:
                if style in stack:
                    return invalid()
                stack.append(style)
            index = match.end()
            continue
        if ch == "]" and grouped and index == len(raw) - 1 and not stack:
            closed = True
            index += 1
            continue
        if ch in "[]>":
            return invalid()
        append(ch)
        index += 1
    if stack or (grouped and (not closed or not chars)):
        return invalid()
    return chars, grouped, False


def parse_effect_text(source: str, *, syntax: bool = False, italic: bool = False) -> dict:
    """Decode effect text only, retaining Unicode scalar offsets on LF-separated source."""
    if not _scalar_string(source):
        raise ValueError("Invalid effect text")
    lines = []
    malformed_lines = []
    offset = 0
    for index, raw in enumerate(source.replace("\r\n", "\n").replace("\r", "\n").split("\n")):
        chars, grouped, malformed = _scan_line(raw, syntax, italic)
        text = "".join(ch["text"] for ch in chars)
        lines.append({
            "text": text, "grouped": grouped, "start": offset, "end": offset + len(chars),
            "runs": _styled_runs(chars, offset),
        })
        if malformed:
            malformed_lines.append(index)
        offset += len(chars) + 1
    return {
        "display": "\n".join(line["text"] for line in lines),
        "lines": lines,
        "malformedLines": malformed_lines,
    }


def _cluster_ends(chars: list[dict], start: int, end: int) -> list[int]:
    """Marks, emoji modifiers and ZWJ-linked scalars stay together across styles."""
    ends: list[int] = []
    joined = False
    for index in range(start, end):
        ch = chars[index]["text"]
        if ends and (joined or ch == "\u200d" or unicodedata.category(ch).startswith("M")
                     or 0x1F3FB <= ord(ch) <= 0x1F3FF):
            ends[-1] = index + 1
        else:
            ends.append(index + 1)
        joined = ch == "\u200d"
    return ends


def _wrap_line(line: dict, width: int, size: int, measure_runs: Callable) -> list[dict]:
    chars = [
        {"text": ch, "bold": run["bold"], "italic": run["italic"]}
        for run in line["runs"] for ch in run["text"]
    ]

    def make_row(start: int, end: int) -> dict:
        segment = chars[start:end]
        offset = line["start"] + start
        runs = _styled_runs(segment, offset)
        measure = measure_runs(runs, size) if runs else {"advance": 0, "left": 0, "right": 0}
        if not isinstance(measure, dict) or not all(
            type(measure.get(key)) in (int, float) and math.isfinite(measure[key])
            for key in ("advance", "left", "right")
        ) or measure["advance"] < 0 or measure["left"] > measure["right"]:
            raise ValueError("Unmeasurable effect text")
        extent = max(measure["advance"], measure["right"]) - min(0, measure["left"])
        if not math.isfinite(extent):
            raise ValueError("Unmeasurable effect text")
        ratio = width / extent if line["grouped"] and extent > width else 1
        return {
            "text": "".join(ch["text"] for ch in segment),
            "start": offset, "end": line["start"] + end, "runs": runs,
            "measure": measure, "extent": extent, "grouped": line["grouped"],
            "ratio": ratio, "xOffset": -min(0, measure["left"]) * ratio,
            "isLastInParagraph": False,
        }

    if line["grouped"]:
        return [dict(make_row(0, len(chars)), isLastInParagraph=True)]

    words = []
    index = 0
    while index < len(chars):
        if _whitespace(chars[index]["text"]):
            index += 1
            continue
        start = index
        index += 1
        while index < len(chars) and not _whitespace(chars[index]["text"]):
            index += 1
        words.append((start, index))
    if not words:
        return [dict(make_row(0, 0), isLastInParagraph=True)]

    rows = []
    current = None
    for start, end in words:
        if current is not None:
            candidate = make_row(current["start"] - line["start"], end)
            if candidate["extent"] <= width:
                current = candidate
                continue
            rows.append(current)
        current = make_row(start, end)
        if current["extent"] <= width:
            continue

        piece_start = start
        current = None
        for next_end in _cluster_ends(chars, start, end):
            piece = make_row(piece_start, next_end)
            if current is not None and piece["extent"] > width:
                rows.append(current)
                piece_start = current["end"] - line["start"]
                piece = make_row(piece_start, next_end)
            current = piece
    rows.append(dict(current, isLastInParagraph=True))
    return rows


def line_capacity(height: int, size: int, tight: bool = False) -> int:
    return 100 * height // ((100 if tight else 115) * size)


def _omitted_ranges(display: str, rows: list[dict]) -> list[list[int]]:
    ranges: list[list[int]] = []
    for row in rows:
        for index in range(row["start"], row["end"]):
            if _whitespace(display[index]):
                continue
            if ranges and ranges[-1][1] == index:
                ranges[-1][1] += 1
            else:
                ranges.append([index, index + 1])
    return ranges


def layout_effect_box(box: dict, measure_runs: Callable) -> dict:
    """Return C08 fit and the exact measured rows for Pillow to paint.

    measure_runs(runs, size) returns finite advance, left and right ink/advance
    measurements relative to the run origin and optional engine painting data.
    Positions are in card pixels, rounded only for final raster placement.
    """
    key, text = box.get("key"), box.get("text")
    width, height = box.get("width"), box.get("maxHeight")
    min_size, max_size = box.get("minSize"), box.get("maxSize")
    shrink, syntax, italic = (box.get(field, False) for field in ("shrink", "syntax", "italic"))
    if (
        key not in ("desc", "pendDesc")
        or not all(type(value) is int for value in (width, height, min_size, max_size))
        or width <= 0 or height <= 0 or min_size <= 0 or max_size < min_size
        or not all(type(value) is bool for value in (shrink, syntax, italic))
        or not callable(measure_runs)
    ):
        raise ValueError("Invalid effect box")
    parsed = parse_effect_text(text, syntax=syntax, italic=italic)
    for size in range(max_size, min_size - 1, -1):
        rows = [
            row for line in parsed["lines"]
            for row in _wrap_line(line, width, size, measure_runs)
        ]
        while rows and _whitespace(rows[-1]["text"]):
            rows.pop()
        if len(rows) <= line_capacity(height, size) or size == min_size:
            break
    tight = shrink and size == min_size and len(rows) > line_capacity(height, size)
    advance = size * (100 if tight else 115)
    shown = min(len(rows), line_capacity(height, size, tight))
    if any(not row["grouped"] and row["extent"] > width for row in rows[:shown]):
        raise ValueError("A visible effect glyph exceeds the box width")
    omitted_ranges = _omitted_ranges(parsed["display"], rows[shown:])
    fit = {
        "key": key, "size": size, "minSize": min_size, "maxSize": max_size,
        "shrink": shrink, "tight": tight, "lines": len(rows), "shown": shown,
        "lost": len(rows) - shown, "omitted": sum(end - start for start, end in omitted_ranges),
        "capacityFull": line_capacity(height, max_size), "capacityMin": line_capacity(height, min_size),
        "omittedRanges": omitted_ranges,
    }
    return {
        "fit": fit, "display": parsed["display"], "malformedLines": parsed["malformedLines"],
        "advanceHundredths": advance,
        "rowSpans": [{"start": row["start"], "end": row["end"]} for row in rows],
        "rows": [dict(row, yOffset=index * advance / 100) for index, row in enumerate(rows)],
    }
