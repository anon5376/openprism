"""Offline keychain failure contracts; every security subprocess is mocked."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "app"))
from assistant import Keychain, Providers  # noqa: E402
from core import AppError  # noqa: E402

OLD_KEY = "synthetic-old-placeholder"
NEW_KEY = "synthetic-new-placeholder"


class MockedSecurityCase(unittest.TestCase):
    def setUp(self):
        runner = patch("assistant.subprocess.run", side_effect=AssertionError("Unconfigured mocked security call"))
        self.run = runner.start()
        self.addCleanup(runner.stop)

    def assert_safe_failure(self, operation):
        with self.assertRaises(AppError) as caught:
            operation()
        self.assertEqual(caught.exception.code, "keychain_failed")
        self.assertTrue(caught.exception.message)
        self.assertNotIn(OLD_KEY, str(caught.exception))
        self.assertNotIn(NEW_KEY, str(caught.exception))


class KeychainFailureTests(MockedSecurityCase):
    def setUp(self):
        super().setUp()
        exists = patch("assistant.os.path.exists", return_value=True)
        exists.start()
        self.addCleanup(exists.stop)
        self.chain = Keychain("synthetic-test-service")

    def test_set_requires_success_and_the_intended_stored_value(self):
        cases = (("failed update with old item", 1, OLD_KEY, False),
                 ("zero status with unchanged item", 0, OLD_KEY, False),
                 ("new item not stored", 1, None, False),
                 ("successful replacement", 0, NEW_KEY, True))
        for label, status, stored, succeeds in cases:
            with self.subTest(case=label):
                def security(args, **kwargs):
                    if args[1] in ("-i", "add-generic-password"):
                        return subprocess.CompletedProcess(args, status, "", NEW_KEY if status else "")
                    if args[1] == "find-generic-password":
                        value = stored + "\n" if stored is not None and "-w" in args else ""
                        return subprocess.CompletedProcess(args, 0 if stored is not None else 44, value, "")
                    raise AssertionError("Unexpected mocked security operation")

                self.run.side_effect = security
                if succeeds:
                    self.chain.set("synthetic-provider", NEW_KEY)
                else:
                    self.assert_safe_failure(lambda: self.chain.set("synthetic-provider", NEW_KEY))

    def test_delete_reports_failure_but_allows_success_or_an_absent_item(self):
        for status in (1, 0, 44):
            with self.subTest(status=status):
                self.run.side_effect = None
                self.run.return_value = subprocess.CompletedProcess([], status, "", NEW_KEY if status == 1 else "")
                if status == 1:
                    self.assert_safe_failure(lambda: self.chain.delete("synthetic-provider"))
                else:
                    self.chain.delete("synthetic-provider")

    def test_transport_errors_are_safe_application_errors(self):
        operations = {"set": lambda: self.chain.set("synthetic-provider", NEW_KEY),
                      "get": lambda: self.chain.get("synthetic-provider"),
                      "has": lambda: self.chain.has("synthetic-provider"),
                      "delete": lambda: self.chain.delete("synthetic-provider")}
        for name, operation in operations.items():
            for error in (OSError(NEW_KEY), subprocess.TimeoutExpired("synthetic-security", 20,
                                                                    output=NEW_KEY, stderr=OLD_KEY)):
                with self.subTest(operation=name, error=type(error).__name__):
                    self.run.side_effect = error
                    self.assert_safe_failure(operation)


class ProviderDeletionFailureTests(MockedSecurityCase):
    def setUp(self):
        super().setUp()
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name) / "providers.json"
        self.keychain = Mock(spec=Keychain)
        self.keychain.has.return_value = True
        self.providers = Providers(str(self.path), self.keychain)
        row = self.providers.save({"type": "openai", "name": "Synthetic Provider",
                                   "base_url": "https://synthetic.example/v1"})
        self.provider_id = row["id"]
        self.providers.consent(self.provider_id)
        self.before = json.loads(self.path.read_text(encoding="utf-8"))

    def test_key_removal_failure_preserves_durable_provider_metadata(self):
        self.keychain.delete.side_effect = AppError("keychain_failed", "Synthetic key removal failure.")
        self.assert_safe_failure(lambda: self.providers.delete(self.provider_id))
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), self.before)
        reopened = Providers(str(self.path), self.keychain)
        self.assertEqual(reopened.get(self.provider_id), self.before[0])

    def test_metadata_store_failure_does_not_remove_the_key_or_record(self):
        with patch("assistant.os.replace", side_effect=OSError("Synthetic metadata write failure")):
            with self.assertRaises(OSError):
                self.providers.delete(self.provider_id)
        self.keychain.delete.assert_not_called()
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), self.before)

    def test_failed_removal_keeps_a_concurrent_same_instance_edit(self):
        other = self.providers.save({"type": "openai", "name": "Other synthetic provider",
                                     "base_url": "https://other.synthetic.example/v1"})
        started = threading.Event()
        errors = []

        def update_other():
            started.set()
            try:
                self.providers.save({**other, "name": "Concurrent synthetic edit"})
            except Exception as error:
                errors.append(error)

        writer = threading.Thread(target=update_other, daemon=True)

        def fail_removal(provider):
            writer.start()
            self.assertTrue(started.wait(2))
            # The other request may wait for removal's instance lock.
            raise AppError("keychain_failed", "Synthetic key removal failure.")

        self.keychain.delete.side_effect = fail_removal
        self.assert_safe_failure(lambda: self.providers.delete(self.provider_id))
        writer.join(2)
        self.assertFalse(writer.is_alive())
        self.assertEqual(errors, [])
        reopened = Providers(str(self.path), self.keychain)
        self.assertEqual(reopened.get(other["id"])["name"], "Concurrent synthetic edit")
        self.assertEqual(reopened.get(self.provider_id), self.before[0])
