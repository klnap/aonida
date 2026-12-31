import unittest

from replay import index, verify


class ArchiveReplay(unittest.TestCase):
    def setUp(self):
        self.rows = [dict(id="read", metric="p95", baseline=[1, 2], candidate=[3, 4], limit=5)]
        self.limits = {"read": dict(cap95="5", rounds="3")}
        self.runs = [{"read": dict(rounds="3", total="120", p95=str(v))} for v in (1, 3, 2, 4)]

    def test_sample_totals_may_vary_from_reference_counts(self):
        runs = [{"read": {**run["read"], "total": str(total)}}
                for run, total in zip(self.runs, (120, 119, 121, 118))]
        verify(self.rows, self.limits, runs)

    def test_interleaved_observations(self):
        verify(self.rows, self.limits, self.runs)
        with self.assertRaisesRegex(ValueError, "Measurement mismatch"):
            verify(self.rows, self.limits, self.runs[::-1])
        self.limits["read"]["cap95"] = "6"
        with self.assertRaisesRegex(ValueError, "Changed limit"):
            verify(self.rows, self.limits, self.runs)

    def test_incomplete_or_duplicate_series(self):
        with self.assertRaises(ValueError):
            index([{"id": "read"}, {"id": "read"}])
        with self.assertRaises(ValueError):
            verify(self.rows, self.limits, self.runs[:-1])
        for bad in [dict(rounds="2"), dict(total="0"), dict(p95="nan")]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                run = {"read": {**self.runs[-1]["read"], **bad}}
                verify(self.rows, self.limits, self.runs[:-1] + [run])
