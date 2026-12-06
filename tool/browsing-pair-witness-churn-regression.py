"""Regression for checked_scan: no incomplete observation becomes a pass."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import patch

M=runpy.run_path(str(Path(__file__).resolve().parent.parent/'ops/ubuntu/deployment/browsing-pair-independent-witness.py'))
CHECK=M['checked_scan']
G=CHECK.__globals__

def sample(races=0,errors=None,mounts=None,deadline=False,unverified=0,ns=1):
    return ({1:{'pid':1}},{},{str(i):[] for i in range(ns)},races,
            errors or [],mounts or [],dict(deadlineReached=deadline,unverifiedThreadTables=unverified))

class Regression(unittest.TestCase):
    def test_churn_then_complete(self):
        good=sample()
        with patch.dict(G,scan=__import__('unittest').mock.Mock(side_effect=[sample(1)]*5+[good])):
            self.assertEqual(CHECK('test'),good[:3])
            self.assertEqual(G['scan'].call_count,6)
    def test_persistent_churn(self):
        with patch.dict(G,scan=__import__('unittest').mock.Mock(return_value=sample(1))):
            with self.assertRaisesRegex(RuntimeError,'HOST_WITNESS_SCAN_CHURN_EXHAUSTED'):CHECK('test')
            self.assertEqual(G['scan'].call_count,12)
    def test_coverage_failure_never_retries(self):
        for bad in (sample(errors=[1]),sample(mounts=['x']),sample(deadline=True),sample(unverified=1)):
            with self.subTest(bad=bad),patch.dict(G,scan=__import__('unittest').mock.Mock(return_value=bad)):
                with self.assertRaisesRegex(RuntimeError,'HOST_WITNESS_SCAN_INCOMPLETE'):CHECK('test')
                self.assertEqual(G['scan'].call_count,1)
    def test_namespace_limit(self):
        with patch.dict(G,scan=__import__('unittest').mock.Mock(return_value=sample(ns=65))):
            with self.assertRaisesRegex(RuntimeError,'HOST_WITNESS_NAMESPACE_LIMIT'):CHECK('test')
    def test_retry_time_budget(self):
        with patch.dict(G,scan=__import__('unittest').mock.Mock(return_value=sample(1))),patch.object(G['time'],'monotonic',side_effect=[0,121]):
            with self.assertRaisesRegex(RuntimeError,'HOST_WITNESS_SCAN_CHURN_EXHAUSTED'):CHECK('test')
            self.assertEqual(G['scan'].call_count,1)

if __name__=='__main__':unittest.main()
