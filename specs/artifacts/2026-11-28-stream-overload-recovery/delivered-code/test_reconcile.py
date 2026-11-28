import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


TOOL = Path(__file__).resolve().with_name("reconcile.py")
SOURCE = TOOL.parent.parent / "settlement-review.csv"


class ReconcileTests(unittest.TestCase):
    def run_cli(self, path):
        return subprocess.run(
            [sys.executable, "-B", str(TOOL), str(path)],
            capture_output=True,
            encoding="utf-8",
            check=False,
        )

    def run_csv(self, content, encoding="utf-8"):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "输入.csv"
            path.write_text(content, encoding=encoding)
            return self.run_cli(path)

    def assert_success(self, result, expected):
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), expected)

    def assert_amount_error(self, result, row):
        self.assertEqual(result.returncode, 2)
        error = json.loads(result.stderr)
        self.assertEqual(error["code"], "INVALID_AMOUNT")
        self.assertEqual(error["field"], "金额")
        self.assertEqual(error["row"], row)
        self.assertGreater(len(error["message"]), 0)

    def test_current_real_source(self):
        self.assert_success(
            self.run_cli(SOURCE),
            {
                "record_count": 6,
                "net_amount": "17.65",
                "groups": [
                    {"type": "普通订单", "record_count": 3, "net_amount": "23.65"},
                    {"type": "退款", "record_count": 2, "net_amount": "-6.00"},
                    {"type": "免费样品", "record_count": 1, "net_amount": "0.00"},
                ],
            },
        )

    def test_negative_zero_and_first_seen_order(self):
        result = self.run_csv(
            "记录编号,类型,金额\n001,退款,-1.25\n002,样品,0\n003,订单,2.50\n004,退款,-0.75\n"
        )
        self.assert_success(
            result,
            {
                "record_count": 4,
                "net_amount": "0.50",
                "groups": [
                    {"type": "退款", "record_count": 2, "net_amount": "-2.00"},
                    {"type": "样品", "record_count": 1, "net_amount": "0.00"},
                    {"type": "订单", "record_count": 1, "net_amount": "2.50"},
                ],
            },
        )

    def test_bom_and_quoted_chinese_comma(self):
        result = self.run_csv(
            '金额,记录编号,类型\r\n0.10,001,"普通,订单"\r\n0.20,002,"普通,订单"\r\n',
            "utf-8-sig",
        )
        self.assert_success(
            result,
            {
                "record_count": 2,
                "net_amount": "0.30",
                "groups": [
                    {"type": "普通,订单", "record_count": 2, "net_amount": "0.30"}
                ],
            },
        )

    def test_decimal_precision_and_cancellation(self):
        result = self.run_csv(
            "记录编号,类型,金额\n1,核对,10000000000000000000000000000.01\n2,核对,0.02\n3,核对,-10000000000000000000000000000\n"
        )
        self.assert_success(
            result,
            {
                "record_count": 3,
                "net_amount": "0.03",
                "groups": [{"type": "核对", "record_count": 3, "net_amount": "0.03"}],
            },
        )

    def test_finite_exponent_beyond_default_context(self):
        result = self.run_csv(
            "记录编号,类型,金额\n1,核对,1e1000000\n2,核对,-1e1000000\n3,核对,0.01\n"
        )
        self.assert_success(
            result,
            {
                "record_count": 3,
                "net_amount": "0.01",
                "groups": [{"type": "核对", "record_count": 3, "net_amount": "0.01"}],
            },
        )

    def test_round_only_after_exact_sum(self):
        result = self.run_csv("记录编号,类型,金额\n1,订单,0.005\n2,订单,5e-3\n")
        self.assert_success(
            result,
            {
                "record_count": 2,
                "net_amount": "0.01",
                "groups": [{"type": "订单", "record_count": 2, "net_amount": "0.01"}],
            },
        )

    def test_invalid_amount(self):
        for value in ("abc", "1_000", "1.2.3"):
            with self.subTest(value=value):
                self.assert_amount_error(
                    self.run_csv(f"记录编号,类型,金额\n1,订单,1\n2,退款,{value}\n"), 3
                )

    def test_empty_amount(self):
        for record in ("1,订单,", "1,订单,   ", "1,订单"):
            with self.subTest(record=record):
                self.assert_amount_error(
                    self.run_csv(f"记录编号,类型,金额\n{record}\n"), 2
                )

    def test_nonfinite_amount(self):
        for value in ("NaN", "sNaN", "Infinity", "-Infinity", "inf"):
            with self.subTest(value=value):
                self.assert_amount_error(
                    self.run_csv(f"记录编号,类型,金额\n1,退款,{value}\n"), 2
                )

    def test_physical_record_line_after_multiline_and_blank(self):
        result = self.run_csv(
            '记录编号,类型,金额\n1,"普通\n订单",1.00\n\n2,退款,错误\n'
        )
        self.assert_amount_error(result, 5)


if __name__ == "__main__":
    unittest.main()
