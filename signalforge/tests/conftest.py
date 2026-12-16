import pytest

from signalforge.demo_server import start_demo_server
from signalforge.store import RecordStore


@pytest.fixture(scope="session")
def demo_base():
    server, base = start_demo_server()
    yield base
    server.shutdown()


@pytest.fixture()
def store(tmp_path):
    s = RecordStore(tmp_path / "test.db")
    yield s
    s.close()
