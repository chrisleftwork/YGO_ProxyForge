#!/usr/bin/env python3
"""Build the P11 source-history ledgers from the supplied local reference files.

Offline and deterministic. It reads the support folder, the planning packet and the three raw
pool snapshots, checks every input against the packet's SHA-256 manifest, and writes derived
facts only: hashes, support-relative locators, passcodes, values and findings. No source text
and no card names are copied. Nothing is skipped silently and a later row never replaces an
earlier one.

Outputs, under --out (default reference-history/sources):
  inventory.jsonl         one record per supplied list file, with its proposed disposition
  rows.jsonl              one row candidate per source line (see --all-rows)
  comparisons.jsonl       one record per catalog list: what the local sources say about it
  anchors.jsonl           the sources behind Edison, TCG GOAT and OCG GOAT
  pool-differences.jsonl  every raw-snapshot versus catalog pool difference
  references.jsonl        the five backup links retained for reference only

Everything here is a proposal. reference-history/decisions/ holds the reviewed result, and a
raw row cannot override it.

  python3 -B tools/reference/sources.py --support DIR --packet DIR --pools DIR
  python3 -B tools/reference/sources.py ... --check      # exit 1 if the ledgers are stale
"""

import argparse
import csv
import hashlib
import json
import re
import sys
from datetime import date
from pathlib import Path

DEFAULT_OUT = Path(__file__).resolve().parents[2] / "reference-history" / "sources"

# code -> (folder under the support root, supplied file count)
COLLECTIONS = {
    "du": ("duelistsunite-dot-org-banlist-creator", 43),
    "ygoprog": ("ygoprog-dot-com-BanlistBuilder", 86),
    "ygopro": ("ygopro banlists", 161),
}
CATALOGS = ("yugioh-cards.json", "yugioh-formats.json", "yugioh-formats-and-banlists.json")
ANCHORS = {
    "tcg-edison": "edison-card-pool.json",
    "tcg-goat": "tcg-goat-card-pool.json",
    "ocg-goat": "ocg-goat-card-pool.json",
}

# Duelists Unite files named after a format instead of carrying a date the catalog uses.
DU_FORMAT_NAMES = {
    "du:Edison": "tcg-edison",
    "du:GOAT_01042005": "tcg-goat",
    "du:Link_Zoo_12062017": "tcg-link-zoo",
    "du:TeleDad": "tcg-teledad",
    "du:TenguPlant": "tcg-tengu",
    "du:TOSS_15072019": "tcg-toss",
}
# Documented corrections: corrected file -> the file it replaces.
CORRECTIONS = {"ygopro:Edison_01032010_corrected": "ygopro:Edison_01032010"}
# Restrictions the plan cites to publisher evidence that no supplied file contains.
EXTERNAL_ROWS = {
    ("ocg-inzektor:2012-03-01", "10028593"): {
        "value": 2,
        "evidence": "https://www.yugioh-card.com/japan/event/limitregulation/?list=201203",
    },
}
# Where each collection came from, as the supplied files and requirements state it. Never fetched.
ORIGINS = {
    "du": "https://duelistsunite.org/banlist-creator/",
    "ygoprog": "https://www.ygoprog.com/BanlistBuilder",
    "ygopro": "https://ygoprodeck.com/api/banlist/getBanList.php",
}
# Alternatives kept for a later backup plan (D10). Reference only: not fetched, not data inputs.
BACKUPS = (
    ("tcg-goat", "https://formatlibrary.com/cards?format=goat"),
    ("tcg-goat", "https://beta.goatformat.com/cards"),
    ("tcg-edison", "https://formatlibrary.com/cards?format=edison"),
    ("ocg-goat", "https://formatlibrary.com/cards?format=ocg-goat"),
    ("tcg-edison", "https://www.edisonformat.com/card-pool.html"),
)
BACKUP_DOCUMENT = "expanding on improve proxy forge plan.md"
# Catalog review statuses that rest on publisher or documented-correction evidence.
REVIEWED_AUTHORITY = (
    "official_historical_verified",
    "official_historical_correction",
    "official_correction",
    "corrected_and_verified",
    "historical_disagreement_resolved",
)
# Family by Duelists Unite title, checked after the content rules.
DU_TITLE_FAMILIES = (
    (r"^Blank list", "blank"),
    (r"^Rush Duel", "rush-duel"),
    (r"^Speed Duel", "speed-duel"),
    (r"^Duel Links", "duel-links"),
    (r"^MD ", "master-duel"),
    (r"Trinity$", "trinity"),
    (r"^WCS ", "world-championship"),
    (r"^Original ", "original"),
    (r"Traditional", "traditional"),
)
UNSUPPORTED = {
    "genesys": "points format, excluded by D09/D10",
    "rush-duel": "Rush Duel is a different card game rule set",
    "speed-duel": "Speed Duel is a different rule set",
    "duel-links": "Duel Links shared-group limits (values 4-6) are not modelled",
    "master-duel": "Master Duel list, not a TCG or OCG paper list",
    "era-restricted": "@type deck-building rules cannot be expressed as per-card limits",
    "trinity": "fan rule set with no supplied catalog format",
    "world-championship": "World Championship rules are not a supplied catalog context",
    "original": "fan reconstruction with no supplied catalog format",
}
PRIORITY = {"correction": 0, "ygoprog": 1, "ygopro": 2, "du": 3}

