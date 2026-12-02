"""Ordinary concurrent document writers using temporary project files only."""
import errno
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent / 'app'))
import core
from core import AppError, Project, sha256


class ConcurrentDocumentWriteTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = pathlib.Path(temporary.name)
        self.project = Project(str(self.root))
        self.path = self.root / 'document.tex'

    def test_new_document_without_conflict_is_created(self):
        digest = self.project.file_write('document.tex', 'Local document', None)
        self.assertEqual(self.path.read_text(encoding='utf-8'), 'Local document')
        self.assertEqual(digest, sha256(b'Local document'))
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ['document.tex'])

    def concurrent_write(self, expected_hash):
        make_temp = tempfile.mkstemp
        observed = []

        def writer_arrives(*args, **kwargs):
            result = make_temp(*args, **kwargs)
            self.path.write_text('Other writer document', encoding='utf-8')
            observed.append(True)
            return result

        error = None
        with patch.object(core.tempfile, 'mkstemp', side_effect=writer_arrives):
            try:
                self.project.file_write('document.tex', 'Local document', expected_hash)
            except AppError as caught:
                error = caught
        self.assertEqual(observed, [True], 'the second writer must run while the write is in progress')
        self.assertEqual((self.path.read_text(encoding='utf-8'), error.code if error else None),
                         ('Other writer document', 'stale'),
                         'the other writer’s document must survive and report a conflict')
        self.assertEqual(sorted(p.name for p in self.root.iterdir()), ['document.tex'])

    def test_create_does_not_replace_a_document_created_by_another_writer(self):
        self.concurrent_write(None)

    def test_update_does_not_replace_an_edit_made_by_another_writer(self):
        self.path.write_text('Original document', encoding='utf-8')
        expected_hash = self.project.file_read('document.tex')['hash']
        self.concurrent_write(expected_hash)

    def published_create_with_cleanup_failure(self, persistent):
        unlink = core.os.unlink
        failures = []

        def cleanup(path, *args, **kwargs):
            if pathlib.Path(path).name.startswith('.openprism-tmp-') and (persistent or not failures):
                self.assertEqual(self.path.read_text(encoding='utf-8'), 'Local document',
                                 'the synthetic cleanup fault must occur after publication')
                failures.append(True)
                raise OSError(errno.EIO, 'Synthetic post-publication cleanup failure')
            return unlink(path, *args, **kwargs)

        error, digest = None, None
        with patch.object(core.os, 'unlink', side_effect=cleanup):
            try:
                digest = self.project.file_write('document.tex', 'Local document', None)
            except OSError as caught:
                error = caught
        self.assertTrue(failures, 'the synthetic cleanup fault was exercised')
        self.assertEqual(self.path.read_text(encoding='utf-8'), 'Local document')
        self.assertIsNone(error, 'successful publication must not be reported as a failed create')
        self.assertEqual(digest, sha256(b'Local document'))
        leftovers = list(self.root.glob('.openprism-tmp-*'))
        if persistent:
            self.assertEqual(len(leftovers), 1, 'persistent cleanup failure may retain one temporary name')
            self.assertTrue(leftovers[0].samefile(self.path), 'residual name still links the published document')
        else:
            self.assertEqual(sorted(p.name for p in self.root.iterdir()), ['document.tex'])

    def test_transient_cleanup_failure_preserves_success_and_removes_temporary_name(self):
        self.published_create_with_cleanup_failure(persistent=False)

    def test_persistent_cleanup_failure_preserves_success_and_published_document(self):
        self.published_create_with_cleanup_failure(persistent=True)


if __name__ == '__main__':
    unittest.main()
