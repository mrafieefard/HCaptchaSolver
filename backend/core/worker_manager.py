import asyncio
import logging
from typing import Optional

from core.models import Task, Worker

logger = logging.getLogger(__name__)


class WorkerManager:
    def __init__(self):
        self._workers: dict[str, Worker] = {}
        self._pending: asyncio.Queue[Task] = asyncio.Queue()

    def add(self, worker: Worker) -> None:
        self._workers[worker.id] = worker
        logger.info("Worker %s connected (%d total)", worker.id, len(self._workers))

    async def remove(self, worker_id: str) -> None:
        worker = self._workers.pop(worker_id, None)
        if not worker:
            return
        logger.info("Worker %s disconnected (%d total)", worker_id, len(self._workers))
        if worker.current_task and not worker.current_task.future.done():
            worker.current_task.future.set_exception(
                RuntimeError("Worker disconnected while processing task")
            )

    async def submit(self, task: Task) -> None:
        worker = self._first_available()
        if worker:
            await self._assign(worker, task)
        else:
            await self._pending.put(task)
            logger.info("Task %s queued (no available workers)", task.id)

    async def complete(self, task_id: str, token: str) -> None:
        worker = self._worker_by_task(task_id)
        if not worker:
            logger.warning("Received result for unknown task %s", task_id)
            return
        if not worker.current_task.future.done():
            worker.current_task.future.set_result(token)
        await self._free(worker)

    async def fail(self, task_id: str, message: str) -> None:
        worker = self._worker_by_task(task_id)
        if not worker:
            return
        if not worker.current_task.future.done():
            worker.current_task.future.set_exception(RuntimeError(message))
        await self._free(worker)

    @property
    def worker_count(self) -> int:
        return len(self._workers)

    @property
    def available_count(self) -> int:
        return sum(1 for w in self._workers.values() if not w.busy)

    # ── private ──────────────────────────────────────────────────────────────

    def _first_available(self) -> Optional[Worker]:
        return next((w for w in self._workers.values() if not w.busy), None)

    def _worker_by_task(self, task_id: str) -> Optional[Worker]:
        return next(
            (w for w in self._workers.values()
             if w.current_task and w.current_task.id == task_id),
            None,
        )

    async def _assign(self, worker: Worker, task: Task) -> None:
        worker.busy = True
        worker.current_task = task
        await worker.websocket.send_json({
            "type": "task",
            "task_id": task.id,
            "sitekey": task.sitekey,
            "siteurl": task.siteurl,
            "proxy": task.proxy,
        })
        logger.info("Task %s assigned to worker %s", task.id, worker.id)

    async def _free(self, worker: Worker) -> None:
        worker.busy = False
        worker.current_task = None
        if not self._pending.empty():
            task = await self._pending.get()
            await self._assign(worker, task)


worker_manager = WorkerManager()
