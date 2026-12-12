"""Harness-owned loopback MCP transport for one simulated API occurrence."""

from __future__ import annotations

import asyncio
import socket
import sys
import threading
from collections.abc import AsyncIterator, Iterator
from contextlib import asynccontextmanager, contextmanager

import uvicorn
from mcp.server.fastmcp import FastMCP

from .api_session import ApiSession
from .mcp_tools import public_catalog, register_tools


class _Server(uvicorn.Server):
    @contextmanager
    def capture_signals(self) -> Iterator[None]:
        # Inspect owns process signals. Per-sample servers only own their sockets.
        yield


class _SelectorThreadServer:
    """Run Uvicorn on a dedicated SelectorEventLoop thread on Windows.

    CPython's Windows ProactorEventLoop closes the listening socket inside
    IocpProactor accept_loop when a client resets mid-handshake (WinError 64),
    silently stranding the sample's loopback MCP endpoint with ECONNREFUSED.
    SelectorEventLoop ignores transient accept resets and keeps serving.
    """

    def __init__(self, server: _Server, sock: socket.socket) -> None:
        self._server = server
        self._sock = sock
        self._loop: asyncio.AbstractEventLoop | None = None
        self._error: BaseException | None = None
        self._ready = threading.Event()
        self._thread = threading.Thread(
            target=self._run,
            name="automationbench-mcp-selector",
            daemon=True,
        )

    def start(self) -> None:
        self._thread.start()

    def _run(self) -> None:
        loop = asyncio.SelectorEventLoop()
        self._loop = loop
        asyncio.set_event_loop(loop)
        self._ready.set()
        try:
            loop.run_until_complete(self._server.serve(sockets=[self._sock]))
        except BaseException as error:
            self._error = error
        finally:
            try:
                pending = asyncio.all_tasks(loop)
                for task in pending:
                    task.cancel()
                if pending:
                    loop.run_until_complete(asyncio.gather(*pending, return_exceptions=True))
                loop.run_until_complete(loop.shutdown_asyncgens())
            finally:
                asyncio.set_event_loop(None)
                loop.close()

    async def wait_started(self, timeout: float = 10.0) -> None:
        async def ready() -> None:
            while not self._server.started:
                if not self._thread.is_alive():
                    if self._error is not None:
                        raise self._error
                    raise RuntimeError("AutomationBench MCP exited before readiness")
                await asyncio.sleep(0.01)

        await asyncio.wait_for(ready(), timeout=timeout)

    async def stop(self, timeout: float = 10.0) -> None:
        self._ready.wait(timeout=1.0)
        self._server.should_exit = True
        loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                loop.call_soon_threadsafe(lambda: None)
            except RuntimeError:
                pass
        await asyncio.to_thread(self._thread.join, timeout)
        if self._thread.is_alive():
            self._server.force_exit = True
            if loop is not None and not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(
                        lambda: [task.cancel() for task in asyncio.all_tasks(loop)]
                    )
                except RuntimeError:
                    pass
            await asyncio.to_thread(self._thread.join, 5.0)


@asynccontextmanager
async def world_server(world: ApiSession) -> AsyncIterator[str]:
    mcp = FastMCP("automationbench", stateless_http=True, json_response=True)

    register_tools(mcp, world.call, public_catalog)

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server: _Server | None = None
    serving: asyncio.Task[None] | None = None
    threaded: _SelectorThreadServer | None = None
    try:
        sock.bind(("127.0.0.1", 0))
        sock.listen(128)
        port = sock.getsockname()[1]
        server = _Server(
            uvicorn.Config(
                mcp.streamable_http_app(),
                log_level="error",
                access_log=False,
                timeout_graceful_shutdown=5,
            )
        )
        if sys.platform == "win32":
            threaded = _SelectorThreadServer(server, sock)
            threaded.start()
            await threaded.wait_started(timeout=10.0)
        else:
            serving = asyncio.create_task(server.serve(sockets=[sock]))

            async def ready() -> None:
                while not server.started:
                    if serving.done():
                        await serving
                        raise RuntimeError("AutomationBench MCP exited before readiness")
                    await asyncio.sleep(0.01)

            await asyncio.wait_for(ready(), timeout=10)
        yield f"http://127.0.0.1:{port}/mcp"
    finally:
        try:
            if threaded is not None:
                await threaded.stop(timeout=10.0)
            elif server is not None and serving is not None:
                server.should_exit = True
                try:
                    await asyncio.wait_for(asyncio.shield(serving), timeout=10)
                finally:
                    if not serving.done():
                        serving.cancel()
                        await asyncio.gather(serving, return_exceptions=True)
        finally:
            sock.close()