ROW = re.compile(r"^([0-9]+)[ \t]+(-?[0-9]+)(?:[ \t]+(?:--|#).*)?[ \t]*$")
SECTIONS = {"#forbidden": "forbidden", "#limited": "limited",
            "#semi-limited": "semi-limited", "#whitelist": "whitelist"}
SECTION_VALUE = {"forbidden": 0, "limited": 1, "semi-limited": 2, "whitelist": 3}
TYPE_RULE = re.compile(r"^@type[ \t]+[0-9]+[ \t]+\S+[ \t]+-?[0-9]+([ \t]+--.*)?$")


class SourceError(Exception):
    """An input is missing, altered or cannot be read without guessing."""


# ---------------------------------------------------------------- inputs

def _no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise SourceError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def load_json(path):
    with open(path, "rb") as handle:
        return json.loads(handle.read().decode("utf-8"), object_pairs_hook=_no_duplicate_keys)


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def _positive_int(value, what):
    if type(value) is not int or value <= 0:
        raise SourceError(f"invalid {what}: {value!r}")
    return str(value)


def load_identity(cards_path):
    """Canonical cards plus the set of owners of every image code, over the whole catalog."""
    document = load_json(cards_path)
    cards, owners = {}, {}
    for card in document["data"]:
        key = _positive_int(card["id"], "card id")
        if key in cards:
            raise SourceError(f"duplicate primary card id {key}")
        cards[key] = card
    for key, card in cards.items():
        for image in card["card_images"]:
            owners.setdefault(_positive_int(image["id"], "image id"), set()).add(key)
    return {"cards": cards, "owners": owners, "asOf": document["asOf"]}


def resolve(identity, raw):
    """(canonical id or None, match) for a passcode exactly as a source spelled it."""
    if not isinstance(raw, str) or not re.fullmatch(r"[0-9]+", raw):
        return None, "unknown"
    key = raw.lstrip("0")
    if key in identity["cards"]:
        return key, "primary"
    found = identity["owners"].get(key, ())
    if len(found) == 1:
        return next(iter(found)), "alias"
    return None, "ambiguous" if found else "unknown"


def load_manifest(packet):
    """{(root, path): (bytes, sha256)} from the packet's Source-fingerprints.tsv."""
    entries = {}
    with open(packet / "Source-fingerprints.tsv", newline="", encoding="utf-8") as handle:
        for row in csv.DictReader(handle, delimiter="\t"):
            key = (row["Root"], row["Path"])
            if key in entries:
                raise SourceError(f"manifest lists {key[1]} twice")
            entries[key] = (int(row["Bytes"]), row["SHA-256"])
    return entries


def read_pinned(path, manifest, key):
    if key not in manifest:
        raise SourceError(f"{key[1]} is not in the input manifest")
    try:
        data = Path(path).read_bytes()
    except OSError as error:
        raise SourceError(f"cannot read {key[1]}: {error.strerror}") from None
    size, digest = manifest[key]
    if len(data) != size or sha256_bytes(data) != digest:
        raise SourceError(f"{key[1]} differs from the input manifest")
    return data


def discover_sources(support, manifest):
    """Exactly the manifest's .conf files, verified: no missing, extra or altered list."""
    found = []
    for code, (folder, expected) in COLLECTIONS.items():
        listed = sorted(path for root, path in manifest
                        if root == "Support" and path.startswith(folder + "/") and path.endswith(".conf"))
        present = sorted(p.relative_to(support).as_posix() for p in (support / folder).rglob("*.conf"))
        if listed != present:
            odd = sorted(set(listed) ^ set(present))
            raise SourceError(f"{folder}: files differ from the manifest: {odd[:5]}")
        if len(listed) != expected:
            raise SourceError(f"{folder}: expected {expected} lists, found {len(listed)}")
        for locator in listed:
            data = read_pinned(support / locator, manifest, ("Support", locator))
            found.append((f"{code}:{locator[len(folder) + 1:-len('.conf')]}", code, locator, data))
    return sorted(found)


# ---------------------------------------------------------------- parsing

