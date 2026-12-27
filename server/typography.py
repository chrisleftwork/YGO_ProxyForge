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


# Proposed checked ordinary-role selection. Keep the pure policy and spans in
# step with js/typography.js. No font loading or repertoire discovery here.
_ORDINARY_LITERAL_FONTS = {
    "legacyTitle": "font:title",
    "typeLine": "font:type_bold",
    "spellTrapHeader": "font:type_bold",
    "statLabel": "font:type_bold",
    "statValue": "font:type_bold",
    "diagonalWatermark": "font:type_bold",
    "passcode": "font:small_print",
    "setCode": "font:small_print",
    "bottomWatermark": "font:small_print",
    "edition": "font:edition",
    "editionWide": "font:edition_wide",
    "pendScaleLeft": "font:pendulum_scale",
    "pendScaleRight": "font:pendulum_scale",
    "attributeLabel": "font:attribute",
}
_ORDINARY_EFFECT_FONTS = ("font:effect", "font:lore_italic")
_ORDINARY_LINK_SYMBOLS = frozenset("●ЯØ™©★∞☆")
_ORDINARY_SMALL_CAPS_ROLES = frozenset(("legacyTitle", "typeLine", "spellTrapHeader"))
SMALL_CAPS_ACCENT_STYLE = "small-caps-scaled-accent"
_SMALL_CAPS_ACCENTS = frozenset("àèìòùáéíóúýâêîôûäëïöüÿãõñç")


def small_caps_accent_capital(text):
    """Native small-cap faces draw these accents at cap height."""
    if not isinstance(text, str) or len(text) != 1:
        return None
    lower = text.lower()
    return lower.upper() if lower in _SMALL_CAPS_ACCENTS else None


def ordinary_small_caps_accent_paint(role, text):
    capital = small_caps_accent_capital(text) if role in _ORDINARY_SMALL_CAPS_ROLES else None
    return None if capital == text else capital


class OrdinaryTextUnavailable(ValueError):
    def __init__(self, role, reason, *, start=None, end=None, font_id=None, role_index=None):
        super().__init__(f"Ordinary text unavailable: {role} ({reason})")
        self.detail = {"role": role, "reason": reason, "start": start,
                       "end": end, "fontId": font_id, "roleIndex": role_index}


def _ordinary_exact(value, keys):
    return isinstance(value, dict) and set(value) == set(keys)


def _ordinary_spans(role_input, effect):
    if not effect:
        chars, _, _ = _literal_line(role_input["text"], False)
        return [(chars, 0)]
    parsed = parse_effect_text(
        role_input["text"], syntax=role_input["syntax"], italic=role_input["italic"],
    )
    spans = []
    for line in parsed["lines"]:
        chars = [
            {"text": ch, "bold": run["bold"], "italic": run["italic"]}
            for run in line["runs"] for ch in run["text"]
        ]
        if line["grouped"]:
            # The current layout measures even a trailing grouped blank
            # before removing its row.
            spans.append((chars, line["start"]))
            continue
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
            continue
        boundaries = {0, *_cluster_ends(chars, 0, len(chars))}
        for start, end in words:
            if start not in boundaries or end not in boundaries:
                raise OrdinaryTextUnavailable(
                    role_input["role"], "word-cluster-boundary",
                    start=line["start"] + start, end=line["start"] + end,
                )
        start, end = words[0][0], words[-1][1]
        spans.append((chars[start:end], line["start"] + start))
    return spans


