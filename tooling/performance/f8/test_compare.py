import hashlib
import io
import unittest

from compare import REGISTER, classify, summarize


class HistoricalComparison(unittest.TestCase):
    def setUp(self):
        self.csv = REGISTER.read_text(encoding="utf-8")

    def test_pinned_register(self):
        self.assertEqual(hashlib.sha256(REGISTER.read_bytes()).hexdigest(),
                         "625459e3b9f2bb22cdd12d8f3f29ffe7125de4d4ba1377cbee6a1736d7438491")
        report = classify(io.StringIO(self.csv))
        self.assertEqual(report["historical"], dict(clear=220, baseline=41, single=41, repeat=8))
        rows = {(row["id"], row["metric"]): row for row in report["comparisons"]}
        for key, controls in [(("1000-valkey-one", "p95"), [1.487, 1.461]),
                              (("write-hot-True", "rate"), [567.302, 448.178])]:
            self.assertEqual(rows[key]["mask"], "-X-X")
            self.assertEqual(rows[key]["baseline"], controls)

    def test_corruption(self):
        lines = self.csv.splitlines()
        for invalid in [lines[:-1], lines[:-1] + [lines[1]], lines + [""],
                        self.csv.replace("-X-X", "----", 1).splitlines(),
                        self.csv.replace("567.302", "nan").splitlines(),
                        self.csv.replace("1.487", "inf").splitlines()]:
            with self.assertRaises(ValueError):
                classify(iter(invalid))

    def test_equality_passes_in_both_directions(self):
        text = self.csv.replace("2.373,1.461,2.29,-X-X", "2.22,1.461,2.22,----")
        text = text.replace("417.451,448.178,400.665,-X-X", "432,448.178,432,----")
        self.assertEqual(classify(io.StringIO(text))["historical"]["repeat"], 6)

    def test_rounds_have_equal_weight(self):
        report = summarize([range(1, 21), range(1, 1001)])
        self.assertTrue(report["complete"])
        self.assertEqual(report["summary"]["p95"], dict(low=19, median=484.5, high=950))
        self.assertEqual(report["rounds"][0]["p50"], 10)
        self.assertEqual(report["rounds"][1]["p99"], 990)
        self.assertNotIn("p99", report["summary"])

    def test_incomplete_rounds_remain_visible(self):
        report = summarize([[1, None], [], None])
        self.assertFalse(report["complete"])
        self.assertEqual(report["rounds"], [dict(samples=2, failures=1, p50=1, p95=1),
                                            dict(samples=0, failures=0), None])
        self.assertEqual(report["summary"], {})

    def test_raw_samples_reject_invalid_measurements(self):
        for value in (float("nan"), float("inf"), -1):
            with self.subTest(value=value):
                with self.assertRaises(ValueError):
                    summarize([[value]])

    def test_fixed_work_rejects_short_or_extra_rounds_and_samples(self):
        def measured(rounds):
            return summarize(rounds, expected_rounds=3, expected_samples=40)

        full = list(range(1, 41))
        report = measured([full, list(range(81, 121)), list(range(41, 81))])
        self.assertTrue(report["complete"])
        self.assertEqual(report["summary"], {
            "p50": dict(low=20, median=60, high=100),
            "p95": dict(low=38, median=78, high=118),
        })
        for rounds in ([full] * 2, [full] * 4, [full, full, full[:-1]],
                       [full, full + [1], full], [full, [None] + full[1:], full]):
            with self.subTest(lengths=list(map(len, rounds))):
                report = measured(rounds)
                self.assertFalse(report["complete"])
                self.assertEqual([row["samples"] for row in report["rounds"]], list(map(len, rounds)))
                self.assertEqual(report["summary"], {})