def parse_conf(data):
    """Read one list file. Every non-blank line is classified or reported in 'issues'."""
    parsed = {"encoding": "utf-8", "newline": "crlf" if b"\r\n" in data else "lf",
              "title": None, "headers": [], "startDate": None, "endDate": None,
              "whitelist": False, "region": None, "genesysDirectives": 0, "typeRules": 0,
              "rows": [], "issues": []}
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        parsed["encoding"] = None
        parsed["issues"].append({"line": None, "reason": "undecodable"})
        return parsed
    if text.startswith("\ufeff"):
        parsed["encoding"] = "utf-8-bom"
        text = text[1:]
    section = None

    def issue(number, reason):
        parsed["issues"].append({"line": number, "reason": reason})

    for number, line in enumerate(text.split("\n"), 1):
        line = line.rstrip("\r")
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("!"):
            if parsed["title"] is None:
                parsed["title"] = stripped[1:]
            else:
                issue(number, "second-title")
        elif stripped.startswith("#"):
            label = SECTIONS.get(stripped.lower())
            if label:
                section = label
            else:
                parsed["headers"].append(stripped[1:].strip())
        elif stripped.startswith(("--StartDate ", "--EndDate ")):
            name, value = stripped.split(None, 1)
            field = "startDate" if name == "--StartDate" else "endDate"
            if parsed[field] is not None:
                issue(number, f"second-{field}")
            parsed[field] = value
        elif stripped == "$whitelist":
            parsed["whitelist"] = True
        elif stripped.startswith("$setregion "):
            parsed["region"] = stripped.split()[1].upper()
        elif stripped.startswith(("$setgenesyspoints ", "$setmaxgenesyspoints ")):
            parsed["genesysDirectives"] += 1
        elif TYPE_RULE.match(stripped):
            parsed["typeRules"] += 1
        else:
            match = ROW.match(line)
            if not match:
                issue(number, "malformed-line")
                continue
            value = int(match.group(2))
            if not 0 <= value <= 6:
                issue(number, "value-out-of-range")
            if section in SECTION_VALUE and value != SECTION_VALUE[section]:
                issue(number, "value-contradicts-section")
            parsed["rows"].append({"line": number, "section": section,
                                   "code": match.group(1), "value": value})
    if parsed["title"] is None:
        issue(None, "no-title")
    return parsed


def candidates(identity, parsed):
    """Parsed rows with canonical identity and conflict reasons. Nothing is collapsed."""
    group = any(row["value"] >= 4 for row in parsed["rows"])
    mode = "whitelist" if parsed["whitelist"] else "group" if group else "ordinary"
    rows = []
    for row in parsed["rows"]:
        canonical, match = resolve(identity, row["code"])
        rows.append(dict(row, mode=mode, canonicalId=canonical, match=match,
                         conflict=None if canonical else f"unresolved-{match}"))
    by_card, by_code = {}, {}
    for row in rows:
        if row["canonicalId"]:
            by_card.setdefault(row["canonicalId"], []).append(row)
        by_code.setdefault(row["code"], []).append(row)
    for same in by_code.values():
        if len(same) > 1:
            for row in same:
                row["conflict"] = row["conflict"] or "duplicate-code"
    for same in by_card.values():
        if len({row["value"] for row in same}) > 1:
            for row in same:
                row["conflict"] = "contradictory-values"
    for row in rows:
        if not row["conflict"] and row["section"] in SECTION_VALUE and row["value"] != SECTION_VALUE[row["section"]]:
            row["conflict"] = "value-contradicts-section"
    return rows


def restriction_map(rows):
    """canonical id -> 0/1/2. Unresolved and contradictory rows give no limit."""
    return {row["canonicalId"]: row["value"] for row in rows
            if row["canonicalId"] and row["value"] in (0, 1, 2) and row["conflict"] != "contradictory-values"}


# ---------------------------------------------------------------- metadata

def _title_date(title):
    match = re.search(r"(\d{4})-(\d\d)-(\d\d)", title or "")
    if match:
        return match.group(0)
    match = re.search(r"(?<!\d)(\d\d)\.(\d\d)\.(\d{4})(?!\d)", title or "")
    return f"{match.group(3)}-{match.group(2)}-{match.group(1)}" if match else None