def plan_ordinary_role(role_input, policy):
    """Pure plan over a single active role and reviewed immutable face policy.

    The owner supplies exact metric dependencies; identity/candidate are pure
    methods, with no installed-file read or font engine behind the callbacks.
    The result is operation-local data, treated as read-only by the renderer.
    """
    if (
        not _ordinary_exact(role_input, ("role", "text", "syntax", "italic", "metricFontIds"))
        or not _scalar_string(role_input["text"])
        or not _scalar_string(role_input["role"])
        or type(role_input["syntax"]) is not bool
        or type(role_input["italic"]) is not bool
        or not isinstance(role_input["metricFontIds"], list)
    ):
        raise ValueError("Invalid ordinary role")
    role, text = role_input["role"], role_input["text"]
    syntax, italic, metric_ids = (role_input[key] for key in ("syntax", "italic", "metricFontIds"))
    effect = role in ("desc", "pendDesc")
    if effect:
        primary_ids = _ORDINARY_EFFECT_FONTS
    else:
        primary_ids = (_ORDINARY_LITERAL_FONTS[role],) if role in _ORDINARY_LITERAL_FONTS else ()
    revision = getattr(policy, "revision", None)
    if (
        not primary_ids or (not effect and (syntax or italic))
        or any(font_id not in primary_ids for font_id in metric_ids)
        or len(set(metric_ids)) != len(metric_ids)
        or not _scalar_string(revision) or not revision
        or not callable(getattr(policy, "identity", None))
        or not callable(getattr(policy, "candidate", None))
    ):
        raise ValueError("Invalid ordinary role or face policy")

    expected, required = {}, {}

    def identity(font_id):
        if font_id not in expected:
            face = policy.identity(font_id)
            if (
                not _ordinary_exact(face, ("fontId", "version", "path", "sha256"))
                or face["fontId"] != font_id
                or not _scalar_string(face["version"]) or not face["version"]
                or not _scalar_string(face["path"]) or not face["path"]
                or not isinstance(face["sha256"], str)
                or re.fullmatch(r"[0-9a-f]{64}", face["sha256"]) is None
            ):
                raise OrdinaryTextUnavailable(role, "unknown-face-identity", font_id=font_id)
            expected[font_id] = dict(face)
        return expected[font_id]

    for font_id in metric_ids:
        required[font_id] = identity(font_id)

    clusters = []
    for span_chars, offset in _ordinary_spans(role_input, effect):
        start = 0
        for end in _cluster_ends(span_chars, 0, len(span_chars)):
            chars = span_chars[start:end]
            bold, cluster_italic = chars[0]["bold"], chars[0]["italic"]
            cluster = {
                "role": role, "text": "".join(char["text"] for char in chars),
                "start": offset + start, "end": offset + end,
                "bold": bold, "italic": cluster_italic,
            }
            if any(char["bold"] != bold or char["italic"] != cluster_italic for char in chars):
                raise OrdinaryTextUnavailable(
                    role, "mixed-cluster-style", start=cluster["start"], end=cluster["end"],
                )
            primary_id = (
                _ORDINARY_EFFECT_FONTS[int(cluster_italic)] if effect else primary_ids[0]
            )
            fallbacks = (
                ("font:link_rating", "font:ocg")
                if cluster["text"] in _ORDINARY_LINK_SYMBOLS else ("font:ocg",)
            )
            selected = None
            for font_id in (primary_id, *fallbacks):
                face = identity(font_id)
                # Private copies prevent a caller modifying retained descriptors
                # or the original display/style span during a policy query.
                evidence = policy.candidate(dict(face), dict(cluster))
                if _ordinary_exact(evidence, ("state",)) and evidence["state"] == "missing":
                    continue
                paint_text = evidence.get("paintText") if isinstance(evidence, dict) else None
                accent_paint = ordinary_small_caps_accent_paint(role, cluster["text"])
                equivalent = (
                    paint_text == cluster["text"]
                    or (cluster["text"] == "e\u0301" and paint_text == "é")
                    or (policy is ordinary_face_policy and accent_paint is not None
                        and evidence.get("styleId") == SMALL_CAPS_ACCENT_STYLE and paint_text == accent_paint)
                )
                if (
                    not _ordinary_exact(evidence, ("state", "paintText", "styleId"))
                    or evidence["state"] != "covered" or not equivalent
                    or not _scalar_string(evidence["styleId"]) or not evidence["styleId"]
                ):
                    raise OrdinaryTextUnavailable(
                        role, "unknown-coverage-or-style", start=cluster["start"],
                        end=cluster["end"], font_id=font_id,
                    )
                required[font_id] = face
                selected = dict(cluster, primaryId=primary_id, fontId=font_id,
                                paintText=paint_text, styleId=evidence["styleId"])
                break
            if selected is None:
                raise OrdinaryTextUnavailable(
                    role, "cluster-unavailable", start=cluster["start"], end=cluster["end"],
                )
            clusters.append(selected)
            start = end
    if policy.revision != revision:
        raise ValueError("Changed ordinary face policy")
    return {
        "role": role, "text": text, "syntax": syntax, "italic": italic,
        "policyRevision": revision, "metricFontIds": list(metric_ids),
        "clusters": clusters, "faces": list(required.values()),
    }


