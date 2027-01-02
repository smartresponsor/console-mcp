"""Fixture regression for native filtering and authoritative D-Bus identity."""
import ctypes
import importlib.util
from pathlib import Path
import time
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"ops/ubuntu/script"))
import unittest
from unittest.mock import Mock, patch

spec=importlib.util.spec_from_file_location("visible_session",Path(__file__).resolve().parents[1]/"ops/ubuntu/script/visible-session.py")
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


def props(**changes):
    p=dict(Id="2",User="1000",Name="alex",Display=":0",Type="x11",Remote="no",
           Class="user",Active="yes",LockedHint="no",State="active",Service="gdm-password")
    p.update(changes)
    return p


class Discovery(unittest.TestCase):
    def setUp(self):
        for key,value in (("desktop_owner_uid",1000),("desktop_site",{"ownerUid":1000,"desktop":{"username":"alex"}})):
            mock=patch.object(m,key,return_value=value)
            mock.start();self.addCleanup(mock.stop)
        mock=patch.object(m,"assert_desktop_owner",side_effect=lambda:1000 if m.os.getuid()==1000 and m.os.geteuid()==1000 else (_ for _ in ()).throw(RuntimeError("Wrong owner")))
        mock.start();self.addCleanup(mock.stop)

    def fixture(self, count=89):
        paths={"2":"/org/freedesktop/login1/session/_32"}
        paths.update({"c"+str(i):"/org/freedesktop/login1/session/c"+str(i) for i in range(count-1)})
        native=Mock()
        native.classify.side_effect=lambda sid: ("x11","user",False,"active") if sid=="2" else ("tty","user",True,"active")
        logind=Mock()
        logind.inventory.return_value=paths
        logind.properties.return_value=props()
        return native,logind,paths

    def run_fixture(self,native,logind):
        with patch.object(m,"verify_environment") as verify:
            result=m.resolve(native,logind,time.monotonic()+3)
            verify.assert_called_once()
            return result

    def test_89_sessions_only_two_selected_dbus_property_calls(self):
        n,l,p=self.fixture()
        self.assertEqual(self.run_fixture(n,l),props())
        self.assertEqual(n.classify.call_count,178)
        self.assertEqual(l.inventory.call_count,2)
        self.assertEqual(l.properties.call_count,2)
        self.assertTrue(all(c.args[:2]==("2",p["2"]) for c in l.properties.call_args_list))

    def test_invalid_inventory(self):
        for ids in ([],["2","2"],["--help"],["a/b"],["c"+str(i) for i in range(513)]):
            with self.subTest(ids=ids[:3]),self.assertRaises(RuntimeError):
                m.validate_ids(ids)

    def test_ambiguous_graphical_sessions(self):
        n,l,p=self.fixture(2)
        n.classify.side_effect=None
        n.classify.return_value=("x11","user",False,"active")
        with self.assertRaisesRegex(RuntimeError,"Exactly one"):
            self.run_fixture(n,l)
        l.properties.assert_not_called()

    def test_closing_lightdm_sessions_do_not_mask_unique_login(self):
        n,l,p=self.fixture(3)
        n.classify.side_effect=lambda sid: ("x11","user",False,"active" if sid=="2" else "closing")
        l.properties.return_value=props(Service="lightdm")
        self.assertEqual(self.run_fixture(n,l)["Id"],"2")

    def test_closing_state_drift_denied(self):
        n,l,p=self.fixture(2)
        n.classify.side_effect=[("x11","user",False,"active"),("x11","user",False,"closing"),
                                ("x11","user",False,"active"),("x11","user",False,"online")]
        with self.assertRaisesRegex(RuntimeError,"inventory changed"):
            self.run_fixture(n,l)
    
    def test_selected_state_mismatch_denied(self):
        n,l,p=self.fixture(2)
        l.properties.return_value=props(State="closing")
        with self.assertRaisesRegex(RuntimeError,"state mismatch"):
            self.run_fixture(n,l)

    def test_local_default_screen_alias_only(self):
        self.assertEqual(m.normalize_x11_display(":0"),":0")
        self.assertEqual(m.normalize_x11_display(":0.0"),":0")
        self.assertEqual(m.normalize_x11_display(":12.0"),":12")
        for value in (":0.1","localhost:0","unix:0","001:0",":00",None,""):
            self.assertIsNone(m.normalize_x11_display(value))

    def test_supported_display_manager_authority(self):
        self.assertEqual(m.expected_xauthority("gdm-password"),"/run/user/1000/gdm/Xauthority")
        owner=Mock(pw_name="alex",pw_dir="/home/alex")
        with patch.object(m.pwd,"getpwuid",return_value=owner):
            self.assertEqual(m.expected_xauthority("lightdm"),"/home/alex/.Xauthority")
            owner.pw_name="other"
            with self.assertRaisesRegex(RuntimeError,"account mismatch"):
                m.expected_xauthority("lightdm")
        with self.assertRaisesRegex(RuntimeError,"Unsupported"):
            m.expected_xauthority("unknown")

    def test_native_error_never_skipped(self):
        n,l,p=self.fixture()
        n.classify.side_effect=RuntimeError("Native session property unavailable")
        with self.assertRaises(RuntimeError):
            self.run_fixture(n,l)
        l.properties.assert_not_called()

    def test_inventory_changed(self):
        n,l,p=self.fixture(2)
        l.inventory.side_effect=[p,{"2":p["2"]}]
        with self.assertRaisesRegex(RuntimeError,"inventory changed"):
            self.run_fixture(n,l)

    def test_native_classification_changed(self):
        n,l,p=self.fixture(2)
        n.classify.side_effect=[("x11","user",False,"active"),("tty","user",True,"active"),("x11","user",False,"active"),("x11","user",False,"active")]
        with self.assertRaisesRegex(RuntimeError,"inventory changed"):
            self.run_fixture(n,l)

    def test_dbus_identity_mismatch(self):
        for change in (dict(User="993"),dict(Type="wayland"),dict(Remote="yes"),dict(Class="greeter"),dict(Id="3")):
            n,l,p=self.fixture(2)
            l.properties.return_value=props(**change)
            with self.assertRaisesRegex(RuntimeError,"identity mismatch"):
                self.run_fixture(n,l)

    def test_lock_change_denied_and_locked_stable_preserved(self):
        n,l,p=self.fixture(2)
        l.properties.side_effect=[props(),props(LockedHint="yes")]
        with self.assertRaisesRegex(RuntimeError,"graphical session changed"):
            self.run_fixture(n,l)
        n,l,p=self.fixture(2)
        l.properties.return_value=props(LockedHint="yes")
        self.assertEqual(self.run_fixture(n,l)["LockedHint"],"yes")

    def test_expired_deadline(self):
        n,l,p=self.fixture()
        with self.assertRaises(TimeoutError):
            m.classify_inventory(n,p,time.monotonic()-1)
        n.classify.assert_not_called()

    def test_wrong_uid_no_bus(self):
        with patch.object(m.os,"getuid",return_value=993),patch.object(m,"Logind") as bus:
            with self.assertRaises(RuntimeError):
                m.session()
            bus.assert_not_called()

    def test_ctypes_api_memory_ownership(self):
        n=m.NativeLogin.__new__(m.NativeLogin)
        n.lib=Mock()
        n.free=Mock()
        data=ctypes.create_string_buffer(b"x11")
        def fill(raw,out):
            ctypes.cast(out,ctypes.POINTER(ctypes.c_void_p))[0]=ctypes.addressof(data)
            return 0
        n.lib.sd_session_get_type.side_effect=fill
        self.assertEqual(n.string("sd_session_get_type","2"),"x11")
        n.free.assert_called_once()
        self.assertEqual(n.free.call_args.args[0].value,ctypes.addressof(data))
        n.lib.sd_session_get_type.side_effect=None
        n.lib.sd_session_get_type.return_value=-61
        with self.assertRaises(RuntimeError):
            n.string("sd_session_get_type","2")

    def test_invalid_native_uid_or_remote_fail_closed(self):
        n=m.NativeLogin.__new__(m.NativeLogin)
        n.lib=Mock()
        n.string=Mock(return_value="x11")
        n.lib.sd_session_get_uid.return_value=-1
        with self.assertRaisesRegex(RuntimeError,"UID mismatch"):
            n.classify("2")
        def uid(raw,out):
            ctypes.cast(out,ctypes.POINTER(ctypes.c_uint))[0]=1000
            return 0
        n.lib.sd_session_get_uid.side_effect=uid
        n.lib.sd_session_is_remote.return_value=-61
        with self.assertRaisesRegex(RuntimeError,"remote status unavailable"):
            n.classify("2")


if __name__=="__main__":
    unittest.main()
