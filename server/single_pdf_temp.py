"""Single-export scratch folders in the user's private temporary location.

Each live folder holds an OS lock. Startup scans only this application's
marked folders and skips locked, foreign, linked, or unrecognised contents.
"""
from __future__ import annotations

import contextlib
import logging
import os
import re
import stat
import tempfile
import uuid
from pathlib import Path

_LOG = logging.getLogger(__name__)
_JOB = re.compile(r"job-[0-9a-f]{32}\Z")
_ARTIFACT = re.compile(r"(?:original|admitted|color|alpha|pdf)-[a-z0-9_]{8}\Z")
_MARKER = b"ProxyForge single PDF scratch v1\n"


def _open_file(path, flags, mode=0o600):
    return os.open(path, flags | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_CLOEXEC', 0), mode)


def _lock(fd, *, blocking):
    if os.name == 'posix':
        import fcntl
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | (0 if blocking else fcntl.LOCK_NB))
            return True
        except BlockingIOError:
            return False
    if os.name == 'nt':
        import msvcrt
        os.lseek(fd, 0, os.SEEK_SET)
        try:
            msvcrt.locking(fd, msvcrt.LK_LOCK if blocking else msvcrt.LK_NBLCK, 1)
            return True
        except OSError:
            if blocking: raise
            return False
    raise OSError('Private PDF folder locking is unavailable')


def _unlock(fd):
    if os.name == 'posix':
        import fcntl
        fcntl.flock(fd, fcntl.LOCK_UN)
    elif os.name == 'nt':
        import msvcrt
        os.lseek(fd, 0, os.SEEK_SET)
        msvcrt.locking(fd, msvcrt.LK_UNLCK, 1)


