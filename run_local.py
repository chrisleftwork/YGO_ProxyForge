from __future__ import annotations

import asyncio
import contextlib
import logging
import signal
import socket
import threading
import time
import webbrowser

import uvicorn
from uvicorn.protocols.http.h11_impl import H11Protocol

from server.main import _NativeV2PrivateIngress, app


_MAX_HTTP_PEERS = 256
_STARTUP_FAILURE = 3
_LOG = logging.getLogger("proxyforge.local")


class _BoundedHttpProtocol(H11Protocol):
    """Close excess accepted peers before they can start an ASGI request."""

    _peers = set()

    def connection_made(self, transport):
        self._rejected = len(_BoundedHttpProtocol._peers) >= _MAX_HTTP_PEERS
        if self._rejected:
            transport.close()
            return
        _BoundedHttpProtocol._peers.add(self)
        try:
            super().connection_made(transport)
        except BaseException:
            _BoundedHttpProtocol._peers.discard(self)
            transport.close()
            raise

    def connection_lost(self, exc):
        if self._rejected:
            return
        try:
            super().connection_lost(exc)
        finally:
            _BoundedHttpProtocol._peers.discard(self)

    def data_received(self, data):
        if not self._rejected:
            super().data_received(data)

    def pause_writing(self):
        if not self._rejected:
            super().pause_writing()

    def resume_writing(self):
        if not self._rejected:
            super().resume_writing()


class _OwnedLocalServer(uvicorn.Server):
    """Keep the private native owner on the served loop until real closure."""

    def __init__(self, config):
        super().__init__(config)
        self._native_owner = None
        self._intake_stopped = False
        self._intake_failed = False

    def _stop_intake(self, sockets):
        if self._intake_stopped:
            return
        self._intake_stopped = True
        for listener in getattr(self, "servers", ()):
            try:
                listener.close()
            except Exception:
                self._intake_failed = True
        for sock in sockets or ():
            try:
                sock.close()
            except Exception:
                self._intake_failed = True
        for connection in list(_BoundedHttpProtocol._peers):
            try:
                connection.shutdown()
            except Exception:
                self._intake_failed = True

    async def _drain_native(self):
        warned = False
        while True:
            try:
                if await self._native_owner.shutdown(timeout=30):
                    return
            except asyncio.CancelledError:
                pass
            except Exception:
                _LOG.exception("Native owner shutdown remains unconfirmed")
            if not warned:
                _LOG.warning("Waiting for native operations to close before exiting")
                warned = True
            try:
                await asyncio.sleep(1)
            except asyncio.CancelledError:
                pass

    @contextlib.contextmanager
    def _process_signals(self):
        """Capture process signals until this owner's real cleanup finishes."""
        if threading.current_thread() is not threading.main_thread():
            yield
            return
        received = []
        previous = {}

        def handle(signum, _frame):
            received.append(signum)
            if self.should_exit and signum == signal.SIGINT:
                self.force_exit = True
            else:
                self.should_exit = True

        handled = [signal.SIGINT, signal.SIGTERM]
        if hasattr(signal, "SIGBREAK"):
            handled.append(signal.SIGBREAK)
        failure = None
        try:
            for signum in handled:
                prior = signal.getsignal(signum)
                if prior not in (signal.SIG_DFL, signal.SIG_IGN) and not callable(prior):
                    raise RuntimeError("A prior signal handler cannot be restored")
                signal.signal(signum, handle)
                previous[signum] = prior
            yield
        except BaseException as exc:
            failure = exc
            raise
        finally:
            restoration_errors = []
            for signum, prior in previous.items():
                try:
                    signal.signal(signum, prior)
                except BaseException as exc:
                    restoration_errors.append((signum, exc))
            if restoration_errors:
                for signum, exc in restoration_errors:
                    _LOG.error("Could not restore signal handler %s", signum,
                               exc_info=(type(exc), exc, exc.__traceback__))
                if failure is None:
                    raise RuntimeError("Signal handler restoration failed") from restoration_errors[0][1]
        for signum in reversed(received):
            signal.raise_signal(signum)

    def capture_signals(self):
        # Newer Uvicorn calls this from serve(); process signals are already
        # owned by _process_signals through the final native drain.
        return contextlib.nullcontext()

    def install_signal_handlers(self):
        # Older Uvicorn calls this from serve(); do not replace our handler.
        return None

    async def serve(self, sockets=None):
        with self._process_signals():
            if getattr(app.state, "_pf_native_v2_owner", None) is not None:
                raise RuntimeError("A native owner is already attached")
            owner = _NativeV2PrivateIngress()
            owner._workers._on_loop()
            self._native_owner = owner
            app.state._pf_native_v2_owner = owner
            try:
                await super().serve(sockets=sockets)
            finally:
                self._stop_intake(sockets)
                await self._drain_native()
                if getattr(app.state, "_pf_native_v2_owner", None) is owner:
                    del app.state._pf_native_v2_owner
                if self._intake_failed:
                    raise RuntimeError("Local server intake did not close cleanly")

    async def shutdown(self, sockets=None):
        self._stop_intake(sockets)
        await self._drain_native()
        await super().shutdown(sockets=sockets)


def find_available_port(preferred: int = 8000) -> int:
    for port in (preferred, 8001, 8080, 0):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return s.getsockname()[1]
            except OSError:
                continue
    return preferred


def main() -> None:
    port = find_available_port(8000)
    url = f"http://127.0.0.1:{port}"

    def _open_browser() -> None:
        time.sleep(1.1)
        try:
            webbrowser.open(url)
        except Exception:
            pass

    print("====================================================")
    print("  YGO Edison Proxy Forge - Versione Locale Python")
    print(f"  App attiva su: {url}")
    print("  Non chiudere questa finestra finche' usi l'app.")
    print("====================================================")

    threading.Thread(target=_open_browser, daemon=True).start()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning",
                            http=_BoundedHttpProtocol, ws="none", workers=1,
                            limit_concurrency=_MAX_HTTP_PEERS, backlog=_MAX_HTTP_PEERS)
    server = _OwnedLocalServer(config)
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    if not server.started:
        raise SystemExit(_STARTUP_FAILURE)


if __name__ == "__main__":
    main()
