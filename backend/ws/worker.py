import logging
import uuid

from fastapi import WebSocket, WebSocketDisconnect

from core.models import Worker
from core.worker_manager import worker_manager

logger = logging.getLogger(__name__)


async def handle_worker(websocket: WebSocket) -> None:
    await websocket.accept()

    # Expect a register message before doing anything else
    try:
        msg = await websocket.receive_json()
    except Exception:
        await websocket.close(code=4000)
        return

    if msg.get("type") != "register":
        await websocket.close(code=4000, reason="Expected register message")
        return

    worker = Worker(id=str(uuid.uuid4()), websocket=websocket)
    worker_manager.add(worker)
    await websocket.send_json({"type": "registered", "worker_id": worker.id})

    try:
        while True:
            msg = await websocket.receive_json()
            msg_type = msg.get("type")

            if msg_type == "result":
                task_id = msg.get("task_id")
                token = msg.get("token")
                if task_id and token:
                    await worker_manager.complete(task_id, token)
                else:
                    logger.warning("Worker %s sent malformed result: %s", worker.id, msg)

            elif msg_type == "error":
                task_id = msg.get("task_id")
                message = msg.get("message", "Unknown error")
                if task_id:
                    await worker_manager.fail(task_id, message)

            else:
                logger.warning("Worker %s sent unknown message type: %s", worker.id, msg_type)

    except WebSocketDisconnect:
        pass
    finally:
        await worker_manager.remove(worker.id)