def describe(source_id, collection, parsed):
    """Metadata a source states about itself; every absent value carries a reason."""
    title = parsed["title"] or ""
    stated = _title_date(title)
    meta = dict.fromkeys(("region", "family", "format", "variant", "period", "effectiveDate",
                          "archiveDate", "startDate", "endDate", "cutoff"))
    why, notes = {}, []
    meta["startDate"], meta["endDate"] = parsed["startDate"], parsed["endDate"]
    values = {row["value"] for row in parsed["rows"]}
    named_family = None
    if collection == "du":
        named_family = next((name for pattern, name in DU_TITLE_FAMILIES if re.search(pattern, title)), None)
    if parsed["genesysDirectives"]:
        family = "genesys"
    elif named_family and named_family != "traditional":
        family = named_family
    elif parsed["typeRules"]:
        family = "era-restricted"
    elif values & {4, 5, 6}:
        family = "duel-links"
    else:
        family = named_family or "advanced"
    meta["family"] = family

    if collection == "ygopro":
        query = next((h for h in parsed["headers"] if "getBanList.php" in h), "")
        found = re.search(r"list=([A-Za-z]+)&date=(\d{4}-\d\d-\d\d)", query)
        if not found:
            raise SourceError(f"{source_id}: no banlist query header")
        listing, queried = found.groups()
        meta["region"] = "OCG" if listing == "OCG" else "TCG"
        if listing in ("Goat", "Edison"):
            meta["format"] = listing
        if listing == "Goat":
            meta["archiveDate"] = queried
            why["effectiveDate"] = "title and query carry an archive label, not the list effective date"
        else:
            meta["effectiveDate"] = queried
            if stated != queried:
                notes.append("title date disagrees with the query date")
        if source_id in CORRECTIONS:
            meta["variant"] = "corrected"
        elif source_id in CORRECTIONS.values():
            meta["variant"] = "uncorrected"
    elif collection == "ygoprog":
        meta["region"] = "TCG"
        event = re.match(r"^\[([^\]]+)\]", title)
        meta["cutoff"] = parsed["endDate"]
        if event:
            meta["format"] = event.group(1)
            why["effectiveDate"] = "event title carries the card-pool date, not a list effective date"
        else:
            meta["effectiveDate"] = stated
        if parsed["startDate"] == "1970-01-01":
            notes.append("StartDate 1970-01-01 is a sentinel")
    else:
        meta["region"] = parsed["region"]
        named = re.search(r"\b(TCG|OCG)\b", title.replace("_", " "))
        if not meta["region"] and (named or "OCG" in title):
            meta["region"] = named.group(1) if named else "OCG"
        meta["effectiveDate"] = stated
        month = re.match(r"^(\d{4})\.(\d\d) ", title)
        if month:
            meta["period"] = f"{month.group(1)}-{month.group(2)}"
        variant = re.search(r"\(#(\d+)\)$", title)
        meta["variant"] = f"#{variant.group(1)}" if variant else None
        name = re.sub(r"\s*(\(#\d+\)|\d\d\.\d\d\.\d{4}|\d{4}\.\d\d|- TCG)\s*", " ", title).strip()
        meta["format"] = name or None
    basis = meta["effectiveDate"] or meta["cutoff"] or meta["archiveDate"]
    meta["period"] = meta["period"] or (basis[:7] if basis else None)
    for field, value in meta.items():
        if value is None:
            why.setdefault(field, "not stated by the source")
    return meta, why, notes


# ---------------------------------------------------------------- catalog

def load_catalog(support, manifest, identity):
    data = read_pinned(support / CATALOGS[2], manifest, ("Support", CATALOGS[2]))
    read_pinned(support / CATALOGS[1], manifest, ("Support", CATALOGS[1]))
    document = json.loads(data.decode("utf-8"), object_pairs_hook=_no_duplicate_keys)
    pools = {}
    for key, card in identity["cards"].items():
        for format_id in card["poolFormats"]:
            pools.setdefault(format_id, set()).add(key)
    contexts = {}
    for entry in document["formats"]:
        list_id = entry["banlistId"]
        record = document["banlists"].get(list_id)
        if record is None or record["region"] != entry["region"] or list_id in contexts:
            raise SourceError(f"{entry['id']}: broken or shared list link {list_id}")
        contexts[list_id] = {
            "listId": list_id, "formatId": entry["id"], "formatName": entry["name"],
            "region": record["region"], "effectiveDate": record["effectiveDate"],
            "poolCutoff": entry["poolCutoff"], "review": record["review"],
            "copyLimits": {str(k): v for k, v in record["copyLimits"].items()},
            "pool": pools.get(entry["id"], set()),
            "family": "traditional" if entry["id"].endswith("-traditional") else "advanced",
        }
    if len(contexts) != len(document["banlists"]):
        raise SourceError("a catalog list has no linked format")
    return contexts, document


# ---------------------------------------------------------------- comparison

def compare(context, limits):
    catalog, pool = context["copyLimits"], context["pool"]
    inside = {k: v for k, v in limits.items() if k in pool}
    return {
        "missing": sorted((k for k in catalog if k not in inside), key=int),
        "extra": sorted(([k, inside[k]] for k in inside if k not in catalog), key=lambda r: int(r[0])),
        "changed": sorted(([k, catalog[k], inside[k]] for k in catalog
                           if k in inside and inside[k] != catalog[k]), key=lambda r: int(r[0])),
        "outside": sorted((k for k in limits if k not in pool), key=int),
    }


def is_exact(difference):
    return not (difference["missing"] or difference["extra"] or difference["changed"])


def is_explained(difference, review):
    """True when every disagreement is one the catalog review records and resolved."""
    known = review.get("differences") or {}
    only_selected = {str(k) for k in known.get("onlyInSelected", [])}
    only_comparison = {str(k) for k in known.get("onlyInComparison", [])}
    different = {str(row["cardId"]) for row in known.get("differentLimits", [])}
    return (set(difference["missing"]) <= only_selected
            and {row[0] for row in difference["extra"]} <= only_comparison
            and {row[0] for row in difference["changed"]} <= different)


def usable(source):
    return (source["meta"]["family"] in ("advanced", "traditional")
            and not source["parsed"]["issues"] and bool(source["limits"]))


