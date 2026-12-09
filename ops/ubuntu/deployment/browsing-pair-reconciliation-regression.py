"""Targeted, host-independent classifier regression; no production operations."""
import copy
import runpy
import unittest
from pathlib import Path
from unittest.mock import patch

cut = runpy.run_path(str(Path(__file__).with_name('browsing-pair-cutover.py')))
class ReconciliationTests(unittest.TestCase):
    def setUp(self):
        self.classify = cut['reconciliation_candidate']
        self.g = self.classify.__globals__
        self.generation = 'a'*32
        self.b = dict(candidate='b'*40, rollback='c'*40, sourceSHA='b'*40,
                      checkpoint='20000101T000000Z-'+self.generation,
                      guardedRollback={'fixture': True}, maintenanceBootstrap={'fixture': True})
        p = self.g['PRODUCER']
        pins = {}
        for u in p['UNITS']:
            active = u != p['WATCHDOG']
            pins[u] = dict(unit=u, active=active, invocation='d'*32,
                           mainPid='1' if active and u != p['TIMER'] else '0',
                           config={'/etc/systemd/system/'+u:'e'*64}, conditions=[])
        self.state = dict(kind='browsing-pair-first-rollout', schemaVersion=1,
                          candidate=self.b['candidate'], rollback=self.b['rollback'],
                          sourceSHA=self.b['sourceSHA'], binding=self.b,
                          bindingSha256=self.g['pin'](self.b), phase='pending',
                          direction='rollback', decision=None, intent='restart_legacy',
                          completed=list(self.g['ROLLBACK'][:4]))
        self.state['producerProgress'] = dict(schemaVersion=1,
            bindingSha256=self.state['bindingSha256'], generation=self.generation,
            pins=pins, outcomeSha256='f'*64, closed=list(p['CLOSE']),
            closeIntent=None, opened=[], openIntent=None)
        # Isolate registry derivation only. Real journal and producer validators run.
        self.binding_patch = patch.dict(self.g, {'binding':lambda reg: copy.deepcopy(self.b)})
        self.binding_patch.start()
        self.addCleanup(self.binding_patch.stop)

    def test_positive_and_no_mutation(self):
        before=copy.deepcopy(self.state)
        result=self.classify(self.state,{})
        self.assertEqual(self.state,before)
        self.assertEqual(result['status'],'PAIR_INTERRUPTED_ROLLBACK_DIAGNOSTIC')
        self.assertIs(result['effectAuthorized'],False)
        self.assertEqual(result['candidate'],self.b['candidate'])
        self.assertEqual(result['journalSha256'],self.g['pin'](before))
        self.assertEqual(result['producerOutcomeSha256'],'f'*64)

    def test_binding_drift(self):
        self.state['bindingSha256']='0'*64
        with self.assertRaises(RuntimeError): self.classify(self.state,{})

    def test_decision(self):
        self.state['decision']='rolled_back'
        with self.assertRaises(RuntimeError): self.classify(self.state,{})

    def test_opened_producer(self):
        self.state['producerProgress']['opened']=[self.g['PRODUCER']['OPEN'][0]]
        with self.assertRaises(RuntimeError): self.classify(self.state,{})

    def test_incomplete_close(self):
        self.state['producerProgress']['closed'].pop()
        with self.assertRaises(RuntimeError): self.classify(self.state,{})

    def test_wrong_intent(self):
        self.state['intent']=None
        with self.assertRaisesRegex(RuntimeError,'PAIR_RECONCILE_SCOPE'):
            self.classify(self.state,{})

if __name__=='__main__':
    unittest.main()
