import struct
import unittest
from unittest.mock import patch

from analysis.system_resources import _calculate_process_cpu_percent, _count_windows_processor_cores, get_processor_counts


class SystemResourceTests(unittest.TestCase):
    def test_windows_topology_counts_physical_core_records_not_logical_processors(self):
        records = b"".join(struct.pack("=II", 0, 8) + struct.pack("=II", 1, 8) for _ in range(16))

        self.assertEqual(_count_windows_processor_cores(records), 16)

    def test_windows_topology_rejects_truncated_or_malformed_records(self):
        self.assertIsNone(_count_windows_processor_cores(struct.pack("=II", 0, 20)))
        self.assertIsNone(_count_windows_processor_cores(b"short"))

    def test_processor_count_falls_back_to_one_safe_core_when_detection_fails(self):
        with patch("psutil.cpu_count", return_value=None), patch("analysis.system_resources.os.cpu_count", return_value=32), patch(
            "analysis.system_resources._windows_physical_core_count", return_value=None
        ), patch("analysis.system_resources._linux_physical_core_count", return_value=None):
            resources = get_processor_counts()

        self.assertEqual(resources, {
            "physical_cores": 1,
            "logical_processors": 32,
            "physical_cores_detected": False,
        })

    def test_process_cpu_percent_uses_whole_machine_capacity(self):
        self.assertEqual(_calculate_process_cpu_percent({"app": 2.0}, {"app": 3.0}, 2.0, 8), 6.2)

    def test_process_cpu_percent_handles_first_sample_and_new_processes(self):
        self.assertIsNone(_calculate_process_cpu_percent({}, {"app": 3.0}, 1.0, 8))
        self.assertEqual(_calculate_process_cpu_percent({"app": 2.0}, {"app": 3.0, "child": 5.0}, 1.0, 1), 100.0)


if __name__ == "__main__":
    unittest.main()