def applicable(context, sources):
    """{source id: basis} for the local lists that speak to one catalog context."""
    month = context["effectiveDate"][:7]
    eligible = {sid: s for sid, s in sources.items()
                if usable(s) and s["meta"]["family"] == context["family"]
                and s["meta"]["region"] in (context["region"], None)}
    found = {}
    for sid, source in eligible.items():
        meta = source["meta"]
        if DU_FORMAT_NAMES.get(sid) == context["formatId"]:
            found[sid] = "format-name"
        elif (meta["format"] or "").lower() == context["formatName"].lower() and source["collection"] != "du" \
                and context["region"] == "TCG":
            found[sid] = "event-name"
        elif meta["effectiveDate"] and meta["effectiveDate"][:7] == month:
            found[sid] = "same-month"
    for collection in COLLECTIONS:
        if any(eligible[sid]["collection"] == collection for sid in found):
            continue
        earlier = [(s["meta"]["effectiveDate"], sid) for sid, s in eligible.items()
                   if s["collection"] == collection and s["meta"]["effectiveDate"]
                   and s["meta"]["effectiveDate"] <= context["effectiveDate"]]
        if earlier:
            sid = max(earlier)[1]
            if is_exact(compare(context, eligible[sid]["limits"])):
                found[sid] = "in-force"
    for sid, source in eligible.items():
        # An undated list with no known format can only be tied by content, which is weak evidence.
        if sid not in found and source["collection"] == "du" and not source["meta"]["effectiveDate"] \
                and sid not in DU_FORMAT_NAMES and is_exact(compare(context, source["limits"])):
            found[sid] = "content-only"
    return found


def list_window_end(context, sources, as_of):
    """When the next dated list in this region took effect, or asOf.

    Only the dated archive series count: catalog list dates are month labels, not list changes.
    """
    dates = {s["meta"]["effectiveDate"] for s in sources.values()
             if s["collection"] != "du" and s["meta"]["region"] == context["region"]}
    later = sorted(d for d in dates if d and d > context["effectiveDate"])
    return later[0] if later else as_of


def verified_free(context, contexts):
    """Cards a catalog review verified at three copies for this region and effective date."""
    found = {}
    for other in contexts.values():
        if (other["region"], other["effectiveDate"]) != (context["region"], context["effectiveDate"]):
            continue
        history = other["review"].get("historicalVerification", {})
        if history.get("verifiedCopyLimit") == 3:
            for card in history.get("verifiedCardIds", []):
                found[str(card)] = history["source"]
    return found


def reconcile(context, contexts, sources, identity):
    list_id = context["listId"]
    review = context["review"]
    reviewed = review["status"] in REVIEWED_AUTHORITY
    matched = applicable(context, sources)
    checks = {}
    for sid, basis in matched.items():
        checks[sid] = dict(compare(context, sources[sid]["limits"]), basis=basis)

    exact = [sid for sid, c in checks.items() if is_exact(c) and c["basis"] != "content-only"]
    order = sorted(exact, key=lambda sid: (
        PRIORITY["correction" if sid in CORRECTIONS else sources[sid]["collection"]],
        checks[sid]["basis"] == "in-force", sid))
    selected = order[0] if order else None

    flagged = {str(k) for k in review.get("sourceRowsOutsidePool", [])}
    window_end = list_window_end(context, sources, identity["asOf"])
    superseded = {CORRECTIONS[s] for s in CORRECTIONS if s in checks}
    claims = {}
    for sid, check in checks.items():
        if sid in superseded or check["basis"] == "content-only":
            continue
        for card in check["outside"]:
            claims.setdefault(card, {})[sid] = sources[sid]["limits"][card]

    free = verified_free(context, contexts)
    recovered, disputed, rejected = [], [], []
    for card in sorted(set(claims) | flagged, key=int):
        by_source = claims.get(card, {})
        values = set(by_source.values())
        release = identity["cards"][card].get("releaseDates", {}).get(context["region"].lower())
        record = {"cardId": card, "release": release, "sources": dict(sorted(by_source.items()))}
        external = EXTERNAL_ROWS.get((list_id, card))
        if card in flagged and len(values) == 1:
            recovered.append(dict(record, value=values.pop(), basis="catalog-flag-and-local-source"))
        elif card in flagged and not values and external:
            recovered.append(dict(record, value=external["value"], basis="external-cited",
                                  evidence=external["evidence"]))
        elif card in flagged:
            disputed.append(dict(record, reason="flagged row without one agreed local value"))
        elif card in free:
            rejected.append(dict(record, reason="publisher history verifies three copies", evidence=free[card]))
        elif release and release > window_end:
            rejected.append(dict(record, reason=f"first released after this list was replaced ({window_end})"))
        else:
            listed_free = sorted(sid for sid in matched if card in sources[sid]["free"])
            disputed.append(dict(record, listedAtThreeBy=listed_free,
                                 reason="outside the pool and absent from the reviewed list"))

    consistent = any(not c["extra"] and not c["changed"] or is_explained(c, review)
                     for c in checks.values())
    coverage = "complete" if exact or (reviewed and (consistent or not checks)) else "partial"
    if coverage == "partial":
        status, reason = "provisional", "no supplied list agrees with the whole catalog list"
    elif disputed:
        status, reason = "provisional", f"{len(disputed)} outside-pool row(s) in dispute"
    else:
        status = "supported"
        reason = "publisher or correction evidence" if reviewed else "matching supplied list"
    return {
        "listId": list_id, "formatId": context["formatId"], "region": context["region"],
        "effectiveDate": context["effectiveDate"], "windowEnd": window_end,
        "poolCutoff": context["poolCutoff"], "catalogStatus": review["status"],
        "catalogRows": len(context["copyLimits"]), "flaggedOutsidePool": sorted(flagged, key=int),
        "sources": {sid: {"basis": c["basis"], "exact": is_exact(c), "missing": c["missing"],
                          "extra": c["extra"], "changed": c["changed"], "outsidePool": len(c["outside"])}
                    for sid, c in sorted(checks.items())},
        "selectedSource": selected, "localScan": bool(checks),
        "verifiedFree": sorted(free, key=int),
        "corroboratingCollections": sorted({sources[sid]["collection"] for sid in exact}),
        "recovered": recovered, "disputed": disputed, "rejected": rejected,
        "proposedCoverage": coverage, "proposedListStatus": status, "statusReason": reason,
    }


