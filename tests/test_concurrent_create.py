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
        self.root = pathlib.Path(temporary.name).resolve()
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

    def test_update_preserves_a_replacement_at_the_last_rename(self):
        self.path.write_bytes(b'Original document')
        expected = self.project.file_read('document.tex')['hash']
        external = self.root / 'incoming'
        incoming = b'\xef\xbb\xbfExternal edit\r\n\x00\xff'
        external.write_bytes(incoming)
        replace = core.os.replace

        def competing_replace(source, destination):
            replace(external, self.path)
            return replace(source, destination)

        with patch.object(core.os, 'replace', side_effect=competing_replace):
            with self.assertRaises(AppError) as conflict:
                self.project.file_write('document.tex', 'Local draft', expected)
        self.assertEqual(conflict.exception.code, 'stale')
        self.assertEqual(self.path.read_bytes(), incoming)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_update_yields_to_a_new_file_at_publication(self):
        self.path.write_bytes(b'First revision')
        expected = self.project.file_read('document.tex')['hash']
        link = core.os.link

        def competing_create(source, destination, **kwargs):
            if destination == str(self.path) and pathlib.Path(source).name.startswith('.openprism-tmp-'):
                with self.path.open('xb') as incoming:
                    incoming.write(b'Newer revision\r\n')
            return link(source, destination, **kwargs)

        with patch.object(core.os, 'link', side_effect=competing_create):
            with self.assertRaises(AppError) as conflict:
                self.project.file_write('document.tex', 'Local draft', expected)
        self.assertEqual(conflict.exception.code, 'stale')
        self.assertEqual(self.path.read_bytes(), b'Newer revision\r\n')
        previous, = self.root.glob('.openprism-recovery-*/document.tex')
        self.assertEqual(previous.read_bytes(), b'First revision')
        self.assertIn(str(previous), conflict.exception.message)
        self.assertEqual(self.project.file_list(), ['document.tex'])
        self.project.history_commit('Save current file')
        self.assertEqual(self.project._git('ls-files').splitlines(), ['document.tex'])

    def test_failed_publication_restores_original_and_leaves_no_temporary_files(self):
        self.path.write_bytes(b'Original bytes')
        expected = self.project.file_read('document.tex')['hash']
        link = core.os.link

        def fail_publication(source, destination, **kwargs):
            if destination == str(self.path) and pathlib.Path(source).name.startswith('.openprism-tmp-'):
                raise OSError(errno.EIO, 'Synthetic publication failure')
            return link(source, destination, **kwargs)

        with patch.object(core.os, 'link', side_effect=fail_publication):
            with self.assertRaises(AppError) as failed:
                self.project.file_write('document.tex', 'Local draft', expected)
        self.assertEqual(failed.exception.code, 'save_failed')
        self.assertEqual(self.path.read_bytes(), b'Original bytes')
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_volume_without_links_refuses_before_moving_the_document(self):
        self.path.write_bytes(b'Original bytes')
        expected = self.project.file_read('document.tex')['hash']
        with patch.object(core.os, 'link', side_effect=OSError(errno.ENOTSUP, 'Unsupported')), \
                patch.object(core.os, 'replace') as move:
            with self.assertRaises(AppError) as failed:
                self.project.file_write('document.tex', 'Local draft', expected)
        move.assert_not_called()
        self.assertEqual(failed.exception.code, 'save_failed')
        self.assertEqual(self.path.read_bytes(), b'Original bytes')
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_writer_with_file_already_open_finishes_during_publication(self):
        for third_writer in (False, True):
            with self.subTest(third_writer=third_writer):
                self.path.write_bytes(b'Loaded')
                expected = self.project.file_read('document.tex')['hash']
                link = core.os.link
                with self.path.open('r+b', buffering=0) as writer:
                    def write_during_link(source, destination, **kwargs):
                        result = link(source, destination, **kwargs)
                        if destination == str(self.path) and pathlib.Path(source).name.startswith('.openprism-tmp-'):
                            writer.seek(0)
                            writer.write(b'External edit\r\n')
                            if third_writer:
                                self.path.write_bytes(b'Third edit')
                        return result

                    with patch.object(core.os, 'link', side_effect=write_during_link):
                        with self.assertRaises(AppError) as conflict:
                            self.project.file_write('document.tex', 'Local draft', expected)
                self.assertEqual(conflict.exception.code, 'stale')
                if third_writer:
                    self.assertEqual(self.path.read_bytes(), b'Third edit')
                    previous, = self.root.glob('.openprism-recovery-*/document.tex')
                    self.assertEqual(previous.read_bytes(), b'External edit\r\n')
                    self.assertIn(str(previous), conflict.exception.message)
                else:
                    self.assertEqual(self.path.read_bytes(), b'External edit\r\n')
                    self.assertEqual(list(self.root.iterdir()), [self.path])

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
