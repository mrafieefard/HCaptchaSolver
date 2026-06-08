import asyncio
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, field_validator

from core.models import Task
from core.worker_manager import worker_manager

router = APIRouter(prefix="/api", tags=["tasks"])

_ALLOWED_SCHEMES = {"http", "https", "socks5", "socks5h"}


class TaskRequest(BaseModel):
    sitekey: str
    siteurl: str
    proxy: str

    @field_validator("proxy")
    @classmethod
    def validate_proxy(cls, v: str) -> str:
        parsed = urlparse(v)
        if parsed.scheme not in _ALLOWED_SCHEMES:
            raise ValueError(f"Proxy scheme must be one of: {', '.join(_ALLOWED_SCHEMES)}")
        if not parsed.hostname:
            raise ValueError("Proxy must include a hostname")
        if not parsed.port:
            raise ValueError("Proxy must include a port")
        return v


class TaskResponse(BaseModel):
    token: str


class WorkersStatus(BaseModel):
    total: int
    available: int


@router.post("/task", response_model=TaskResponse)
async def create_task(body: TaskRequest):
    if worker_manager.worker_count == 0:
        raise HTTPException(status_code=503, detail="No workers connected")

    task = Task.create(sitekey=body.sitekey, siteurl=body.siteurl, proxy=body.proxy)
    await worker_manager.submit(task)

    try:
        token: str = await asyncio.wait_for(task.future, timeout=120.0)
    except asyncio.TimeoutError:
        raise HTTPException(status_code=408, detail="Task timed out")
    except RuntimeError as e:
        raise HTTPException(status_code=500, detail=str(e))

    return TaskResponse(token=token)


@router.get("/workers", response_model=WorkersStatus)
async def get_workers():
    return WorkersStatus(
        total=worker_manager.worker_count,
        available=worker_manager.available_count,
    )
