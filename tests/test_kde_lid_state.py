"""Lid-state regression checks without a desktop session or D-Bus."""

import importlib.machinery
import importlib.util
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch, sentinel


SCRIPT = Path(__file__).resolve().parents[1] / "kde" / "lid-streaming-kde"
LOADER = importlib.machinery.SourceFileLoader("lid_streaming_kde", str(SCRIPT))
SPEC = importlib.util.spec_from_loader(LOADER.name, LOADER)
HELPER_MODULE = importlib.util.module_from_spec(SPEC)
LOADER.exec_module(HELPER_MODULE)


class LidStateTests(unittest.TestCase):
    def check_state(self, files, logind, expected, bus_calls, *, bus_error=False):
        with tempfile.TemporaryDirectory(prefix="lid-streaming-kde-test-") as tmp:
            root = Path(tmp)
            for device, contents in files.items():
                state = root / device / "state"
                state.parent.mkdir()
                if contents is None:
                    state.mkdir()  # read_text raises an OSError for this entry.
                else:
                    state.write_text(contents)

            getter = Mock(return_value=logind)
            if bus_error:
                getter.side_effect = RuntimeError("fixture logind unavailable")
            helper = HELPER_MODULE.Helper.__new__(HELPER_MODULE.Helper)
            helper.bus = SimpleNamespace(system=sentinel.system_bus, property=getter)

            with patch.object(HELPER_MODULE, "Path", return_value=root) as path:
                if expected is RuntimeError:
                    with self.assertRaisesRegex(RuntimeError, "logind unavailable"):
                        helper.current_lid_state()
                else:
                    self.assertIs(helper.current_lid_state(), expected)
                path.assert_called_once_with("/proc/acpi/button/lid")

            self.assertEqual(getter.call_count, bus_calls)
            if bus_calls:
                getter.assert_called_once_with(
                    sentinel.system_bus,
                    "org.freedesktop.login1",
                    "/org/freedesktop/login1",
                    "org.freedesktop.login1.Manager",
                    "LidClosed",
                )

    def test_physical_closed_overrides_stale_logind_open(self):
        self.check_state({"LID0": "state:      closed\n"}, False, True, 0)

    def test_physical_open_overrides_stale_logind_closed(self):
        self.check_state({"LID0": "state:      open\n"}, True, False, 0)

    def test_missing_acpi_falls_back_to_closed_logind(self):
        self.check_state({}, True, True, 1)

    def test_missing_acpi_falls_back_to_open_logind(self):
        self.check_state({}, False, False, 1)

    def test_acpi_read_error_falls_back_to_logind(self):
        self.check_state({"LID0": None}, True, True, 1)

    def test_unknown_acpi_value_falls_back_to_logind(self):
        self.check_state({"LID0": "state: unknown\n"}, True, True, 1)

    def test_wrong_acpi_prefix_falls_back_to_logind(self):
        self.check_state({"LID0": "sensor: closed\n"}, False, False, 1)

    def test_empty_acpi_file_falls_back_to_logind(self):
        self.check_state({"LID0": ""}, True, True, 1)

    def test_extra_acpi_token_falls_back_to_logind(self):
        self.check_state({"LID0": "state: closed stale\n"}, False, False, 1)

    def test_consistent_closed_devices_override_logind(self):
        self.check_state(
            {"LID0": "state: closed\n", "LID1": "state:\tclosed\n"},
            False, True, 0,
        )

    def test_consistent_open_devices_override_logind(self):
        self.check_state(
            {"LID0": "state: open\n", "LID1": "state:\topen\n"},
            True, False, 0,
        )

    def test_conflicting_acpi_devices_fall_back_to_logind(self):
        self.check_state(
            {"LID0": "state: open\n", "LID1": "state: closed\n"},
            False, False, 1,
        )

    def test_valid_acpi_does_not_need_logind(self):
        self.check_state({"LID0": "state: closed\n"}, False, True, 0, bus_error=True)

    def test_missing_acpi_preserves_logind_error(self):
        self.check_state({}, False, RuntimeError, 1, bus_error=True)


if __name__ == "__main__":
    unittest.main()
