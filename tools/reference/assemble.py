#!/usr/bin/env python3
"""Assemble the reviewed ProxyForge reference snapshot (C02 v1 revision 2).

Reads only pinned, reviewed inputs and writes one deterministic manifest/index pair:

    python3 -B tools/reference/assemble.py \
        --support "../../new requirements implementation support" \
        --packet  "<fork>/Req & prompt docs/planning-replies/2026-12-15" \
        --pools   "<fork>/format-card-pools" \
        --history reference-history --out "$(mktemp -d)" [--stage installed|anchors] [--report FILE]

review.json (under <history>/decisions/) pins the schema, dataset version, milestone, every input and ledger digest,
the covered sources and contexts, the reviewed Token type/frame pairs and the sign-off. Assembly stops before writing
anything on a missing, extra, stale, unreviewed, duplicate or orphan input or decision. A raw source line never
overrides a decision. There is no network access, provider call or refresh here (GH-13 stays deferred).

Owned by P11 (Opus). Source parsing lives in tools/reference/sources.py (P11 Sonnet).
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import importlib.util
import json
import os
import re
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCHEMA_PATH = HERE / "schema.json"
CONTRACT, VERSION, DATASET_ID, INDEX_SCHEMA = "C02", 1, "pf-reference", 1
CATALOG_FILES = ("yugioh-cards.json", "yugioh-formats.json", "yugioh-formats-and-banlists.json")
ID_RE = re.compile(r"^[1-9][0-9]{0,9}$")
DAY_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
REGION_KEY = {"TCG": "tcg", "OCG": "ocg"}


class AssemblyError(Exception):
    """Any reason to stop before output."""


def die(msg: str) -> None:
    raise AssemblyError(msg)


# ----------------------------------------------------------------------------------------------
# Strict input reading


def _no_duplicates(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            die(f"duplicate key {k!r}")
        out[k] = v
    return out


def load_json_bytes(data: bytes, what: str):
    if data.startswith(b"\xef\xbb\xbf"):
        die(f"{what}: byte order mark")
    try:
        return json.loads(data.decode("utf-8"), object_pairs_hook=_no_duplicates)
    except AssemblyError as e:
        die(f"{what}: {e}")
    except (UnicodeDecodeError, ValueError) as e:
        die(f"{what}: invalid JSON ({e})")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def canonical_dumps(obj) -> bytes:
    return (json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8")


def is_day(value) -> bool:
    if not isinstance(value, str) or not DAY_RE.match(value):
        return False
    try:
        _dt.date.fromisoformat(value)
    except ValueError:
        return False
    return True


def read_jsonl(data: bytes, what: str):
    if not data:
        return []
    if not data.endswith(b"\n"):
        die(f"{what}: last record lacks a newline")
    records = []
    for n, line in enumerate(data.split(b"\n")[:-1], 1):
        if not line.strip():
            die(f"{what}:{n}: blank line")
        rec = load_json_bytes(line, f"{what}:{n}")
        if line + b"\n" != canonical_dumps(rec):
            die(f"{what}:{n}: not in canonical form (sorted keys, compact separators)")
        records.append(rec)
    return records


# ----------------------------------------------------------------------------------------------
# Minimal JSON Schema subset (the keywords schema.json uses)


class Schema:
    def __init__(self, doc):
        self.doc = doc

    def _ref(self, ref):
        node = self.doc
        for part in ref.lstrip("#/").split("/"):
            node = node[part]
        return node

    def check(self, value, schema, where):
        if isinstance(schema, str):
            schema = self._ref(schema)
        if "$ref" in schema:
            self.check(value, schema["$ref"], where)
        if "anyOf" in schema:
            errors = []
            for alt in schema["anyOf"]:
                try:
                    self.check(value, alt, where)
                    break
                except AssemblyError as e:
                    errors.append(str(e))
            else:
                die(f"{where}: no alternative matched ({'; '.join(errors)})")
        if "type" in schema:
            types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
            if not any(self._is(value, t) for t in types):
                die(f"{where}: expected {types}, got {type(value).__name__}")
        if "const" in schema and value != schema["const"]:
            die(f"{where}: expected {schema['const']!r}")
        if "enum" in schema and value not in schema["enum"]:
            die(f"{where}: {value!r} not in {schema['enum']}")
        if isinstance(value, str):
            if "pattern" in schema and not re.search(schema["pattern"], value):
                die(f"{where}: {value!r} does not match {schema['pattern']}")
            if len(value) < schema.get("minLength", 0):
                die(f"{where}: too short")
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            if "minimum" in schema and value < schema["minimum"]:
                die(f"{where}: below minimum")
            if "maximum" in schema and value > schema["maximum"]:
                die(f"{where}: above maximum")
        if isinstance(value, list):
            if len(value) < schema.get("minItems", 0) or len(value) > schema.get("maxItems", len(value)):
                die(f"{where}: wrong number of items")
            if "items" in schema:
                for i, item in enumerate(value):
                    self.check(item, schema["items"], f"{where}[{i}]")
        if isinstance(value, dict):
            for key in schema.get("required", []):
                if key not in value:
                    die(f"{where}: missing {key}")
            props = schema.get("properties", {})
            extra = schema.get("additionalProperties", True)
            for key, item in value.items():
                if key in props:
                    self.check(item, props[key], f"{where}.{key}")
                elif extra is False:
                    die(f"{where}: unexpected key {key!r}")
                elif isinstance(extra, dict):
                    self.check(item, extra, f"{where}.{key}")

    @staticmethod
    def _is(value, t):
        return {
            "string": isinstance(value, str),
            "integer": isinstance(value, int) and not isinstance(value, bool),
            "number": isinstance(value, (int, float)) and not isinstance(value, bool),
            "boolean": isinstance(value, bool),
            "null": value is None,
            "array": isinstance(value, list),
            "object": isinstance(value, dict),
        }[t]


# ----------------------------------------------------------------------------------------------
# Catalog: strict identity and diagnostics (B11a)


def id_str(value, what) -> str:
    """Catalog IDs arrive as JSON integers; reject anything else before coercion."""
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        die(f"{what}: invalid ID {value!r}")
    s = str(value)
    if not ID_RE.match(s):
        die(f"{what}: invalid ID {value!r}")
    return s


def build_identity(cards):
    primaries = {}
    for k, card in enumerate(cards):
        cid = id_str(card.get("id"), f"cards[{k}].id")
        if cid in primaries:
            die(f"duplicate primary {cid}")
        primaries[cid] = card
    ids = sorted(primaries, key=int)
    ordinal = {cid: k for k, cid in enumerate(ids)}
    owners = {}
    no_own_image = []
    for cid in ids:
        images = primaries[cid].get("card_images")
        if not isinstance(images, list):
            die(f"card {cid}: card_images missing")
        seen = set()
        for j, image in enumerate(images):
            iid = id_str(image.get("id") if isinstance(image, dict) else None, f"card {cid} image {j}")
            if iid in seen:
                die(f"card {cid}: image {iid} listed twice")
            seen.add(iid)
            owners.setdefault(iid, set()).add(cid)
        if cid not in seen:
            no_own_image.append(ordinal[cid])
    aliases, ambiguous, collisions = [], [], []
    for iid in sorted(owners, key=int):
        own = owners[iid]
        if iid in primaries:
            if own != {iid}:
                collisions.append({"code": iid, "primary": iid, "imageOwners": sorted(own, key=int)})
            continue
        if len(own) == 1:
            aliases.append([iid, ordinal[next(iter(own))]])
        else:
            ambiguous.append(iid)
    return {
        "primaries": primaries, "ids": ids, "ordinal": ordinal, "aliases": aliases, "ambiguous": ambiguous,
        "noOwnImage": no_own_image, "collisions": collisions, "imageCount": len(owners),
    }


def catalog_diagnostics(cards_doc, formats_doc, banlists_doc, identity):
    """Planning B11a diagnostic of the original inputs. Raises on any structural violation."""
    report = {}
    for name, doc in (("cards", cards_doc), ("formats", formats_doc), ("banlists", banlists_doc)):
        if doc.get("schemaVersion") != 1:
            die(f"{name}: schemaVersion {doc.get('schemaVersion')!r}")
        if doc.get("asOf") != cards_doc.get("asOf"):
            die(f"{name}: asOf {doc.get('asOf')!r} differs")
    if cards_doc.get("formatFile") != "yugioh-formats-and-banlists.json":
        die("cards: formatFile reference")
    if formats_doc.get("cardFile") != "yugioh-cards.json" or banlists_doc.get("cardFile") != "yugioh-cards.json":
        die("cardFile reference")
    if formats_doc.get("banlistFile") != "yugioh-formats-and-banlists.json":
        die("formats: banlistFile reference")
    if formats_doc["formats"] != banlists_doc["formats"]:
        die("format arrays differ between yugioh-formats.json and yugioh-formats-and-banlists.json")
    formats = banlists_doc["formats"]
    banlists = banlists_doc["banlists"]
    fids = [f["id"] for f in formats]
    if len(set(fids)) != len(fids):
        die("duplicate format IDs")
    linked = {}
    for f in formats:
        b = banlists.get(f["banlistId"])
        if b is None:
            die(f"format {f['id']}: banlist {f['banlistId']} missing")
        if b["region"] != f["region"]:
            die(f"format {f['id']}: region differs from its banlist")
        if f["banlistId"] in linked:
            die(f"banlist {f['banlistId']} linked twice")
        linked[f["banlistId"]] = f["id"]
        if not (f["poolCutoff"] is None if f["current"] else is_day(f["poolCutoff"])):
            die(f"format {f['id']}: current/poolCutoff mismatch")
    if set(linked) != set(banlists):
        die("banlists without a format link: " + ", ".join(sorted(set(banlists) - set(linked))))
    for key, b in banlists.items():
        if not is_day(b.get("effectiveDate")) or key.split(":", 1)[1] != b["effectiveDate"]:
            die(f"banlist {key}: effectiveDate")
        for cid, limit in b["copyLimits"].items():
            if cid not in identity["primaries"] or limit not in (0, 1, 2):
                die(f"banlist {key}: copyLimits {cid}={limit!r}")
    pools = {fid: set() for fid in fids}
    legal = {fid: set() for fid in fids}
    for cid, card in identity["primaries"].items():
        for field, target in (("poolFormats", pools), ("legalFormats", legal)):
            values = card.get(field)
            if not isinstance(values, list) or len(set(values)) != len(values):
                die(f"card {cid}: {field} duplicates")
            for fid in values:
                if fid not in target:
                    die(f"card {cid}: unknown format {fid} in {field}")
                target[fid].add(cid)
        for region in ("tcg", "ocg"):
            day = card["releaseDates"].get(region)
            if day is not None and not is_day(day):
                die(f"card {cid}: {region} release {day!r}")
            if day is not None and region not in card.get("releaseDateSources", {}):
                die(f"card {cid}: {region} release without a source tag")
    mismatches = []
    for f in formats:
        fid = f["id"]
        zero = {cid for cid, v in banlists[f["banlistId"]]["copyLimits"].items() if v == 0}
        if len(pools[fid]) != f["poolCount"] or len(legal[fid]) != f["legalCount"]:
            mismatches.append(f"{fid}: counts")
        if legal[fid] != pools[fid] - zero:
            mismatches.append(f"{fid}: legal set != pool - zero rows")
        if not set(banlists[f["banlistId"]]["copyLimits"]) <= pools[fid]:
            mismatches.append(f"{fid}: copyLimits outside pool")
    report["formats"] = len(formats)
    report["regions"] = {r: sum(1 for f in formats if f["region"] == r) for r in ("TCG", "OCG")}
    report["recomputedPoolMismatches"] = mismatches
    report["primaries"] = len(identity["ids"])
    report["images"] = identity["imageCount"]
    report["aliases"] = len(identity["aliases"])
    report["ambiguous"] = identity["ambiguous"]
    report["primaryImageCollisions"] = identity["collisions"]
    report["noOwnImage"] = identity["noOwnImage"]
    if mismatches:
        die("catalog diagnostics: " + "; ".join(mismatches))
    return report, pools


def s1_fingerprints(raw):
    """(root, path) -> sha256 from the pinned 307-row Source-fingerprints.tsv; required for every assembly."""
    if raw is None:
        die("review.json does not pin packet:Source-fingerprints.tsv (the S1 source manifest)")
    lines = raw.decode("utf-8").split("\n")
    if lines[0].split("\t") != ["Root", "Path", "Bytes", "SHA-256"]:
        die("Source-fingerprints.tsv: unexpected header")
    out = {}
    for n, line in enumerate(lines[1:], 2):
        if not line:
            continue
        root, path, _size, digest = line.split("\t")
        if (root, path) in out:
            die(f"Source-fingerprints.tsv:{n}: duplicate row")
        out[(root, path)] = digest
    return out


# ----------------------------------------------------------------------------------------------
# Bitsets


def bitset(n: int, ordinals) -> str:
    import base64

    buf = bytearray((n + 7) >> 3)
    for o in ordinals:
        buf[o >> 3] |= 1 << (o & 7)
    return base64.b64encode(bytes(buf)).decode("ascii")


# ----------------------------------------------------------------------------------------------
# Assembly


class Inputs:
    def __init__(self, args):
        self.support = Path(args.support)
        self.packet = Path(args.packet)
        self.pools = Path(args.pools)
        self.history = Path(args.history)

    def path_for(self, key: str) -> Path:
        kind, _, name = key.partition(":")
        root = {"catalog": self.support, "support": self.support, "pools": self.pools, "packet": self.packet}.get(kind)
        if root is None or not name or name.startswith("/") or ".." in Path(name).parts:
            die(f"review inputs: bad key {key!r}")
        return root / name


def assemble(args):
    schema = Schema(load_json_bytes(SCHEMA_PATH.read_bytes(), "schema.json"))
    inp = Inputs(args)
    review_path = inp.history / "decisions" / "review.json"
    if not review_path.is_file():
        die(f"missing {review_path}")
    review_bytes = review_path.read_bytes()
    review = load_json_bytes(review_bytes, "review.json")
    schema.check(review, "#/$defs/review", "review.json")
    if args.stage and args.stage != review["stage"]:
        die(f"--stage {args.stage} but review.json is for stage {review['stage']}")

    # Ledgers: every file under sources/ and decisions/ is pinned, every pinned file exists and matches.
    present = {}
    for sub in ("sources", "decisions"):
        d = inp.history / sub
        if d.is_dir():
            for p in sorted(d.rglob("*")):
                if p.is_file() and p.name != ".DS_Store":
                    rel = p.relative_to(inp.history).as_posix()
                    if rel != "decisions/review.json":
                        present[rel] = p.read_bytes()
    pinned = review["ledgers"]
    ignored = []
    for rel in sorted(set(present) - set(pinned)):
        if rel.startswith("sources/") and not review["covered"]["sources"]:
            ignored.append(rel)  # B11a reads no source ledger; listed in the report, never read
            del present[rel]
            continue
        die(f"unpinned ledger {rel}")
    for rel, digest in sorted(pinned.items()):
        if rel not in present:
            die(f"pinned ledger missing: {rel}")
        if sha256(present[rel]) != digest:
            die(f"stale ledger {rel}: sha256 {sha256(present[rel])} != pinned {digest}")
    # releases.jsonl is the registry that keeps every released datasetVersion immutable; it is required (may be empty).
    for required in ("decisions/formats.jsonl", "decisions/lists.jsonl", "decisions/exceptions.jsonl", "decisions/releases.jsonl"):
        if required not in pinned:
            die(f"review.json does not pin {required}")

    # Inputs: exact bytes.
    data = {}
    for key, digest in sorted(review["inputs"].items()):
        p = inp.path_for(key)
        if not p.is_file():
            die(f"input missing: {key}")
        raw = p.read_bytes()
        if sha256(raw) != digest:
            die(f"input changed: {key}")
        data[key] = raw
    for name in CATALOG_FILES:
        if f"catalog:{name}" not in data:
            die(f"review.json does not pin catalog:{name}")
    fingerprints = s1_fingerprints(data.get("packet:Source-fingerprints.tsv"))
    for key in sorted(data):
        kind, _, name = key.partition(":")
        expected = fingerprints.get(("Support", name) if kind == "catalog" else ("Repo", f"format-card-pools/{name}") if kind == "pools" else None)
        if expected is not None and expected != sha256(data[key]):
            die(f"input {key} differs from the S1 source fingerprint")

    ledgers = {}
    defs = {
        "sources/inventory.jsonl": "#/$defs/inventoryRecord",
        "sources/rows.jsonl": "#/$defs/rowRecord",
        "sources/pool-differences.jsonl": "#/$defs/poolCandidate",
        "sources/comparisons.jsonl": "#/$defs/listComparison",
        "sources/anchors.jsonl": "#/$defs/anchorComparison",
        "sources/references.jsonl": "#/$defs/backupReference",
        "decisions/formats.jsonl": "#/$defs/formatDecision",
        "decisions/exceptions.jsonl": "#/$defs/exceptionDecision",
        "decisions/releases.jsonl": "#/$defs/releaseRecord",
    }
    for rel, raw in sorted(present.items()):
        if not rel.endswith(".jsonl"):
            die(f"unexpected ledger file {rel}")
        recs = read_jsonl(raw, rel)
        for i, rec in enumerate(recs):
            if rel == "decisions/lists.jsonl":
                schema.check(rec, "#/$defs/listDecision" if rec.get("kind") == "list" else "#/$defs/sourceDisposition", f"{rel}:{i + 1}")
            elif rel in defs:
                schema.check(rec, defs[rel], f"{rel}:{i + 1}")
            else:
                die(f"unexpected ledger file {rel}")
        ledgers[rel] = recs

    # Stale source ledgers: they must reproduce exactly from the raw sources.
    source_ledgers = sorted(rel for rel in present if rel.startswith("sources/"))
    if source_ledgers:
        spec = importlib.util.spec_from_file_location("pf_reference_sources", HERE / "sources.py")
        if spec is None or spec.loader is None:
            die("tools/reference/sources.py missing")
        sources = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(sources)
        rebuilt = sources.build(str(inp.support), str(inp.packet), str(inp.pools))
        for rel in source_ledgers:
            value = rebuilt.get(rel.split("/", 1)[1])
            if isinstance(value, list):
                value = sources.encode(value)
            if value != present[rel]:
                die(f"{rel} does not reproduce from the pinned sources (stale or edited ledger)")

    cards_doc = load_json_bytes(data["catalog:yugioh-cards.json"], "yugioh-cards.json")
    formats_doc = load_json_bytes(data["catalog:yugioh-formats.json"], "yugioh-formats.json")
    banlists_doc = load_json_bytes(data["catalog:yugioh-formats-and-banlists.json"], "yugioh-formats-and-banlists.json")
    if cards_doc.get("asOf") != review["asOf"]:
        die(f"review asOf {review['asOf']} != catalog asOf {cards_doc.get('asOf')}")
    identity = build_identity(cards_doc["data"])
    diag, catalog_pools = catalog_diagnostics(cards_doc, formats_doc, banlists_doc, identity)
    ids, ordinal, n = identity["ids"], identity["ordinal"], len(identity["ids"])

    decisions_f = ledgers.get("decisions/formats.jsonl", [])
    decisions_l = ledgers.get("decisions/lists.jsonl", [])
    exceptions = ledgers.get("decisions/exceptions.jsonl", [])
    all_decisions = decisions_f + decisions_l + exceptions
    seen_ids = set()
    for d in all_decisions:
        if d["decisionId"] in seen_ids:
            die(f"duplicate decision {d['decisionId']}")
        seen_ids.add(d["decisionId"])
        if d["milestone"] not in ("B11a", "B11b", "B11c")[: ("B11a", "B11b", "B11c").index(review["milestone"]) + 1]:
            die(f"decision {d['decisionId']} is for a later milestone ({d['milestone']})")
    # Every release assembly needs a complete exceptions audit for its covered scope, empty file or not.
    if review["exceptionsAudit"]["complete"] is not True:
        die("exceptions audit is not complete for the covered scope")

    # One reviewed determination per card and context: a second, contradictory decision is refused, never last-wins.
    pool_kinds = ("alias-pair", "pool-in", "pool-out", "pool-unknown")
    restriction_kinds = ("restriction-set", "restriction-unknown", "restriction-drop")
    claimed = {}
    for x in exceptions:
        kind, ctx = x["kind"], x["contextId"]
        if (ctx is None) != (kind in ("token-set", "identity-quarantine")):
            die(f"{x['decisionId']}: {kind} {'needs' if ctx is None else 'takes no'} context")
        keys = []
        if kind in pool_kinds or kind in restriction_kinds:
            group = "pool" if kind in pool_kinds else "restriction"
            if x["canonicalId"] is not None:
                keys.append((group, ctx, "card", x["canonicalId"]))
            if x["rawCode"] is not None:
                keys.append((group, ctx, "raw", x["rawCode"].lstrip("0")))
        elif kind == "identity-quarantine":
            for c in x["cited"]:
                keys.append(("quarantine", c["sourceId"], c.get("line"), (x["rawCode"] or "").lstrip("0")))
        for key in keys:
            if key in claimed:
                die(f"{x['decisionId']} contradicts or repeats {claimed[key]} ({key[0]} decision for {key[3]} in {key[1]})")
            claimed[key] = x["decisionId"]

    # Join closure for cited sources. Every inventoried file must match the S1 source manifest.
    inventory = {r["sourceId"]: r for r in ledgers.get("sources/inventory.jsonl", [])}
    if len(inventory) != len(ledgers.get("sources/inventory.jsonl", [])):
        die("inventory lists a source twice")
    for sid, rec in inventory.items():
        if fingerprints.get(("Support", rec["locator"])) != rec["sha256"]:
            die(f"inventory {sid}: sha256 differs from the S1 source fingerprint for {rec['locator']}")
    if inventory and len(inventory) != sum(1 for root, path in fingerprints if root == "Support" and path.endswith(".conf")):
        die("inventory does not cover every .conf file in the S1 source manifest")
    rows_by_source = {}
    for r in ledgers.get("sources/rows.jsonl", []):
        if r["sourceId"] not in inventory:
            die(f"row for unknown source {r['sourceId']}")
        if r["sha256"] != inventory[r["sourceId"]]["sha256"]:
            die(f"row digest differs from inventory for {r['sourceId']}")
        rows_by_source.setdefault(r["sourceId"], []).append(r)

    def cited_ok(source_id):
        kind = source_id.split(":", 1)[0]
        if kind in ("catalog", "support", "pools", "packet"):
            return source_id in review["inputs"]
        return source_id in inventory

    for d in all_decisions:
        for c in d.get("cited", []):
            sid = c["sourceId"] if isinstance(c, dict) else c
            if not cited_ok(sid):
                die(f"decision {d['decisionId']} cites unknown source {sid}")

    # Covered sources: exactly one disposition each, no disposition outside coverage.
    covered_sources = review["covered"]["sources"]
    if len(set(covered_sources)) != len(covered_sources):
        die("covered.sources has duplicates")
    dispositions = {}
    for d in decisions_l:
        if d["kind"] == "source":
            if d["sourceId"] in dispositions:
                die(f"two dispositions for {d['sourceId']}")
            if d["sourceId"] not in inventory or d["sha256"] != inventory[d["sourceId"]]["sha256"]:
                die(f"disposition for unknown or changed source {d['sourceId']}")
            dispositions[d["sourceId"]] = d
    if set(dispositions) != set(covered_sources):
        missing = sorted(set(covered_sources) - set(dispositions))
        orphan = sorted(set(dispositions) - set(covered_sources))
        die(f"dispositions do not match coverage (missing {missing[:5]}, orphan {orphan[:5]})")

    # ---- Token origin coverage (F5)
    pairs_token = {tuple(p) for p in review["tokenPairs"]["token"]}
    pairs_non = {tuple(p) for p in review["tokenPairs"]["nonToken"]}
    if pairs_token != {("Token", "token")}:
        die("tokenPairs.token must be exactly [Token, token]")
    if any(t == "Token" or f == "token" for t, f in pairs_non):
        die("tokenPairs.nonToken contains a Token value")
    covered, tokens = [], []
    unreviewed_pairs = {}
    for cid in ids:
        card = identity["primaries"][cid]
        pair = (card.get("type"), card.get("frameType"))
        if pair in pairs_token:
            covered.append(ordinal[cid])
            tokens.append(ordinal[cid])
        elif pair in pairs_non:
            covered.append(ordinal[cid])
        else:
            unreviewed_pairs.setdefault(f"{pair[0]}|{pair[1]}", []).append(cid)
    token_set_decisions = [x for x in exceptions if x["kind"] == "token-set"]
    if len(token_set_decisions) != 1:
        die("exactly one token-set decision is required")
    reviewed_tokens = token_set_decisions[0]["value"]
    if not isinstance(reviewed_tokens, list) or sorted(reviewed_tokens, key=int) != reviewed_tokens:
        die("token-set value must be a sorted list of canonical IDs")
    if reviewed_tokens != [ids[o] for o in tokens]:
        derived = {ids[o] for o in tokens}
        die(f"Token owner set differs from the reviewed set (+{sorted(derived - set(reviewed_tokens))[:5]} "
            f"-{sorted(set(reviewed_tokens) - derived)[:5]})")

    # ---- Release days per region
    days = sorted({card["releaseDates"][r] for card in identity["primaries"].values() for r in ("tcg", "ocg")
                   if card["releaseDates"].get(r)})
    day_index = {d: k for k, d in enumerate(days)}
    release = {
        region: [day_index[identity["primaries"][cid]["releaseDates"][key]] if identity["primaries"][cid]["releaseDates"].get(key) else -1
                 for cid in ids]
        for region, key in REGION_KEY.items()
    }

    # ---- Evidence table
    evidence = {}

    def ev(eid, kind, status, locator, reason, corrections=()):
        rec = {"id": eid, "kind": kind, "status": status, "locator": locator, "reason": reason, "corrections": list(corrections)}
        if eid in evidence and evidence[eid] != rec:
            die(f"conflicting evidence records for {eid}")
        evidence[eid] = rec
        return eid

    review_ev = ev(f"review:{review['datasetVersion']}", "review", "reviewed", "reference-history/decisions/review.json",
                   review["signoff"]["statement"][:200])
    token_ev = ev(token_set_decisions[0]["decisionId"], "decision", "reviewed", "reference-history/decisions/exceptions.jsonl",
                  token_set_decisions[0]["reason"])

    # ---- Formats and lists
    covered_formats = review["covered"]["formats"]
    covered_lists = review["covered"]["lists"]
    fdec = {d["formatId"]: d for d in decisions_f}
    ldec = {d["listId"]: d for d in decisions_l if d["kind"] == "list"}
    if len(fdec) != len(decisions_f) or len(ldec) != sum(1 for d in decisions_l if d["kind"] == "list"):
        die("duplicate format or list decision")
    if set(fdec) != set(covered_formats) or set(ldec) != set(covered_lists):
        die("format/list decisions do not match review coverage")
    # A source's reviewed associations must be reciprocated by the covered list decisions.
    for sid, d in dispositions.items():
        contexts = d["contextIds"]
        if len(set(contexts)) != len(contexts) or any(ctx not in ldec for ctx in contexts):
            die(f"{sid}: duplicate or orphan source disposition context")
        if d["disposition"] in ("selected", "corroborating"):
            if not contexts or any(sid not in ldec[ctx]["cited"] for ctx in contexts):
                die(f"{sid}: {d['disposition']} source lacks a matching reviewed list association")
    for lid, d in ldec.items():
        for sid in d["cited"]:
            if sid not in inventory:
                continue
            disposition = dispositions.get(sid)
            if disposition is None or (disposition["disposition"] in ("selected", "corroborating")
                                       and lid not in disposition["contextIds"]):
                die(f"{lid}: cited source {sid} lacks a matching reviewed disposition")
    by_context = {}
    for x in exceptions:
        if x["kind"] == "token-set":
            continue
        by_context.setdefault(x["contextId"], []).append(x)
    for ctx in by_context:
        if ctx is not None and ctx not in fdec and ctx not in ldec:
            die(f"orphan exception context {ctx}")

    def card_ordinal(cid, what):
        if cid not in ordinal:
            die(f"{what}: {cid} is not a primary")
        return ordinal[cid]

    alias_owner = {a: ids[o] for a, o in identity["aliases"]}

    def resolve_code(raw):
        code = raw.lstrip("0")
        return code if code in ordinal else alias_owner.get(code)

    # Plain value-3 whitelist rows are deliberately omitted from rows.jsonl. Resolve cited rows
    # from the same pinned raw source using the source parser, without expanding the ledger.
    cited_whitelists = {}
    for x in exceptions:
        kind, raw, cid = x["kind"], x["rawCode"], x["canonicalId"]
        if raw is not None and not re.fullmatch(r"[0-9]+", raw):
            die(f"{x['decisionId']}: invalid decimal raw code")
        if kind in pool_kinds or kind in restriction_kinds:
            if cid not in ordinal or (raw is not None and resolve_code(raw) != cid):
                die(f"{x['decisionId']}: raw code {raw!r} does not resolve to primary {cid}")
        if kind == "alias-pair":
            if raw is None or alias_owner.get(raw.lstrip("0")) != cid:
                die(f"{x['decisionId']}: {x['rawCode']} is not a unique image alias of {x['canonicalId']}")
        if kind == "identity-quarantine":
            if raw is None or resolve_code(raw) is not None or cid is not None:
                die(f"{x['decisionId']}: quarantined code {x['rawCode']} resolves in the catalog")
        if kind not in pool_kinds:
            continue
        row_cites = [c for c in x["cited"] if c["sourceId"] in inventory and c["line"] is not None]
        if x["reason"] == "pool.whitelist-after-cutoff" and (not row_cites or x["value"] != 3 or raw is None):
            die(f"{x['decisionId']}: missing whitelist row evidence")
        matched_raw = False
        for c in row_cites:
            sid = c["sourceId"]
            if sid not in cited_whitelists:
                record = inventory[sid]
                try:
                    source_bytes = (inp.support / record["locator"]).read_bytes()
                except OSError as e:
                    die(f"{sid}: cannot read cited source ({e})")
                if sha256(source_bytes) != record["sha256"]:
                    die(f"{sid}: cited source bytes changed")
                parsed = sources.parse_conf(source_bytes)
                if not parsed["whitelist"]:
                    die(f"{sid}: cited pool row is not a whitelist row")
                cited_whitelists[sid] = {r["line"]: r for r in parsed["rows"]}
            row = cited_whitelists[sid].get(c["line"])
            if row is None or resolve_code(row["code"]) != cid or row["value"] != x["value"]:
                die(f"{x['decisionId']}: {sid} line {c['line']} does not match the reviewed card and value")
            if raw is not None and row["code"].lstrip("0") == raw.lstrip("0"):
                matched_raw = True
        if row_cites and raw is not None and not matched_raw:
            die(f"{x['decisionId']}: reviewed raw code matches no cited whitelist row")

    # Pool snapshot differences (B11b): every difference in a covered format joins exactly one reviewed decision, and
    # every alias-pair decision joins a difference. A lost ledger line can no longer fall through to a catalog default.
    diff_formats = {"tcg-edison", "tcg-goat", "ocg-goat"} & set(review["covered"]["formats"])
    if diff_formats:
        if "sources/pool-differences.jsonl" not in pinned:
            die("covered anchor formats need the pinned sources/pool-differences.jsonl")
        pool_decisions = {}
        for x in exceptions:
            if x["kind"] in pool_kinds and x["contextId"] in diff_formats:
                pool_decisions.setdefault(x["contextId"], []).append(x)
        joined = set()
        for r in ledgers["sources/pool-differences.jsonl"]:
            fid = r["formatId"]
            if fid not in diff_formats:
                continue
            code, cid = r["code"].lstrip("0"), r["canonicalId"]
            if cid is None:
                hits = [x for x in exceptions if x["kind"] == "identity-quarantine"
                        and (x["rawCode"] or "").lstrip("0") == code and any(c["sourceId"].startswith("pools:") for c in x["cited"])]
            elif r["finding"] == "alias-pair":
                hits = [x for x in pool_decisions.get(fid, []) if x["kind"] == "alias-pair" and x["canonicalId"] == cid
                        and (x["rawCode"] or "").lstrip("0") == (code if r["side"] == "raw" else (r.get("pairedCode") or "").lstrip("0"))]
            else:
                hits = [x for x in pool_decisions.get(fid, []) if x["kind"] in ("pool-in", "pool-out", "pool-unknown")
                        and x["canonicalId"] == cid and (x["rawCode"] is None or x["rawCode"].lstrip("0") == code)]
            if len(hits) != 1:
                die(f"{fid}: snapshot difference {r['side']} {r['code']} ({r['finding']}) has {len(hits)} decisions, needs exactly 1")
            joined.add(hits[0]["decisionId"])
        for fid, xs in sorted(pool_decisions.items()):
            for x in xs:
                if x["kind"] == "alias-pair" and x["decisionId"] not in joined:
                    die(f"{x['decisionId']}: alias-pair decision matches no snapshot difference")

    catalog_formats = {f["id"]: f for f in banlists_doc["formats"]}
    formats_out = []
    for fid in sorted(covered_formats):
        d = fdec[fid]
        if (d["status"] == "unsupported") != (d["domain"] == "none"):
            die(f"{fid}: status {d['status']} with domain {d['domain']} (unsupported means no membership facts, and only then)")
        cf = catalog_formats.get(fid)
        if cf is None:
            if d["current"] or not is_day(d["poolCutoff"]):
                die(f"{fid}: unregistered format must be historical")
        else:
            for key in ("name", "region", "current", "poolCutoff", "banlistId"):
                if d[key] != cf[key]:
                    die(f"{fid}: decision {key} {d[key]!r} differs from catalog {cf[key]!r} without a registered variant")
        members = {ordinal[c] for c in catalog_pools.get(fid, set())} if d["domain"] != "none" else set()
        out_rows, unknown_rows = {}, {}
        for x in by_context.get(fid, []):
            if x["kind"] == "alias-pair":
                continue  # verified above; same card, membership unchanged
            if d["domain"] == "none" and x["kind"] in ("pool-in", "pool-out"):
                die(f"{x['decisionId']}: membership fact under domain none")
            o = card_ordinal(x["canonicalId"], x["decisionId"])
            xev = ev(x["decisionId"], "decision", "reviewed", "reference-history/decisions/exceptions.jsonl", x["reason"])
            if x["kind"] == "pool-in":
                members.add(o)
                out_rows.pop(o, None)
                unknown_rows.pop(o, None)
            elif x["kind"] == "pool-out":
                members.discard(o)
                out_rows[o] = [o, x["reason"], xev]
            elif x["kind"] == "pool-unknown":
                members.discard(o)
                unknown_rows[o] = [o, x["reason"], xev]
            else:
                die(f"{x['decisionId']}: {x['kind']} does not apply to a format")
        fev = ev(d["decisionId"], "decision", d["status"], "reference-history/decisions/formats.jsonl", d["reason"], d["corrections"])
        formats_out.append({
            "id": fid, "name": d["name"], "region": d["region"], "current": d["current"], "poolCutoff": d["poolCutoff"],
            "banlistId": d["banlistId"], "status": d["status"], "evidence": fev, "domain": d["domain"],
            "in": sorted(members), "out": [out_rows[o] for o in sorted(out_rows)], "unknown": [unknown_rows[o] for o in sorted(unknown_rows)],
        })

    catalog_banlists = banlists_doc["banlists"]
    lists_out = []
    for lid in sorted(covered_lists):
        d = ldec[lid]
        cb = catalog_banlists.get(lid)
        if not is_day(d["effectiveDate"]) or (cb is not None and d["effectiveDate"] != cb["effectiveDate"]):
            die(f"{lid}: invalid or inconsistent effectiveDate {d['effectiveDate']!r}")
        if d["status"] == "unsupported" and d["coverage"] != "unsupported":
            die(f"{lid}: unsupported status with {d['coverage']} coverage (unsupported facts must stay unknown)")
        rows, unknown_rows = {}, {}
        if d["basis"] == "source-rows":
            sel = d["selected"]
            disposition = dispositions.get(sel["sourceId"]) if sel else None
            if not disposition or disposition["disposition"] != "selected" or lid not in disposition["contextIds"]:
                die(f"{lid}: selected source lacks a matching reviewed disposition")
            sev = ev(sel["sourceId"], "source", disposition["disposition"],
                     inventory[sel["sourceId"]]["locator"], "selected source")
            pending = {}
            for r in rows_by_source.get(sel["sourceId"], []):
                # 0/1/2 restrict in ordinary and whitelist files alike; 3 is an explicit free row only outside a
                # whitelist (inside one it is pool evidence, never used here); groups 4-6 stay unsupported.
                restricting = r["mode"] in ("ordinary", "whitelist") and r["value"] in (0, 1, 2)
                free = r["mode"] in ("ordinary", "free") and r["value"] == 3
                if not (restricting or free):
                    continue
                if r["match"] in ("unknown", "ambiguous") or r["canonicalId"] is None:
                    pending.setdefault(("raw", r["code"]), []).append(r)
                    continue
                pending.setdefault(("id", r["canonicalId"]), []).append(r)
            handled_raw = {x["rawCode"] for x in by_context.get(lid, []) if x["kind"] in ("identity-quarantine", "restriction-drop") and x["rawCode"]}
            handled_ids = {x["canonicalId"] for x in by_context.get(lid, []) if x["canonicalId"]}
            for (kind, key), rs in sorted(pending.items()):
                if kind == "raw":
                    if key not in handled_raw:
                        die(f"{lid}: unresolved source code {key} (line {rs[0]['line']}) has no decision")
                    continue
                values = {r["value"] for r in rs}
                if len(values) > 1 and key not in handled_ids:
                    die(f"{lid}: conflicting source rows for {key} without a decision")
                r0 = rs[0]
                o = card_ordinal(key, lid)
                rows[o] = [o, min(r0["value"], 3), sev, r0["line"]]
        elif d["basis"] == "catalog-copyLimits-plus-review":
            if cb is None:
                die(f"{lid}: no catalog copyLimits")
            sev = ev(f"catalog:yugioh-formats-and-banlists.json/{lid}", "source", cb["review"]["status"],
                     "yugioh-formats-and-banlists.json", "catalog copyLimits (filtered to the linked pool)")
            for cid, limit in cb["copyLimits"].items():
                o = card_ordinal(cid, lid)
                rows[o] = [o, limit, sev, None]
        elif d["basis"] != "none":
            die(f"{lid}: unknown basis")
        for x in by_context.get(lid, []):
            xev = ev(x["decisionId"], "decision", "reviewed", "reference-history/decisions/exceptions.jsonl", x["reason"])
            if x["kind"] == "identity-quarantine":
                continue
            o = card_ordinal(x["canonicalId"], x["decisionId"])
            if x["kind"] == "restriction-set":
                if x["value"] not in (0, 1, 2, 3):
                    die(f"{x['decisionId']}: value")
                rows[o] = [o, x["value"], xev, None]  # the decision cites the source lines
                unknown_rows.pop(o, None)
            elif x["kind"] == "restriction-unknown":
                rows.pop(o, None)
                unknown_rows[o] = [o, x["reason"], xev]
            elif x["kind"] == "restriction-drop":
                rows.pop(o, None)
            else:
                die(f"{x['decisionId']}: {x['kind']} does not apply to a list")
        if d["coverage"] == "unsupported":
            rows, unknown_rows = {}, unknown_rows
        lev = ev(d["decisionId"], "decision", d["status"], "reference-history/decisions/lists.jsonl", d["reason"], d["corrections"])
        lists_out.append({
            "id": lid, "name": d["name"], "region": d["region"], "effectiveDate": d["effectiveDate"],
            "linkedFormatId": d["linkedFormatId"], "status": d["status"], "coverage": d["coverage"], "evidence": lev,
            "rows": [rows[o] for o in sorted(rows)], "unknown": [unknown_rows[o] for o in sorted(unknown_rows)],
        })

    # Independent map vs the supplied filtered projection: every in-pool difference needs a decision.
    for l in lists_out:
        cb = catalog_banlists.get(l["id"])
        if cb is None or l["coverage"] == "unsupported":
            continue
        pool_ids = catalog_pools.get(next((f["id"] for f in banlists_doc["formats"] if f["banlistId"] == l["id"]), ""), set())
        derived = {ids[r[0]]: r[1] for r in l["rows"] if ids[r[0]] in pool_ids and r[1] < 3}
        explained = {x["canonicalId"] for x in by_context.get(l["id"], []) if x["kind"].startswith("restriction-")}
        unknown_ids = {ids[r[0]] for r in l["unknown"]}
        for cid in sorted(set(derived) | set(cb["copyLimits"]), key=int):
            if derived.get(cid) != cb["copyLimits"].get(cid) and cid not in explained and cid not in unknown_ids:
                die(f"{l['id']}: {cid} is {derived.get(cid)} in the independent map but {cb['copyLimits'].get(cid)} "
                    "in the supplied filtered map, with no decision")

    # Unfiltered audit: every restricting row in a selected or corroborating source for a list must agree with the
    # independent map or be decided. This rejects a filtered projection labelled complete when a source restricts
    # cards outside the linked pool, and a corroborating source that disagrees.
    for l in lists_out:
        imap = {ids[r[0]]: r[1] for r in l["rows"]}
        held = {ids[r[0]] for r in l["unknown"]}
        explained = {x["canonicalId"] for x in by_context.get(l["id"], []) if x["kind"].startswith("restriction-")}
        for sid, d in sorted(dispositions.items()):
            if l["id"] not in d["contextIds"] or d["disposition"] not in ("selected", "corroborating"):
                continue
            for r in rows_by_source.get(sid, []):
                if r["canonicalId"] is None or r["mode"] not in ("ordinary", "whitelist") or r["value"] not in (0, 1, 2):
                    continue
                cid = r["canonicalId"]
                if cid in explained or cid in held:
                    continue
                if imap.get(cid) != r["value"]:
                    die(f"{l['id']}: {sid} line {r['line']} gives {cid} = {r['value']} but the independent map has "
                        f"{imap.get(cid)}, with no decision")

    # Reciprocal links.
    lists_by_id = {l["id"]: l for l in lists_out}
    for f in formats_out:
        l = lists_by_id.get(f["banlistId"])
        if l is None or l["linkedFormatId"] != f["id"] or l["region"] != f["region"]:
            die(f"broken link {f['id']} -> {f['banlistId']}")
    fmt_by_id = {f["id"]: f for f in formats_out}
    for l in lists_out:
        if l["linkedFormatId"] is not None:
            f = fmt_by_id.get(l["linkedFormatId"])
            if f is None or f["banlistId"] != l["id"]:
                die(f"broken link {l['id']} -> {l['linkedFormatId']}")

    # Evidence indexes.
    ev_ids = sorted(evidence)
    ev_index = {e: k for k, e in enumerate(ev_ids)}
    for f in formats_out:
        f["evidence"] = ev_index[f["evidence"]]
        f["in"] = bitset(n, f["in"])
        for row in f["out"] + f["unknown"]:
            row[2] = ev_index[row[2]]
    for l in lists_out:
        l["evidence"] = ev_index[l["evidence"]]
        for row in l["rows"] + l["unknown"]:
            row[2] = ev_index[row[2]]

    index = {
        "contract": CONTRACT, "version": VERSION, "datasetId": DATASET_ID, "datasetVersion": review["datasetVersion"],
        "asOf": review["asOf"], "schema": INDEX_SCHEMA,
        "cards": {"ids": ids, "aliases": identity["aliases"], "ambiguous": identity["ambiguous"], "noOwnImage": identity["noOwnImage"]},
        "tokens": {"covered": bitset(n, covered), "token": bitset(n, tokens), "evidence": ev_index[token_ev]},
        "days": days, "release": release, "formats": formats_out, "lists": lists_out,
        "evidence": [evidence[e] for e in ev_ids],
    }
    schema.check(index, "#/$defs/index", "index")
    index_bytes = canonical_dumps(index)
    manifest = {"contract": CONTRACT, "version": VERSION, "datasetId": DATASET_ID, "datasetVersion": review["datasetVersion"],
                "asOf": review["asOf"], "sha256": sha256(index_bytes)}
    schema.check(manifest, "#/$defs/manifest", "manifest")
    manifest_bytes = canonical_dumps(manifest)

    # A released datasetVersion is immutable: the same label can never ship different bytes (C02).
    releases = ledgers.get("decisions/releases.jsonl", [])
    seen_versions = {}
    for rec in releases:
        if rec["datasetVersion"] in seen_versions:
            die(f"releases.jsonl registers {rec['datasetVersion']} twice")
        seen_versions[rec["datasetVersion"]] = rec
    prior = seen_versions.get(review["datasetVersion"])
    if prior and (prior["indexSha256"] != sha256(index_bytes) or prior["manifestSha256"] != sha256(manifest_bytes)):
        die(f"datasetVersion {review['datasetVersion']} was already released with index {prior['indexSha256']}; "
            "a data change needs a new datasetVersion")

    report = {
        "datasetVersion": review["datasetVersion"], "milestone": review["milestone"], "stage": review["stage"],
        "catalog": diag, "tokens": {"covered": len(covered), "token": len(tokens), "unreviewedPairs": unreviewed_pairs},
        "formats": len(formats_out), "lists": len(lists_out), "evidence": len(ev_ids),
        "index": {"bytes": len(index_bytes), "sha256": sha256(index_bytes)},
        "manifest": {"bytes": len(manifest_bytes), "sha256": sha256(manifest_bytes)},
        "reviewSha256": sha256(review_bytes),
        "ignoredUnpinnedSourceLedgers": ignored,
    }
    return manifest_bytes, index_bytes, report


def write_out(out: Path, manifest_bytes: bytes, index_bytes: bytes):
    out.mkdir(parents=True, exist_ok=True)
    if any(p.name not in (".DS_Store",) for p in out.iterdir()):
        die(f"--out {out} is not empty")
    for name, data in (("index.json", index_bytes), ("manifest.json", manifest_bytes)):
        fd, tmp = tempfile.mkstemp(dir=out, prefix=f".{name}.")
        with os.fdopen(fd, "wb") as fh:
            fh.write(data)
        os.replace(tmp, out / name)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--support", required=True, help="support folder holding the three catalogs and banlist collections")
    ap.add_argument("--packet", required=True, help="planning-replies/2026-12-15 packet folder (read only)")
    ap.add_argument("--pools", required=True, help="folder holding the three format-card-pools snapshots (read only)")
    ap.add_argument("--history", default="reference-history", help="reference-history root (sources/ and decisions/)")
    ap.add_argument("--out", required=True, help="empty output directory")
    ap.add_argument("--stage", choices=("installed", "anchors"), help="require this review stage")
    ap.add_argument("--report", help="write a JSON diagnostics report here (keep it private)")
    args = ap.parse_args(argv)
    try:
        manifest_bytes, index_bytes, report = assemble(args)
        write_out(Path(args.out), manifest_bytes, index_bytes)
    except AssemblyError as e:
        print(f"assemble: refused: {e}", file=sys.stderr)
        return 2
    if args.report:
        Path(args.report).write_bytes(canonical_dumps(report))
    print(f"assemble: {report['datasetVersion']} {report['milestone']}/{report['stage']} "
          f"index {report['index']['bytes']} bytes sha256 {report['index']['sha256']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