def layout_planned_effect_box(box, plan, measure_selected_runs):
    """Use the existing fit search on the exact preselected cluster plan."""
    if (
        not isinstance(box, dict) or not isinstance(plan, dict)
        or plan.get("role") != box.get("key")
        or plan.get("role") not in ("desc", "pendDesc")
        or plan.get("text") != box.get("text")
        or type(box.get("syntax", False)) is not bool
        or type(box.get("italic", False)) is not bool
        or plan.get("syntax") != box.get("syntax", False)
        or plan.get("italic") != box.get("italic", False)
        or not callable(measure_selected_runs)
    ):
        raise ValueError("Mismatched ordinary effect plan")
    role = plan["role"]
    by_start = {cluster["start"]: dict(cluster) for cluster in plan["clusters"]}
    metric_ids = tuple(plan["metricFontIds"])

    def measure(runs, size):
        start, end = runs[0]["start"], runs[-1]["end"]
        selected = []
        cursor = start
        while cursor < end:
            cluster = by_start.get(cursor)
            if not cluster or cluster["end"] <= cursor or cluster["end"] > end:
                raise OrdinaryTextUnavailable(
                    role, "mismatched-measure-span", start=start, end=end,
                )
            selected.append(dict(cluster))
            cursor = cluster["end"]
        chars = [
            {"text": ch, "bold": cluster["bold"], "italic": cluster["italic"]}
            for cluster in selected for ch in cluster["text"]
        ]
        if _styled_runs(chars, start) != runs:
            raise OrdinaryTextUnavailable(role, "mismatched-measure-style", start=start, end=end)
        measured = measure_selected_runs(
            [dict(cluster) for cluster in selected], size, list(metric_ids),
        )
        if not isinstance(measured, dict):
            raise OrdinaryTextUnavailable(role, "unmeasurable", start=start, end=end)
        return dict(measured, selectedClusters=selected)

    return layout_effect_box(box, measure)


def plan_ordinary_roles(inputs, policy):
    """Plan all active roles of one checked tile in the owner's actual order."""
    revision = getattr(policy, "revision", None)
    if (
        not isinstance(inputs, list) or not _scalar_string(revision) or not revision
        or not callable(getattr(policy, "identity", None))
        or not callable(getattr(policy, "candidate", None))
    ):
        raise ValueError("Invalid ordinary roles or face policy")
    roles, required = [], {}
    for role_index, role_input in enumerate(inputs):
        try:
            plan = plan_ordinary_role(role_input, policy)
        except OrdinaryTextUnavailable as error:
            detail = error.detail
            raise OrdinaryTextUnavailable(
                detail["role"], detail["reason"], start=detail["start"],
                end=detail["end"], font_id=detail["fontId"], role_index=role_index,
            ) from error
        if plan["policyRevision"] != revision:
            raise ValueError("Changed ordinary face policy")
        for face in plan["faces"]:
            prior = required.get(face["fontId"])
            if prior is not None and prior != face:
                raise OrdinaryTextUnavailable(
                    plan["role"], "conflicting-face-identity", font_id=face["fontId"],
                    role_index=role_index,
                )
            if prior is None:
                required[face["fontId"]] = dict(face)
        roles.append(plan)
    return {"policyRevision": revision, "roles": roles, "faces": list(required.values())}


