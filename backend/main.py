import logging

from fastapi import FastAPI, WebSocket

import uvicorn

from routers.tasks import router as tasks_router
from ws.worker import handle_worker

logging.basicConfig(level=logging.INFO)

app = FastAPI(title="HCaptcha Solver")

app.include_router(tasks_router)


@app.websocket("/ws/worker")
async def worker_endpoint(websocket: WebSocket):
    await handle_worker(websocket)

if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8000)