def dispositions(comparisons, contexts, sources):
    """One proposed disposition for every supplied file."""
    uses = {sid: [] for sid in sources}
    for record in comparisons:
        for sid, check in record["sources"].items():
            uses[sid].append((record, check))
    result = {}
    for sid, source in sources.items():
        family = source["meta"]["family"]
        found = uses[sid]
        entry = {"disposition": None, "rationale": None, "predecessors": [], "successors": [],
                 "lists": sorted(record["listId"] for record, _ in found)}
        replacement = next((new for new, old in CORRECTIONS.items() if old == sid), None)
        tied = [(r, c) for r, c in found if c["basis"] != "content-only"]
        selected = [r["listId"] for r, _ in found if r["selectedSource"] == sid]
        if family in UNSUPPORTED:
            entry.update(disposition="unsupported", rationale=UNSUPPORTED[family])
        elif source["parsed"]["issues"]:
            entry.update(disposition="disputed", rationale="the file has unreadable or contradictory lines")
        elif family == "blank" or not source["limits"]:
            entry.update(disposition="unrelated", rationale="no per-card restrictions")
        elif replacement:
            entry.update(disposition="superseded", successors=[replacement],
                         rationale="a documented correction adds rows this file lacks")
        elif not found:
            entry.update(disposition="unrelated",
                         rationale="no supplied format uses a list from this period; linkage unresolved")
        elif not tied:
            entry.update(disposition="unrelated",
                         rationale="same limits as a catalog list, but the file states nothing that ties it there")
        elif selected:
            entry.update(disposition="selected", rationale="reviewed local version for " + ", ".join(sorted(selected)))
            if sid in CORRECTIONS:
                entry["predecessors"] = [CORRECTIONS[sid]]
        elif any(check["exact"] for _, check in tied):
            entry.update(disposition="corroborating",
                         rationale="matches the catalog list inside its pool")
        elif all(record["catalogStatus"] in REVIEWED_AUTHORITY for record, _ in tied):
            winners = sorted({record["selectedSource"] or f"catalog:{record['listId']}" for record, _ in tied})
            entry.update(disposition="superseded", successors=winners,
                         rationale="differs from a list backed by publisher or correction evidence")
        else:
            entry.update(disposition="disputed", rationale="differs from the catalog list with no deciding evidence")
        result[sid] = entry
    return result


# ---------------------------------------------------------------- pools and anchors

def raw_pool(pools_dir, manifest, name):
    data = read_pinned(pools_dir / name, manifest, ("Repo", f"format-card-pools/{name}"))
    document = json.loads(data.decode("utf-8"), object_pairs_hook=_no_duplicate_keys)
    rows = {}
    for card in document["data"]:
        key = _positive_int(card["id"], "snapshot id")
        if key in rows:
            raise SourceError(f"{name}: id {key} appears twice")
        rows[key] = card["name"]
    return rows