# Exact source identities, shared Unicode cmap ranges and union-only ranges.
# Effect/lore each have a single eligible Windows Unicode BMP subtable.
# Link/OCG retain independently verified misses without a positive fallback
# style. Keep source facts and intrinsic primary-face decisions paired with
# js/typography.js; actual material, measurement and paint remain required.
_ORDINARY_FACE_FACTS = (
    (
        "font:attribute", "s1-1f055b9",
        "assets/fonts/Attribute-text-StoneSerifITCProBold.OTF",
        "d1c330bc48d7d30861ed9031a299a24184a6001f2c4456917a763e95d6bbbf87",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x017e), (0x0192, 0x0192), (0x01fc, 0x01ff),
            (0x0218, 0x021b), (0x02c6, 0x02c7), (0x02c9, 0x02c9), (0x02d8, 0x02dd),
            (0x03a9, 0x03a9), (0x03bc, 0x03bc), (0x03c0, 0x03c0), (0x1e80, 0x1e85),
            (0x1ef2, 0x1ef3), (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x201e),
            (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a),
            (0x2044, 0x2044), (0x2070, 0x2070), (0x2074, 0x2079), (0x2080, 0x2089),
            (0x20ac, 0x20ac), (0x2113, 0x2113), (0x2122, 0x2122), (0x2126, 0x2126),
            (0x212e, 0x212e), (0x2153, 0x2154), (0x215b, 0x215e), (0x2202, 0x2202),
            (0x2206, 0x2206), (0x220f, 0x220f), (0x2211, 0x2212), (0x2215, 0x2215),
            (0x2219, 0x221a), (0x221e, 0x221e), (0x222b, 0x222b), (0x2248, 0x2248),
            (0x2260, 0x2260), (0x2264, 0x2265), (0x25ca, 0x25ca), (0xe097, 0xe09f),
            (0xe100, 0xe113), (0xe11e, 0xe127), (0xe134, 0xe143), (0xe22b, 0xe22b),
            (0xe506, 0xe506), (0xe508, 0xe50a), (0xe900, 0xe900), (0xf6c3, 0xf6c3),
            (0xf6dc, 0xf6dc), (0xf724, 0xf724), (0xf730, 0xf739), (0xf7a2, 0xf7a2),
            (0xfb00, 0xfb04), (0xfe5f, 0xfe5f), (0xfe6a, 0xfe6a),
        ),
        (),
    ),
    (
        "font:edition", "s1-1f055b9",
        "assets/fonts/1st-Edition-and-LIMITEDEDITION_font-StoneSerifITCProSemiBd.OTF",
        "3234654b2c17dbdf059cf8cf5bfe51e641ac742f28215f8c641fe23b7217843d",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x017e), (0x0192, 0x0192), (0x01fc, 0x01ff),
            (0x0218, 0x021b), (0x02c6, 0x02c7), (0x02c9, 0x02c9), (0x02d8, 0x02dd),
            (0x03a9, 0x03a9), (0x03bc, 0x03bc), (0x03c0, 0x03c0), (0x1e80, 0x1e85),
            (0x1ef2, 0x1ef3), (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x201e),
            (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a),
            (0x2044, 0x2044), (0x2070, 0x2070), (0x2074, 0x2079), (0x2080, 0x2089),
            (0x20ac, 0x20ac), (0x2113, 0x2113), (0x2122, 0x2122), (0x2126, 0x2126),
            (0x212e, 0x212e), (0x2153, 0x2154), (0x215b, 0x215e), (0x2202, 0x2202),
            (0x2206, 0x2206), (0x220f, 0x220f), (0x2211, 0x2212), (0x2215, 0x2215),
            (0x2219, 0x221a), (0x221e, 0x221e), (0x222b, 0x222b), (0x2248, 0x2248),
            (0x2260, 0x2260), (0x2264, 0x2265), (0x25ca, 0x25ca), (0xe000, 0xe056),
            (0xe058, 0xe081), (0xe08a, 0xe08d), (0xe08f, 0xe08f), (0xe094, 0xe094),
            (0xe097, 0xe09f), (0xe100, 0xe113), (0xe11e, 0xe127), (0xe134, 0xe143),
            (0xe22b, 0xe22b), (0xe506, 0xe506), (0xe508, 0xe50a), (0xe900, 0xe900),
            (0xf6c3, 0xf6c3), (0xf6dc, 0xf6dc), (0xf724, 0xf724), (0xf730, 0xf739),
            (0xf7a2, 0xf7a2), (0xfb00, 0xfb04), (0xfe5f, 0xfe5f), (0xfe6a, 0xfe6a),
        ),
        (),
    ),
    (
        "font:edition_wide", "s1-1f055b9",
        "assets/fonts/speed-duel-and-DUEL-TERMINAL_FONT-Copperplate-Gothic-Std-31-BC.ttf",
        "2aed484db0dc3145cb5f933acb634b36241abd764b5f3354290eb841b6040329",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x00ff), (0x0131, 0x0131), (0x0141, 0x0142),
            (0x0152, 0x0153), (0x0160, 0x0161), (0x0178, 0x0178), (0x017d, 0x017e),
            (0x0192, 0x0192), (0x02c6, 0x02c7), (0x02c9, 0x02c9), (0x02d8, 0x02dd),
            (0x03a9, 0x03a9), (0x03bc, 0x03bc), (0x03c0, 0x03c0), (0x2013, 0x2014),
            (0x2018, 0x201a), (0x201c, 0x201e), (0x2020, 0x2022), (0x2026, 0x2026),
            (0x2030, 0x2030), (0x2039, 0x203a), (0x2044, 0x2044), (0x20ac, 0x20ac),
            (0x2113, 0x2113), (0x2122, 0x2122), (0x2126, 0x2126), (0x212e, 0x212e),
            (0x2202, 0x2202), (0x2206, 0x2206), (0x220f, 0x220f), (0x2211, 0x2212),
            (0x2215, 0x2215), (0x2219, 0x221a), (0x221e, 0x221e), (0x222b, 0x222b),
            (0x2248, 0x2248), (0x2260, 0x2260), (0x2264, 0x2265), (0x25ca, 0x25ca),
            (0xf6f4, 0xf6ff), (0xf721, 0xf721), (0xf726, 0xf726), (0xf73f, 0xf73f),
            (0xf760, 0xf77a), (0xf7a1, 0xf7a1), (0xf7a8, 0xf7a8), (0xf7af, 0xf7af),
            (0xf7b4, 0xf7b4), (0xf7b8, 0xf7b8), (0xf7bf, 0xf7bf), (0xf7e0, 0xf7f6),
            (0xf7f8, 0xf7ff), (0xfb01, 0xfb02),
        ),
        (),
    ),
    (
        "font:effect", "s1-1f055b9",
        "assets/fonts/card-effect.ttf",
        "56e0b4c323c0c0d343f53bb46e9d2aaefd21410cd7d6565e635359b7e50ea0a9",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x00ab), (0x00ae, 0x00b0), (0x00b2, 0x00f6),
            (0x00f8, 0x0103), (0x0110, 0x0113), (0x0128, 0x012b), (0x0131, 0x0131),
            (0x0141, 0x0142), (0x014c, 0x014d), (0x0152, 0x0153), (0x0160, 0x0161),
            (0x0168, 0x016b), (0x0178, 0x0178), (0x017d, 0x017e), (0x0192, 0x0192),
            (0x01a0, 0x01a1), (0x01af, 0x01b0), (0x02c6, 0x02c7), (0x02d8, 0x02dd),
            (0x037e, 0x037e), (0x03a9, 0x03a9), (0x03b1, 0x03b2), (0x03bc, 0x03bc),
            (0x1ea0, 0x1ef9), (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x2022),
            (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a), (0x20ac, 0x20ac),
            (0x2116, 0x2116), (0x2122, 0x2122), (0x2126, 0x2126), (0x2202, 0x2202),
            (0x2212, 0x2212), (0x2215, 0x2215), (0x22c5, 0x22c5), (0x25cf, 0x25cf),
            (0x30fb, 0x30fb), (0xe000, 0xe002), (0xf8ff, 0xf8ff), (0xfb00, 0xfb04),
        ),
        (),
    ),
    (
        "font:link_rating", "s1-1f055b9",
        "assets/fonts/Link-Scale-rog2_sans_serif_std_b_by_hammerbro101_dd8d7hb.otf",
        "b4f0525d4ecaf8090233ba605fe111459f55b8c8cf98e4c3ad51ed5cde3b6531",
        ("Ɐ", "\u2006"),
        None,
        (),
    ),
    (
        "font:lore_italic", "s1-1f055b9",
        "assets/fonts/card-lore-italic.ttf",
        "432d2e9d936f3a77ac18cff25521f1de81077a1c3510218821bafcb81802411c",
        (),
        (
            (0x0020, 0x007e), (0x0080, 0x0080), (0x00a0, 0x0103), (0x0110, 0x0113),
            (0x0128, 0x012b), (0x0131, 0x0131), (0x0141, 0x0142), (0x014c, 0x014d),
            (0x0152, 0x0153), (0x0160, 0x0161), (0x0168, 0x016b), (0x0178, 0x0178),
            (0x017d, 0x017e), (0x0192, 0x0192), (0x01a0, 0x01a1), (0x01af, 0x01b0),
            (0x02c6, 0x02c7), (0x02c9, 0x02c9), (0x02d8, 0x02dd), (0x03bc, 0x03bc),
            (0x1ea0, 0x1ef9), (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x201e),
            (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a),
            (0x2044, 0x2044), (0x20ac, 0x20ac), (0x2122, 0x2122), (0x2212, 0x2212),
            (0x2215, 0x2215), (0x2219, 0x2219), (0xfb01, 0xfb02),
        ),
        (),
    ),
    (
        "font:ocg", "p06-resources-cba2103cbf66",
        "assets/typography/ocg-df-leisho-3.ttf",
        "01a2ce067b2cdc4abc5363729daab3e40199a866f821295d1d3cdc3883cc9f91",
        ("™", "©", "\u2006"),
        None,
        (),
    ),
    (
        "font:pendulum_scale", "s1-1f055b9",
        "assets/fonts/Pendulum-Scale-text_MatrixBoldSmallCaps.ttf",
        "930cfda339d21b4d6652422f3e63f610a4ff144af550729558da11b2879442d2",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x00ac), (0x00ae, 0x00ff), (0x0131, 0x0131),
            (0x0141, 0x0142), (0x0152, 0x0153), (0x0160, 0x0161), (0x0178, 0x0178),
            (0x017d, 0x017e), (0x0192, 0x0192), (0x02c6, 0x02c7), (0x02d8, 0x02dd),
            (0x0394, 0x0394), (0x03a9, 0x03a9), (0x03c0, 0x03c0), (0x2013, 0x2014),
            (0x2018, 0x201a), (0x201c, 0x201e), (0x2020, 0x2022), (0x2026, 0x2026),
            (0x2030, 0x2030), (0x2039, 0x203a), (0x2044, 0x2044), (0x2122, 0x2122),
            (0x2202, 0x2202), (0x220f, 0x220f), (0x2211, 0x2212), (0x221a, 0x221a),
            (0x221e, 0x221e), (0x222b, 0x222b), (0x2248, 0x2248), (0x2260, 0x2260),
            (0x2264, 0x2265), (0x25ca, 0x25ca), (0xf8ff, 0xf8ff), (0xfb01, 0xfb02),
        ),
        (),
    ),
    (
        "font:small_print", "s1-1f055b9",
        "assets/fonts/card-pack-and-serial-and-watermark_fontStoneSerifITCProMedium.OTF",
        "3c466d21efc970f360b29a80238f6f07be868d67fc1760bc33ead5e9a6482206",
        (),
        (
            (0x0020, 0x007e), (0x00a0, 0x017e), (0x0192, 0x0192), (0x01fc, 0x01ff),
            (0x0218, 0x021b), (0x02c6, 0x02c7), (0x02c9, 0x02c9), (0x02d8, 0x02dd),
            (0x03a9, 0x03a9), (0x03bc, 0x03bc), (0x03c0, 0x03c0), (0x1e80, 0x1e85),
            (0x1ef2, 0x1ef3), (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x201e),
            (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a),
            (0x2044, 0x2044), (0x2070, 0x2070), (0x2074, 0x2079), (0x2080, 0x2089),
            (0x20ac, 0x20ac), (0x2113, 0x2113), (0x2122, 0x2122), (0x2126, 0x2126),
            (0x212e, 0x212e), (0x2153, 0x2154), (0x215b, 0x215e), (0x2202, 0x2202),
            (0x2206, 0x2206), (0x220f, 0x220f), (0x2211, 0x2212), (0x2215, 0x2215),
            (0x2219, 0x221a), (0x221e, 0x221e), (0x222b, 0x222b), (0x2248, 0x2248),
            (0x2260, 0x2260), (0x2264, 0x2265), (0x25ca, 0x25ca), (0xe000, 0xe056),
            (0xe058, 0xe081), (0xe08a, 0xe08d), (0xe08f, 0xe08f), (0xe094, 0xe094),
            (0xe097, 0xe09f), (0xe100, 0xe113), (0xe11e, 0xe127), (0xe134, 0xe143),
            (0xe22b, 0xe22b), (0xe506, 0xe506), (0xe508, 0xe50a), (0xe900, 0xe900),
            (0xf6c3, 0xf6c3), (0xf6dc, 0xf6dc), (0xf724, 0xf724), (0xf730, 0xf739),
            (0xf7a2, 0xf7a2), (0xfb00, 0xfb04), (0xfe5f, 0xfe5f), (0xfe6a, 0xfe6a),
        ),
        (),
    ),
    (
        "font:title", "s1-1f055b9",
        "assets/fonts/card-title.ttf",
        "6468a5b0b28be7129570c74f39428969a206ef0db08883557c9fca1d0b94ae62",
        ("●", "Я", "Ɐ", "★", "☆"),
        (
            (0x0020, 0x007e), (0x00a0, 0x00b0), (0x00b4, 0x00b8), (0x00ba, 0x00bb),
            (0x00bf, 0x00d6), (0x00d8, 0x00ff), (0x0131, 0x0131), (0x0141, 0x0142),
            (0x0152, 0x0153), (0x0178, 0x0178), (0x0192, 0x0192), (0x02c6, 0x02c7),
            (0x02c9, 0x02c9), (0x02d8, 0x02dd), (0x03a9, 0x03a9), (0x03bc, 0x03bc),
            (0x03c0, 0x03c0), (0x2010, 0x2010), (0x2013, 0x2014), (0x2018, 0x201a),
            (0x201c, 0x201e), (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2030),
            (0x2039, 0x203a), (0x2044, 0x2044), (0x2122, 0x2122), (0x2126, 0x2126),
            (0x2202, 0x2202), (0x2212, 0x2212), (0x2219, 0x2219), (0x221e, 0x221e),
            (0x2264, 0x2265), (0xf000, 0xf002),
        ),
        (
            (0x0100, 0x0103), (0x0110, 0x0113), (0x0128, 0x012b), (0x014c, 0x014d),
            (0x0168, 0x016b), (0x01a0, 0x01a1), (0x01af, 0x01b0), (0x03b1, 0x03b2),
            (0x1ea0, 0x1ef9), (0x201f, 0x201f), (0x2116, 0x2116), (0x30fb, 0x30fb),
        ),
    ),
    (
        "font:type_bold", "s1-1f055b9",
        "assets/fonts/card-type-bold.ttf",
        "bfeba9dacb92f6e2caf1203ddccb4e3cf7cdd3aaf2f8787c6f2e532e2dee8fd3",
        (),
        (
            (0x0020, 0x007e), (0x00a1, 0x00ac), (0x00ae, 0x00ff), (0x0131, 0x0131),
            (0x0141, 0x0142), (0x0152, 0x0153), (0x0160, 0x0161), (0x0178, 0x0178),
            (0x017d, 0x017e), (0x0192, 0x0192), (0x02c6, 0x02c7), (0x02d8, 0x02dd),
            (0x2013, 0x2014), (0x2018, 0x201a), (0x201c, 0x201e), (0x2020, 0x2022),
            (0x2026, 0x2026), (0x2030, 0x2030), (0x2039, 0x203a), (0x2044, 0x2044),
            (0x2122, 0x2122), (0x2212, 0x2212), (0xfb01, 0xfb02),
        ),
        (
            (0x0100, 0x0103), (0x0110, 0x0113), (0x0128, 0x012b), (0x014c, 0x014d),
            (0x0168, 0x016b), (0x01a0, 0x01a1), (0x01af, 0x01b0), (0x1ea0, 0x1ef9),
        ),
    ),
)


