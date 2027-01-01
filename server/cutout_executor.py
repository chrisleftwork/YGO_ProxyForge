"""Bounded, off-loop inference slots for the CutOut service."""

from __future__ import annotations

import asyncio
import os
from dataclasses import dataclass
from typing import Protocol


class CutoutExecutorBusy(RuntimeError):
    """Execution is full, changing capacity, or shutting down."""


class _Worker(Protocol):
    def run(self, *args, **kwargs): ...
    def close(self) -> None: ...


@dataclass
class _Slot:
    worker: _Worker | None = None
    attempt: asyncio.Task | None = None

    def run(self, make_worker, threads, args, kwargs):
        if self.worker is None:
            self.worker = make_worker(threads)
        return self.worker.run(*args, **kwargs)

    def close(self):
        worker, self.worker = self.worker, None
        if worker is not None:
            worker.close()


def _owned_task(operation):
    task = asyncio.create_task(operation)

    def observe(completed):
        # A disconnected request can leave this task without an awaiter.
        if not completed.cancelled():
            completed.exception()

    task.add_done_callback(observe)
    return task


class CutoutExecutor:
    """The service loop owns admission. Each slot owns one synchronous worker.

    The injected factory takes the per-slot thread count. A worker manages its
    own adapter and model lease, and supports synchronous run and close methods.
    The default instance offers one slot. An isolated trial can construct two.
    """

    def __init__(self, make_worker, *, max_slots=1, visible_logical_cpus=None, idle_seconds=30):
        if visible_logical_cpus is None:
            count = getattr(os, "process_cpu_count", os.cpu_count)
            visible_logical_cpus = count() or 1
        if type(visible_logical_cpus) is not int or visible_logical_cpus < 1:
            raise ValueError("Visible logical CPUs must be a positive integer.")
        if type(max_slots) is not int or not 1 <= max_slots <= 2:
            raise ValueError("The executor supports one slot or a two-slot trial.")
        self._make_worker = make_worker
        self._visible_cpus = visible_logical_cpus
        self._max_slots = min(max_slots, visible_logical_cpus)
        self._threads = min(4, max(1, visible_logical_cpus - 1))
        self._slots = [_Slot()]
        self._idle_seconds = idle_seconds
        self._idle_timer = None
        self._change_task = None
        self._shutdown_task = None

    def capacity(self):
        return {
            "visibleLogicalCPUs": self._visible_cpus,
            "maxSlots": self._max_slots,
            "slots": len(self._slots),
            "inferenceThreads": self._threads,
            "threadsPerSlot": self._threads // len(self._slots),
        }

    def _require_open(self):
        if self._shutdown_task is not None:
            raise CutoutExecutorBusy("CutOut execution is shutting down.")
        if self._change_task is not None:
            raise CutoutExecutorBusy("CutOut execution is changing capacity or releasing models.")

    async def run(self, *args, **kwargs):
        """Use an idle slot immediately and hold it through native return."""
        self._require_open()
        slot = next((slot for slot in self._slots if slot.attempt is None), None)
        if slot is None:
            raise CutoutExecutorBusy("All CutOut execution slots are occupied.")
        self._cancel_idle_close()
        threads = self._threads // len(self._slots)
        slot.attempt = _owned_task(self._run_slot(slot, threads, args, kwargs))
        return await asyncio.shield(slot.attempt)

    async def _run_slot(self, slot, threads, args, kwargs):
        try:
            return await asyncio.to_thread(slot.run, self._make_worker, threads, args, kwargs)
        finally:
            slot.attempt = None
            self._schedule_idle_close()

    def _schedule_idle_close(self):
        if self._change_task is not None or self._shutdown_task is not None:
            return
        if any(slot.attempt is not None for slot in self._slots):
            return
        if any(slot.worker is not None for slot in self._slots):
            self._idle_timer = asyncio.get_running_loop().call_later(self._idle_seconds, self._idle_expired)

    def _cancel_idle_close(self):
        if self._idle_timer is not None:
            self._idle_timer.cancel()
            self._idle_timer = None

    def _idle_expired(self):
        self._idle_timer = None
        # Reserve the existing cleanup transition before another request can enter.
        self._start_change(self._close_slots, self._slots)

    async def _drain(self):
        active = [slot.attempt for slot in self._slots if slot.attempt is not None]
        await asyncio.gather(*active, return_exceptions=True)

    @staticmethod
    async def _close_slots(slots):
        outcomes = await asyncio.gather(
            *(asyncio.to_thread(slot.close) for slot in slots), return_exceptions=True
        )
        for outcome in outcomes:
            if isinstance(outcome, BaseException):
                raise outcome

    def _start_change(self, operation, *args):
        self._require_open()
        self._cancel_idle_close()
        self._change_task = _owned_task(self._finish_change(operation, args))
        return self._change_task

    async def _change(self, operation, *args):
        return await asyncio.shield(self._start_change(operation, *args))

    async def _finish_change(self, operation, args):
        try:
            return await operation(*args)
        finally:
            self._change_task = None
            self._schedule_idle_close()

    async def configure(self, *, slots, inference_threads):
        """Drain current attempts before applying a new execution budget."""
        if type(inference_threads) is not int or not 1 <= inference_threads <= self._visible_cpus:
            raise ValueError("Inference threads must be between 1 and the visible logical CPU count.")
        if type(slots) is not int or not 1 <= slots <= min(self._max_slots, inference_threads):
            raise ValueError("Concurrent jobs must fit the available slots and inference thread budget.")
        self._require_open()
        if slots == len(self._slots) and inference_threads == self._threads:
            return self.capacity()
        return await self._change(self._configure, slots, inference_threads)

    async def _configure(self, slots, inference_threads):
        await self._drain()
        await self._close_slots(self._slots)
        self._slots = [_Slot() for _ in range(slots)]
        self._threads = inference_threads
        return self.capacity()

    async def close_idle(self):
        """Release idle adapters before the model service removes weights."""
        idle = [slot for slot in self._slots if slot.attempt is None]
        await self._change(self._close_slots, idle)

    async def shutdown(self):
        if self._shutdown_task is None:
            self._cancel_idle_close()
            self._shutdown_task = _owned_task(self._shutdown())
        await asyncio.shield(self._shutdown_task)

    async def _shutdown(self):
        if self._change_task is not None:
            await asyncio.gather(self._change_task, return_exceptions=True)
        await self._drain()
        await self._close_slots(self._slots)
