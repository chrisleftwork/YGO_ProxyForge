"""Resolve public DeviantArt artwork metadata for the locally served editor."""

import asyncio
import ipaddress
import json
import re
import ssl
import zlib
from http.client import HTTPException as UpstreamHTTPError, HTTPSConnection
from threading import BoundedSemaphore
from time import monotonic
from urllib.parse import unquote, urlencode, urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse
from requests.certs import where as ca_bundle
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect


PATH = "/api/artwork/deviantart/oembed"
UPSTREAM_HOST = "backend.deviantart.com"
UPSTREAM_HEADERS = {
    "Accept": "application/json",
    "Accept-Encoding": "gzip",
    "User-Agent": "YGO-ProxyForge-Local/1.0",
}
MAX_URL = 4096
MAX_REQUEST = MAX_URL * 2
MAX_METADATA = 256 * 1024
MAX_LOOKUPS = BoundedSemaphore(2)
TIMEOUT = 5
ARTIST = r"[A-Za-z0-9][A-Za-z0-9-]{0,62}"
DEVIATION_ID = r"[0-9]{1,20}"
SLUG_CHARACTER = r"(?:[A-Za-z0-9_.~-]|%[0-9A-Fa-f]{2})"
ARTWORK = rf"(?:{SLUG_CHARACTER}+-)?{DEVIATION_ID}"
MEDIA_HOST = re.compile(r"images-wixmp-[0-9a-f]+\.wixmp\.com")

router = APIRouter()


def _reject(status: int, reason: str) -> HTTPException:
    return HTTPException(status, detail={"reason": reason}, headers={"Cache-Control": "no-store"})


def _first_party(request: Request) -> bool:
    scope = request.scope
    client, server = scope.get("client"), scope.get("server")
    if (scope.get("scheme") != "http" or scope.get("root_path")
            or scope.get("raw_path") != PATH.encode("ascii") or scope.get("query_string") != b""
            or not client or not server):
        return False
    try:
        if not all(ipaddress.ip_address(peer[0]).is_loopback for peer in (client, server)):
            return False
    except ValueError:
        return False
    port = server[1]
    names = ("localhost", "127.0.0.1", "[::1]")
    authorities = {f"{name}:{port}" for name in names}
    if port == 80:
        authorities.update(names)
    headers = request.headers
    hosts = headers.getlist("host")
    return (len(hosts) == 1 and hosts[0] in authorities
            and headers.getlist("origin") == ["http://" + hosts[0]]
            and headers.getlist("sec-fetch-site") == ["same-origin"]
            and headers.getlist("sec-fetch-mode") in (["same-origin"], ["cors"])
            and headers.getlist("sec-fetch-dest") == ["empty"]
            and headers.getlist("content-type") == ["application/json"])


def _canonical_page(value: object) -> str:
    if not isinstance(value, str) or len(value) > MAX_URL:
        raise _reject(400, "page")
    main = re.fullmatch(
        rf"https://(?:www\.)?deviantart\.com(/(?:{ARTIST}/art/{ARTWORK}|deviation/{DEVIATION_ID}))/?",
        value,
        re.IGNORECASE | re.ASCII,
    )
    if main:
        path = main[1]
    else:
        legacy = re.fullmatch(
            rf"https://({ARTIST})\.deviantart\.com(/art/{ARTWORK})/?", value, re.IGNORECASE | re.ASCII,
        )
        if not legacy or legacy[1].lower() in {"www", "backend"}:
            raise _reject(400, "page")
        path = f"/{legacy[1]}{legacy[2]}"
    # An escape can represent title punctuation or Unicode, but cannot change
    # the path structure or introduce another round of percent decoding.
    try:
        segment = unquote(path.rsplit("/", 1)[1], errors="strict")
    except UnicodeDecodeError:
        raise _reject(400, "page") from None
    if any(not character.isprintable() or character in "/\\%?#" for character in segment):
        raise _reject(400, "page")
    return "https://www.deviantart.com" + path


async def _read_page(request: Request) -> str:
    body = bytearray()
    async for chunk in request.stream():
        if len(chunk) > MAX_REQUEST - len(body):
            raise _reject(413, "page")
        body.extend(chunk)
    try:
        payload = json.loads(body.decode("utf-8"), object_pairs_hook=_unique_object)
    except (ValueError, RecursionError):
        raise _reject(400, "page") from None
    if not isinstance(payload, dict) or set(payload) != {"url"}:
        raise _reject(400, "page")
    return _canonical_page(payload["url"])


