"""The CutOut execution budget and lifecycle without the optional runtime."""

import asyncio
import threading
import unittest
from unittest.mock import Mock, patch

from server.cutout_executor import CutoutExecutor, CutoutExecutorBusy


class _FakeWorker:
    def __init__(self, threads):
        self.threads = threads
        self.created_on = threading.get_ident()
        self.ran_on = []
        self.closed_on = None

    def run(self, operation):
        self.ran_on.append(threading.get_ident())
        return operation(self)

    def close(self):
        self.closed_on = threading.get_ident()


class CutoutExecutorTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.workers = []
        self.gates = []

    def executor(self, **options):
        def make_worker(threads):
            worker = _FakeWorker(threads)
            self.workers.append(worker)
            return worker

        executor = CutoutExecutor(make_worker, **options)

        async def close():
            for gate in self.gates:
                gate.set()
            await executor.shutdown()

        self.addAsyncCleanup(close)
        return executor

    def idle_executor(self, **options):
        # Capture only the injected executor delay. Other event-loop timers run normally.
        idle_seconds = 0.05
        loop = asyncio.get_running_loop()
        call_later = loop.call_later
        timers = []

        def capture(delay, callback, *args, context=None):
            if delay != idle_seconds:
                return call_later(delay, callback, *args, context=context)
            timer = Mock(expire=callback)
            timers.append(timer)
            return timer

        capture_timers = patch.object(loop, "call_later", side_effect=capture)
        capture_timers.start()
        self.addCleanup(capture_timers.stop)
        return self.executor(idle_seconds=idle_seconds, **options), timers

    async def start_blocked(self, executor):
        loop = asyncio.get_running_loop()
        began = loop.create_future()
        release = threading.Event()
        self.gates.append(release)

        def block(worker):
            loop.call_soon_threadsafe(began.set_result, worker)
            if not release.wait(timeout=5):
                raise AssertionError("Test did not release its worker.")
            return worker

        call = asyncio.create_task(executor.run(block))
        worker = await asyncio.wait_for(asyncio.shield(began), timeout=3)
        return call, worker, release

    async def test_serial_budget_reuses_worker_and_runs_off_loop(self):
        executor = self.executor(visible_logical_cpus=12)
        loop_thread = threading.get_ident()
        self.assertEqual(executor.capacity(), {
            "visibleLogicalCPUs": 12, "maxSlots": 1, "slots": 1,
            "inferenceThreads": 4, "threadsPerSlot": 4,
        })
        with self.assertRaises(ValueError):
            await executor.configure(slots=2, inference_threads=8)
        self.assertFalse(self.workers)

        capacity = await executor.configure(slots=1, inference_threads=12)
        self.assertEqual(capacity["threadsPerSlot"], 12)
        first = await executor.run(lambda worker: worker)
        self.assertIs(await executor.run(lambda worker: worker), first)
        self.assertEqual(first.threads, 12)
        self.assertNotEqual(first.created_on, loop_thread)
        self.assertEqual(len(first.ran_on), 2)
        self.assertNotIn(loop_thread, first.ran_on)

        await executor.close_idle()
        self.assertIsNotNone(first.closed_on)
        self.assertNotEqual(first.closed_on, loop_thread)
        second = await executor.run(lambda worker: worker)
        self.assertIsNot(second, first)
        self.assertEqual(second.threads, 12)

    async def test_capacity_validation_on_small_hosts(self):
        executor = self.executor(max_slots=2, visible_logical_cpus=1)
        self.assertEqual(executor.capacity()["maxSlots"], 1)
        self.assertEqual(executor.capacity()["inferenceThreads"], 1)
        for slots, threads in ((2, 1), (1, 0), (1, 2), (True, 1), (1, True), (1, 1.0)):
            with self.subTest(slots=slots, threads=threads), self.assertRaises(ValueError):
                await executor.configure(slots=slots, inference_threads=threads)
        self.assertFalse(self.workers)

    async def test_cancelled_awaiter_keeps_slot_until_capacity_drains(self):
        executor = self.executor(visible_logical_cpus=12)
        call, worker, release = await self.start_blocked(executor)
        call.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await call
        with self.assertRaises(CutoutExecutorBusy):
            await executor.run(self.fail)

        changing = asyncio.create_task(executor.configure(slots=1, inference_threads=8))
        await asyncio.sleep(0)
        self.assertFalse(changing.done())
        self.assertEqual(executor.capacity()["threadsPerSlot"], 4)
        self.assertIsNone(worker.closed_on)
        with self.assertRaises(CutoutExecutorBusy):
            await executor.run(self.fail)

        release.set()
        self.assertEqual((await changing)["threadsPerSlot"], 8)
        self.assertIsNotNone(worker.closed_on)
        self.assertEqual(await executor.run(lambda worker: worker.threads), 8)

    async def test_two_trial_slots_divide_budget_and_refuse_backlog(self):
        executor, timers = self.idle_executor(max_slots=2, visible_logical_cpus=12)
        with self.assertRaises(ValueError):
            await executor.configure(slots=2, inference_threads=1)
        capacity = await executor.configure(slots=2, inference_threads=7)
        self.assertEqual(capacity["inferenceThreads"], 7)
        self.assertEqual(capacity["threadsPerSlot"], 3)

        first, first_worker, release_first = await self.start_blocked(executor)
        second, second_worker, release_second = await self.start_blocked(executor)
        self.assertIsNot(first_worker, second_worker)
        self.assertEqual((first_worker.threads, second_worker.threads), (3, 3))
        with self.assertRaises(CutoutExecutorBusy):
            await executor.run(self.fail)

        release_first.set()
        await first
        self.assertFalse(timers)
        await executor.close_idle()
        self.assertIsNotNone(first_worker.closed_on)
        self.assertIsNone(second_worker.closed_on)
        self.assertFalse(second.done())
        release_second.set()
        await second
        self.assertEqual(len(timers), 1)

    async def test_idle_expiry_preserves_adjacent_work_and_reopens_cold(self):
        executor, timers = self.idle_executor(visible_logical_cpus=8)
        worker = await executor.run(lambda worker: worker)
        self.assertEqual(len(timers), 1)

        call, reused, release = await self.start_blocked(executor)
        self.assertIs(reused, worker)
        timers[0].cancel.assert_called_once_with()
        self.assertEqual(len(timers), 1)
        self.assertIsNone(worker.closed_on)
        release.set()
        await call

        self.assertEqual(len(timers), 2)
        timers[1].expire()
        with self.assertRaises(CutoutExecutorBusy):
            await executor.run(self.fail)
        await executor._change_task
        self.assertIsNotNone(worker.closed_on)
        self.assertNotEqual(worker.closed_on, threading.get_ident())
        self.assertIsNot(await executor.run(lambda worker: worker), worker)

    async def test_explicit_cleanup_cancels_pending_idle_expiry(self):
        executor, timers = self.idle_executor(visible_logical_cpus=8)
        first = await executor.run(lambda worker: worker)
        await executor.configure(slots=1, inference_threads=6)
        timers[0].cancel.assert_called_once_with()
        self.assertIsNotNone(first.closed_on)

        second = await executor.run(lambda worker: worker)
        await executor.close_idle()
        timers[1].cancel.assert_called_once_with()
        self.assertIsNotNone(second.closed_on)
        self.assertEqual(second.threads, 6)

        third = await executor.run(lambda worker: worker)
        await executor.shutdown()
        timers[2].cancel.assert_called_once_with()
        self.assertIsNotNone(third.closed_on)
        self.assertEqual(len(timers), 3)

    async def test_shutdown_waits_for_an_idle_lease_release(self):
        executor, timers = self.idle_executor(visible_logical_cpus=8)
        worker = await executor.run(lambda worker: worker)
        loop = asyncio.get_running_loop()
        closing = asyncio.Event()
        release = threading.Event()
        self.gates.append(release)
        original_close = worker.close

        def close():
            loop.call_soon_threadsafe(closing.set)
            if not release.wait(timeout=5):
                raise AssertionError("Test did not release the lease close.")
            original_close()

        with patch.object(worker, "close", side_effect=close) as closing_worker:
            timers[0].expire()
            await asyncio.wait_for(closing.wait(), timeout=3)
            with self.assertRaises(CutoutExecutorBusy):
                await executor.configure(slots=1, inference_threads=5)
            with self.assertRaises(CutoutExecutorBusy):
                await executor.close_idle()
            shutdown = asyncio.create_task(executor.shutdown())
            await asyncio.sleep(0)
            self.assertFalse(shutdown.done())
            with self.assertRaises(CutoutExecutorBusy):
                await executor.run(self.fail)
            release.set()
            await shutdown
            closing_worker.assert_called_once_with()
        self.assertEqual(len(timers), 1)

    async def test_cancelled_capacity_request_finishes_its_drain(self):
        executor = self.executor(visible_logical_cpus=12)
        call, worker, release = await self.start_blocked(executor)
        changing = asyncio.create_task(executor.configure(slots=1, inference_threads=9))
        await asyncio.sleep(0)
        changing.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await changing
        self.assertIsNone(worker.closed_on)
        with self.assertRaises(CutoutExecutorBusy):
            await executor.configure(slots=1, inference_threads=10)

        release.set()
        await call
        await executor.shutdown()
        self.assertIsNotNone(worker.closed_on)
        self.assertEqual(executor.capacity()["inferenceThreads"], 9)

    async def test_failure_releases_slot_and_shutdown_drains(self):
        executor = self.executor(visible_logical_cpus=8)

        def fail(_worker):
            raise RuntimeError("inference failed")

        with self.assertRaisesRegex(RuntimeError, "inference failed"):
            await executor.run(fail)
        call, worker, release = await self.start_blocked(executor)

        closing = asyncio.create_task(executor.shutdown())
        await asyncio.sleep(0)
        with self.assertRaises(CutoutExecutorBusy):
            await executor.run(self.fail)
        self.assertFalse(closing.done())
        self.assertIsNone(worker.closed_on)
        release.set()
        await call
        await closing
        self.assertIsNotNone(worker.closed_on)
        with self.assertRaises(CutoutExecutorBusy):
            await executor.configure(slots=1, inference_threads=8)
