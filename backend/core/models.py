import asyncio
import uuid
from dataclasses import dataclass, field
from typing import Optional


@dataclass
class Task:
    id: str
    sitekey: str
    siteurl: str
    proxy: str
    future: asyncio.Future = field(default_factory=asyncio.Future)

    @classmethod
    def create(cls, sitekey: str, siteurl: str, proxy: str) -> "Task":
        return cls(
            id=str(uuid.uuid4()),
            sitekey=sitekey,
            siteurl=siteurl,
            proxy=proxy,
            future=asyncio.get_event_loop().create_future(),
        )


@dataclass
class Worker:
    id: str
    websocket: object  # fastapi.WebSocket — avoid circular import
    busy: bool = False
    current_task: Optional[Task] = None