class PDFTempStore:
    def __init__(self, root=None):
        self.root = Path(root) if root is not None else Path(tempfile.gettempdir()).resolve() / 'proxyforge-pdf-v1'
        if not self.root.is_absolute():
            raise ValueError('The private PDF folder must be absolute')

    def _ensure_root(self):
        self.root.mkdir(mode=0o700, exist_ok=True)
        info = self.root.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
            raise OSError('The private PDF folder is not a directory')
        if hasattr(os, 'getuid') and (info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise OSError('The private PDF folder is not private')

    @contextlib.contextmanager
    def _gate(self):
        self._ensure_root()
        lock_path = self.root / '.sweep.lock'
        if lock_path.is_symlink():
            raise OSError('The PDF folder lock is linked')
        fd = _open_file(lock_path, os.O_CREAT | os.O_RDWR)
        try:
            current = lock_path.lstat()
            opened = os.fstat(fd)
            if (not stat.S_ISREG(opened.st_mode) or not stat.S_ISREG(current.st_mode)
                    or (opened.st_dev, opened.st_ino) != (current.st_dev, current.st_ino)):
                raise OSError('The PDF folder lock is not a file')
            if os.fstat(fd).st_size == 0:
                os.write(fd, b'0')
            _lock(fd, blocking=True)
            try:
                yield
            finally:
                _unlock(fd)
        finally:
            os.close(fd)

    def create(self):
        with self._gate():
            for _ in range(4):
                path = self.root / ('job-' + uuid.uuid4().hex)
                try:
                    path.mkdir(mode=0o700)
                    break
                except FileExistsError:
                    continue
            else:
                raise OSError('Could not create private PDF folder')
            fd = None
            try:
                fd = _open_file(path / '.active', os.O_CREAT | os.O_EXCL | os.O_RDWR)
                os.write(fd, _MARKER + path.name.encode('ascii') + b'\n')
                _lock(fd, blocking=True)
                return PDFTempFolder(self, path, fd)
            except BaseException:
                if fd is not None: os.close(fd)
                try: (path / '.active').unlink(missing_ok=True)
                finally: path.rmdir()
                raise

    def _safe_contents(self, path):
        info = path.lstat()
        if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
            raise OSError('PDF scratch entry is not an owned folder')
        if hasattr(os, 'getuid') and info.st_uid != os.getuid():
            raise OSError('PDF scratch folder has a foreign owner')
        entries = list(os.scandir(path))
        for entry in entries:
            if entry.name != '.active' and not _ARTIFACT.fullmatch(entry.name):
                raise OSError('PDF scratch folder contains an unrecognised entry')
            item = entry.stat(follow_symlinks=False)
            if not stat.S_ISREG(item.st_mode) or getattr(item, 'st_nlink', 1) != 1:
                raise OSError('PDF scratch folder contains a non-regular entry')
            if hasattr(os, 'getuid') and item.st_uid != os.getuid():
                raise OSError('PDF scratch folder contains a foreign entry')
        return entries

    def _remove(self, path, fd):
        closed = False
        marker_removed = False
        try:
            marker = (path / '.active').lstat()
            opened = os.fstat(fd)
            if (not stat.S_ISREG(marker.st_mode) or
                    (marker.st_dev, marker.st_ino) != (opened.st_dev, opened.st_ino)):
                raise OSError('PDF scratch marker changed')
            os.lseek(fd, 0, os.SEEK_SET)
            if os.read(fd, 256) != _MARKER + path.name.encode('ascii') + b'\n':
                raise OSError('PDF scratch marker is not owned')
            entries = self._safe_contents(path)
            for entry in entries:
                if entry.name != '.active':
                    os.unlink(entry.path)
            # Gate stays locked until after the marker and directory go.
            _unlock(fd)
            os.close(fd)
            closed = True
            os.unlink(path / '.active')
            marker_removed = True
            path.rmdir()
        except BaseException:
            if marker_removed and path.exists():
                # If a concurrent foreign entry prevented rmdir, preserve a
                # recognizable orphan without touching that entry.
                try:
                    restore = _open_file(path / '.active', os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                    try: os.write(restore, _MARKER + path.name.encode('ascii') + b'\n')
                    finally: os.close(restore)
                except OSError:
                    _LOG.error('Could not restore the PDF scratch marker for %s', path.name)
            raise
        finally:
            if not closed:
                try: _unlock(fd)
                finally: os.close(fd)

    def sweep(self):
        removed, skipped, failures = 0, 0, []
        with self._gate():
            for path in self.root.iterdir():
                if not _JOB.fullmatch(path.name):
                    continue
                fd = None
                locked = False
                try:
                    info = path.lstat()
                    if not stat.S_ISDIR(info.st_mode) or stat.S_ISLNK(info.st_mode):
                        skipped += 1; continue
                    marker = (path / '.active').lstat()
                    if not stat.S_ISREG(marker.st_mode):
                        skipped += 1; continue
                    fd = _open_file(path / '.active', os.O_RDWR)
                    if not stat.S_ISREG(os.fstat(fd).st_mode):
                        skipped += 1; continue
                    data = os.read(fd, 256)
                    if data != _MARKER + path.name.encode('ascii') + b'\n':
                        skipped += 1; continue
                    locked = _lock(fd, blocking=False)
                    if not locked:
                        skipped += 1; continue
                    owned_fd, fd, locked = fd, None, False
                    self._remove(path, owned_fd)
                    removed += 1
                except OSError as error:
                    failures.append(path.name)
                    _LOG.warning('Could not remove old PDF scratch folder %s: %s', path.name, error)
                finally:
                    if fd is not None:
                        if locked: _unlock(fd)
                        os.close(fd)
        return {'removed': removed, 'skipped': skipped, 'failures': tuple(failures)}


class PDFTempFolder:
    def __init__(self, store, path, fd):
        self._store, self._path, self._fd = store, path, fd
        self.name = str(path)

    def cleanup(self):
        if self._fd is None:
            return
        fd, self._fd = self._fd, None
        try:
            with self._store._gate():
                owned, fd = fd, None
                # _remove owns the descriptor, including its failure paths.
                self._store._remove(self._path, owned)
        finally:
            if fd is not None:
                # Entering the gate failed: leave the marker and contents
                # intact, but release this process's active lock exactly once.
                try: _unlock(fd)
                finally: os.close(fd)
