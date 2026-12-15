import pytest

from app.tools import calculator, current_time


def test_calculator():
    assert calculator("(2 + 3) * 4") == "20"


def test_calculator_rejects_code():
    with pytest.raises(ValueError):
        calculator("__import__('os').system('id')")


def test_current_time_is_utc():
    assert current_time().endswith("+00:00")