def pool_differences(contexts, identity, sources, document, pools_dir, packet, manifest):
    with open(packet / "Pool-differences.tsv", newline="", encoding="utf-8") as handle:
        supplied = list(csv.DictReader(handle, delimiter="\t"))
    ineligible = set(document.get("tournamentIneligibleCards", {}).get("cards", {}))
    records, summary = [], []
    by_format = {c["formatId"]: c for c in contexts.values()}
    for format_id, name in ANCHORS.items():
        context = by_format[format_id]
        raw = raw_pool(pools_dir, manifest, name)
        catalog = context["pool"]
        raw_only = set(raw) - catalog
        catalog_only = catalog - set(raw)
        for side, ids in (("Standalone snapshot", raw_only), ("Expanded pool", catalog_only)):
            listed = {str(int(r["Passcode"])) for r in supplied
                      if r["Format ID"] == format_id and r["Appears only in"] == side}
            if listed != ids:
                raise SourceError(f"{format_id}: {side} differences do not reproduce the supplied table")
        pairs = {}
        for code in raw_only:
            canonical, match = resolve(identity, code)
            if match == "alias" and canonical in catalog_only \
                    and identity["cards"][canonical]["name"] == raw[code]:
                pairs[code] = canonical
                pairs[canonical] = code
        whitelisted = {}
        for sid, source in sources.items():
            meta = source["meta"]
            if source["collection"] == "ygoprog" and (meta["format"] or "").lower() == context["formatName"].lower() \
                    and context["region"] == "TCG":
                whitelisted[sid] = {row["canonicalId"] for row in source["rows"]}
        region = context["region"].lower()
        for code in sorted(raw_only | catalog_only, key=int):
            side = "raw" if code in raw_only else "catalog"
            canonical, match = resolve(identity, code)
            card = identity["cards"].get(canonical) if canonical else None
            release = card.get("releaseDates", {}).get(region) if card else None
            kind = card["type"] if card else None
            listed = {sid: canonical in cards for sid, cards in sorted(whitelisted.items())}
            if code in pairs:
                finding, proposal = "alias-pair", "same card under another artwork code"
            elif card is None:
                finding, proposal = "unknown-code", "unresolved"
            elif side == "raw" and canonical in catalog:
                finding, proposal = "alias-of-included-card", "same card under another artwork code"
            elif kind == "Token" and side == "raw":
                # The snapshot and the catalog's category rule disagree: unknown until reviewed.
                finding, proposal = "category-token", "unresolved"
            elif kind == "Skill Card":
                finding, proposal = "category-skill", "exclude"
            elif canonical in ineligible:
                finding, proposal = "tournament-ineligible", "exclude"
            elif release is None:
                finding, proposal = "no-regional-release", "exclude" if side == "raw" else "unresolved"
            elif context["poolCutoff"] and release > context["poolCutoff"]:
                finding, proposal = "released-after-cutoff", "exclude" if side == "raw" else "unresolved"
            elif side == "catalog" and all(listed.values()):
                finding = "released-by-cutoff"
                proposal = "keep the catalog inclusion; snapshot omits it"
            else:
                finding = "released-by-cutoff" if side == "catalog" else "raw-only-released-by-cutoff"
                proposal = "unresolved"
            records.append({
                "formatId": format_id, "side": side, "code": code, "canonicalId": canonical, "match": match,
                "pairedCode": pairs.get(code), "category": kind, "release": release,
                "releaseSource": card.get("releaseDateSources", {}).get(region) if card else None,
                "poolCutoff": context["poolCutoff"],
                "whitelists": listed,
                "finding": finding, "proposal": proposal,
            })
        summary.append({"formatId": format_id, "raw": len(raw), "pool": len(catalog),
                        "rawOnly": len(raw_only), "catalogOnly": len(catalog_only),
                        "aliasPairs": sum(1 for c in raw_only if c in pairs),
                        "rawUnpaired": sum(1 for c in raw_only if c not in pairs),
                        "catalogUnpaired": sum(1 for c in catalog_only if c not in pairs)})
    if len(records) != len(supplied):
        raise SourceError("pool difference count does not match the supplied table")
    return records, summary


def anchor_records(contexts, sources, comparisons, summary):
    by_list = {record["listId"]: record for record in comparisons}
    records = []
    for format_id in ANCHORS:
        context = next(c for c in contexts.values() if c["formatId"] == format_id)
        record = by_list[context["listId"]]
        files = {}
        for sid, check in record["sources"].items():
            source = sources[sid]
            item = {"sha256": source["sha256"], "rows": len(source["limits"]), "basis": check["basis"],
                    "exact": check["exact"], "missing": check["missing"], "extra": check["extra"],
                    "changed": check["changed"], "outsidePool": check["outsidePool"],
                    "meta": source["meta"]}
            if source["parsed"]["whitelist"]:
                listed = {row["canonicalId"] for row in source["rows"] if row["canonicalId"]}
                item["whitelist"] = {
                    "cards": len(listed),
                    "outsideCatalogPool": sorted(listed - context["pool"], key=int),
                    "catalogPoolNotListed": sorted(context["pool"] - listed, key=int),
                }
            files[sid] = item
        limits = list(context["copyLimits"].values())
        records.append({
            "formatId": format_id, "listId": context["listId"],
            "effectiveDate": context["effectiveDate"], "poolCutoff": context["poolCutoff"],
            "catalog": {"status": context["review"]["status"], "restrictions": len(limits),
                        "forbidden": limits.count(0), "limited": limits.count(1),
                        "semiLimited": limits.count(2)},
            "pool": next(s for s in summary if s["formatId"] == format_id),
            "files": files,
        })
    return records


# ---------------------------------------------------------------- build