class _OrdinaryFacePolicy:
    """Immutable paired source policy with fresh identity records."""

    __slots__ = ()
    revision = "p06-ordinary-face-policy-v5"

    def identity(self, font_id):
        for expected_id, version, path, digest, _, _, _ in _ORDINARY_FACE_FACTS:
            if font_id == expected_id:
                return {"fontId": expected_id, "version": version, "path": path, "sha256": digest}
        return None

    def candidate(self, face, cluster):
        if not _ordinary_exact(face, ("fontId", "version", "path", "sha256")):
            return {"state": "unknown"}
        for font_id, version, path, digest, missing_scalars, shared_ranges, other_ranges in _ORDINARY_FACE_FACTS:
            if (face["fontId"], face["version"], face["path"], face["sha256"]) != (
                font_id, version, path, digest,
            ):
                continue
            text = cluster.get("text") if isinstance(cluster, dict) else None
            if not _scalar_string(text):
                return {"state": "unknown"}
            # The verified effect face lacks U+0301 but paints precomposed é.
            # Keep this exact canonical equivalent in the paint input only.
            paint_text = "é" if font_id == "font:effect" and text == "e\u0301" else text
            if len(paint_text) != 1:
                return {"state": "unknown"}
            if paint_text in missing_scalars:
                return {"state": "missing"}
            if shared_ranges is None:
                return {"state": "unknown"}

            code_point = ord(paint_text)
            if not any(first <= code_point <= last for first, last in shared_ranges):
                mapped_elsewhere = any(first <= code_point <= last for first, last in other_ranges)
                return {"state": "unknown" if mapped_elsewhere else "missing"}

            # Mapped controls, isolated marks and private-use scalars need a
            # reviewed literal paint decision. Preserve the raw span and
            # requested style even when the composed effect glyph supplies paint.
            if (
                not _ordinary_exact(cluster, ("role", "text", "start", "end", "bold", "italic"))
                or not _scalar_string(cluster["role"])
                or type(cluster["bold"]) is not bool or type(cluster["italic"]) is not bool
                or type(cluster["start"]) is not int or type(cluster["end"]) is not int
                or not 0 <= cluster["start"] < cluster["end"] <= 2**53 - 1
                or cluster["end"] - cluster["start"] != len(text)
                or unicodedata.category(paint_text).startswith(("C", "M"))
                or unicodedata.category(paint_text) in ("Zl", "Zp")
            ):
                return {"state": "unknown"}
            role = cluster["role"]
            # Bold is limited to literal single-scalar paint on effect primaries.
            # The regular decomposed-accent paint exception remains unstyled.
            if (
                (cluster["bold"] and (role not in ("desc", "pendDesc") or text != paint_text))
                or (text != paint_text and (role not in ("desc", "pendDesc") or cluster["italic"]))
            ):
                return {"state": "unknown"}
            if role in ("desc", "pendDesc"):
                primary_id = _ORDINARY_EFFECT_FONTS[int(cluster["italic"])]
            else:
                primary_id = _ORDINARY_LITERAL_FONTS.get(role) if not cluster["italic"] else None
            if font_id != primary_id:
                return {"state": "unknown"}
            if role in _ORDINARY_SMALL_CAPS_ROLES and not 0x20 <= code_point <= 0x7e:
                capital = small_caps_accent_capital(text)
                if capital is None:
                    return {"state": "unknown"}
                if capital != text:
                    if capital in missing_scalars or not any(
                        first <= ord(capital) <= last for first, last in shared_ranges
                    ):
                        return {"state": "unknown"}
                    return {"state": "covered", "paintText": capital, "styleId": SMALL_CAPS_ACCENT_STYLE}
            return {"state": "covered", "paintText": paint_text,
                    "styleId": "effect-bold-stroke-1px" if cluster["bold"] else "intrinsic"}
        return {"state": "unknown"}


ordinary_face_policy = _OrdinaryFacePolicy()