def _unique_object(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON key")
    return result


def _photo(payload: object) -> dict:
    if not isinstance(payload, dict) or payload.get("type") != "photo":
        raise _reject(422, "no-image")
    url, width, height = (payload.get(key) for key in ("url", "width", "height"))
    try:
        if (not isinstance(url, str) or len(url) > MAX_URL
                or not url.isascii() or re.search(r"[\x00-\x20\x7f\\#]", url)):
            raise ValueError
        media = urlsplit(url)
        if (media.scheme != "https" or not MEDIA_HOST.fullmatch(media.netloc)
                or not media.path.startswith("/")):
            raise ValueError
    except ValueError:
        raise _reject(422, "no-image") from None
    if any(type(size) is not int or not 0 < size <= 2**53 - 1 for size in (width, height)):
        raise _reject(422, "no-image")
    return {"type": "photo", "url": url, "width": width, "height": height}


def _read_metadata(response, deadline: float) -> bytearray:
    encoding = response.headers.get("Content-Encoding", "identity").strip().lower()
    length = response.length
    if encoding not in {"identity", "gzip"} or (length is not None and length > MAX_METADATA):
        raise _reject(422, "no-image")
    decoder = zlib.decompressobj(wbits=16 + zlib.MAX_WBITS) if encoding == "gzip" else None
    body = bytearray()
    received = 0
    while True:
        if monotonic() >= deadline:
            raise _reject(504, "timeout")
        chunk = response.read1(min(8192, MAX_METADATA + 1 - received))
        if not chunk:
            break
        received += len(chunk)
        if received > MAX_METADATA:
            raise _reject(422, "no-image")
        body.extend(decoder.decompress(chunk, MAX_METADATA + 1 - len(body)) if decoder else chunk)
        if len(body) > MAX_METADATA or (decoder and decoder.unused_data):
            raise _reject(422, "no-image")
    if (length is not None and received != length) or (decoder and not decoder.eof):
        raise _reject(422, "no-image")
    return body


def _lookup(page: str) -> dict:
    if not MAX_LOOKUPS.acquire(blocking=False):
        raise _reject(503, "unknown")
    try:
        # Use the application's CA bundle and only this HTTPS host. http.client has
        # no redirect handling, cookie jar, credentials, or environment proxy.
        target = "/oembed?" + urlencode({"url": page, "format": "json"})
        context = ssl.create_default_context(cafile=ca_bundle())
        connection = HTTPSConnection(UPSTREAM_HOST, timeout=TIMEOUT, context=context)
        try:
            deadline = monotonic() + TIMEOUT
            connection.request("GET", target, headers=UPSTREAM_HEADERS)
            with connection.getresponse() as response:
                status = response.status
                if 300 <= status < 400:
                    raise _reject(422, "redirect")
                if status in (401, 403, 451):
                    raise _reject(status, "refused")
                if status in (404, 410):
                    raise _reject(status, "not-found")
                if status == 429:
                    raise _reject(status, "rate")
                if status >= 500:
                    raise _reject(502, "server")
                if status != 200 or response.headers.get_content_type() != "application/json":
                    raise _reject(422, "no-image")
                body = _read_metadata(response, deadline)
        finally:
            connection.close()
        return _photo(json.loads(body.decode("utf-8"), object_pairs_hook=_unique_object))
    except TimeoutError:
        raise _reject(504, "timeout") from None
    except (OSError, UpstreamHTTPError):
        raise _reject(502, "unknown") from None
    except (ValueError, RecursionError, zlib.error):
        raise _reject(422, "no-image") from None
    finally:
        MAX_LOOKUPS.release()


@router.post(PATH)
async def deviantart_oembed(request: Request) -> JSONResponse:
    # The app has wildcard CORS for existing APIs. This check gates the actual
    # lookup before the body is read or any request can be sent to DeviantArt.
    if not _first_party(request):
        raise _reject(403, "unknown")
    try:
        page = await asyncio.wait_for(_read_page(request), timeout=TIMEOUT)
    except asyncio.TimeoutError:
        raise _reject(408, "timeout") from None
    except ClientDisconnect:
        raise _reject(400, "unknown") from None
    return JSONResponse(await run_in_threadpool(_lookup, page), headers={"Cache-Control": "no-store"})