def build(support, packet, pools_dir, all_rows=False):
    """All ledgers as {filename: list of records}."""
    support, packet, pools_dir = Path(support), Path(packet), Path(pools_dir)
    manifest = load_manifest(packet)
    read_pinned(support / CATALOGS[0], manifest, ("Support", CATALOGS[0]))
    identity = load_identity(support / CATALOGS[0])
    contexts, document = load_catalog(support, manifest, identity)

    sources = {}
    for sid, collection, locator, data in discover_sources(support, manifest):
        parsed = parse_conf(data)
        meta, why, notes = describe(sid, collection, parsed)
        rows = candidates(identity, parsed)
        sources[sid] = {"collection": collection, "locator": locator, "sha256": sha256_bytes(data),
                        "bytes": len(data), "parsed": parsed, "meta": meta, "why": why, "notes": notes,
                        "rows": rows, "limits": restriction_map(rows),
                        "free": {r["canonicalId"] for r in rows if r["value"] == 3 and not r["conflict"]}}

    backups = read_pinned(support / BACKUP_DOCUMENT, manifest, ("Support", BACKUP_DOCUMENT)).decode("utf-8")
    for _, link in BACKUPS:
        if link not in backups:
            raise SourceError(f"backup reference {link} is no longer in {BACKUP_DOCUMENT}")
    comparisons = [reconcile(contexts[key], contexts, sources, identity) for key in sorted(contexts)]
    proposed = dispositions(comparisons, contexts, sources)
    differences, summary = pool_differences(contexts, identity, sources, document, pools_dir, packet, manifest)

    inventory, rows = [], []
    for sid, source in sorted(sources.items()):
        parsed, kept, plain = source["parsed"], [], []
        for row in source["rows"]:
            unremarkable = row["value"] == 3 and row["mode"] == "whitelist" and not row["conflict"]
            (plain if unremarkable and not all_rows else kept).append(row)
        counts = {"rows": len(source["rows"]), "emitted": len(kept), "values": {},
                  "unresolved": sum(1 for r in source["rows"] if not r["canonicalId"]),
                  "conflicts": sum(1 for r in source["rows"] if r["conflict"])}
        for row in source["rows"]:
            counts["values"][str(row["value"])] = counts["values"].get(str(row["value"]), 0) + 1
        query = next((h for h in parsed["headers"] if h.startswith(ORIGINS["ygopro"] + "?")), None)
        record = dict(source["meta"], sourceId=sid, collection=source["collection"],
                      origin=ORIGINS[source["collection"]], knownLink=query,
                      locator=source["locator"], sha256=source["sha256"], bytes=source["bytes"],
                      encoding=parsed["encoding"], title=parsed["title"],
                      ruleMode="genesys" if parsed["genesysDirectives"]
                      else "type-restricted" if parsed["typeRules"]
                      else "whitelist" if parsed["whitelist"]
                      else "group" if any(r["value"] >= 4 for r in source["rows"]) else "ordinary",
                      unknown=source["why"], notes=source["notes"], issues=parsed["issues"],
                      counts=counts, **proposed[sid])
        if plain:
            omitted = "".join(f"{r['line']} {r['code']}\n" for r in plain)
            record["omittedWhitelistRows"] = {"count": len(plain),
                                              "sha256": sha256_bytes(omitted.encode("ascii"))}
        inventory.append(record)
        for row in kept:
            rows.append(dict(row, sourceId=sid, sha256=source["sha256"]))

    return {
        "inventory.jsonl": inventory,
        "rows.jsonl": rows,
        "comparisons.jsonl": comparisons,
        "anchors.jsonl": anchor_records(contexts, sources, comparisons, summary),
        "pool-differences.jsonl": differences,
        "references.jsonl": [{"formatId": format_id, "url": url, "role": "backup-only", "fetched": False}
                             for format_id, url in BACKUPS],
    }


def encode(records):
    return "".join(json.dumps(r, ensure_ascii=False, sort_keys=True, separators=(",", ":")) + "\n"
                   for r in records).encode("utf-8")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--support", required=True, help="folder holding the catalogs and list collections")
    parser.add_argument("--packet", required=True, help="planning-replies packet with the manifest and tables")
    parser.add_argument("--pools", required=True, help="folder holding the three raw pool snapshots")
    parser.add_argument("--out", default=str(DEFAULT_OUT))
    parser.add_argument("--all-rows", action="store_true", help="also emit unremarkable whitelist rows")
    parser.add_argument("--check", action="store_true", help="compare with --out instead of writing")
    args = parser.parse_args(argv)
    try:
        ledgers = build(args.support, args.packet, args.pools, args.all_rows)
    except (SourceError, KeyError, ValueError, OSError) as error:
        print(f"sources: {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    out = Path(args.out)
    stale = []
    if not args.check:
        out.mkdir(parents=True, exist_ok=True)
    for name, records in ledgers.items():
        data = encode(records)
        target = out / name
        if args.check:
            if not target.is_file() or target.read_bytes() != data:
                stale.append(name)
        else:
            partial = target.with_name(name + ".partial")
            partial.write_bytes(data)
            partial.replace(target)
        print(f"{sha256_bytes(data)}  {len(records):>7}  {name}")
    if stale:
        print(f"sources: stale or missing: {', '.join(stale)}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
