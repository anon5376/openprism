"""Recoverable project deletion through the real local HTTP boundary."""
import errno
import http.client
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'app'))
import server
from core import AppError, Project


def snapshot(root):
    return {str(p.relative_to(root)): p.read_bytes() for p in Path(root).rglob('*') if p.is_file()}


class ProjectDeletionTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.app = server.App(str(self.root / 'home'), str(self.root / 'projects'), 0)
        self.other = self.make_project(self.root / 'projects' / 'Keep me')
        self.target = self.make_project(self.root / 'projects' / 'Delete me')
        self.app.open_project(str(self.other))
        handler = type('DeletionHandler', (server.Handler,), {'app': self.app})
        self.httpd = server.ThreadingHTTPServer(('127.0.0.1', 0), handler)
        self.app.port = self.httpd.server_port
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.close_server)

    def close_server(self):
        self.httpd.shutdown()
        self.thread.join(3)
        self.httpd.server_close()

    def make_project(self, root):
        root.mkdir(parents=True)
        (root / 'main.tex').write_text('Synthetic document\n')
        Project(str(root)).history_commit('Synthetic retained version')
        (root / '.openprism').mkdir(exist_ok=True)
        (root / '.openprism' / 'retained.bin').write_bytes(b'\x00\xffcomplete hidden bytes')
        return root

    def call(self, route, body=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.app.port, timeout=5)
        try:
            conn.request('POST', '/api/' + route, json.dumps(body or {}),
                         {'Content-Type': 'application/json', 'X-OpenPrism-Token': self.app.token})
            response = conn.getresponse()
            return response.status, response.read()
        finally:
            conn.close()

    def rows(self):
        status, body = self.call('state')
        self.assertEqual(status, 200)
        return json.loads(body)['projects']

    def test_default_and_remembered_folders_move_with_every_file_and_history(self):
        external = self.make_project(self.root / 'external')
        self.app.open_project(str(external))
        for target in (self.target, external):
            with self.subTest(target=target.name):
                before, other = snapshot(target), snapshot(self.other)
                status, body = self.call('project/delete', {'path': str(target)})
                self.assertEqual(status, 200, body)
                result = json.loads(body)
                trash = Path(result['trash_path'])
                self.assertTrue(trash.is_relative_to(self.root / 'home' / 'Trash'))
                self.assertFalse(target.exists())
                self.assertEqual(snapshot(trash), before)
                self.assertEqual(Project(str(trash)).history_list()[0]['message'], 'Synthetic retained version')
                self.assertEqual(snapshot(self.other), other)
                self.assertNotIn(str(target), [r['path'] for r in self.rows()])
                restarted = server.App(self.app.home, self.app.projects_dir, 0)
                self.assertNotIn(str(target), [r['path'] for r in restarted.project_rows()])
                self.assertNotIn(str(target), self.app.projects)

    def test_move_failure_preserves_original_bytes_registry_and_listing(self):
        self.app.open_project(str(self.target))
        before, rows = snapshot(self.target), self.rows()
        recent = (self.root / 'home' / 'recent.json').read_bytes()
        for code in (errno.EIO, errno.EXDEV):
            with self.subTest(errno=code):
                with patch.object(server.os, 'rename', side_effect=OSError(code, 'Injected ordinary move failure')):
                    status, body = self.call('project/delete', {'path': str(self.target)})
                self.assertEqual(status, 400, body)
                self.assertEqual(json.loads(body)['error']['code'], 'move_failed')
                self.assertEqual(snapshot(self.target), before)
                self.assertEqual(self.rows(), rows)
                self.assertEqual((self.root / 'home' / 'recent.json').read_bytes(), recent)
                self.assertIn(str(self.target), self.app.projects)

    def test_app_home_and_its_container_are_refused_without_touching_storage(self):
        for kind in ('home', 'container'):
            with self.subTest(folder=kind):
                storage = self.root / f'{kind}-storage'
                app = server.App(str(storage / 'home'), self.app.projects_dir, self.httpd.server_port)
                self.httpd.RequestHandlerClass.app = self.app = app
                target = Path(app.home) if kind == 'home' else storage
                app.open_project(str(target))
                rows = self.rows()
                before = snapshot(self.root)
                self.assertFalse(Path(app.trash_dir).exists())
                status, body = self.call('project/delete', {'path': str(target)})
                self.assertEqual(status, 400, body)
                self.assertEqual(json.loads(body)['error']['code'], 'project_contains_data')
                self.assertTrue(snapshot(self.root) == before, 'original projects or app-storage bytes changed')
                self.assertEqual(self.rows(), rows)
                self.assertFalse(Path(app.trash_dir).exists(), 'refusal must not create OpenPrism Trash')

    def test_selected_running_compile_is_busy_and_other_project_is_untouched(self):
        self.app.open_project(str(self.target))
        project = self.app.projects[str(self.target)]
        before = snapshot(self.target)
        project.compile_lock.acquire()
        try:
            status, body = self.call('project/delete', {'path': str(self.target)})
            self.assertEqual(status, 400, body)
            self.assertEqual(json.loads(body)['error']['code'], 'busy')
            self.assertEqual(snapshot(self.target), before)
            self.assertFalse(self.app.projects[str(self.other)].compile_lock.locked())
        finally:
            project.compile_lock.release()

    def test_unrecognized_regular_folder_is_not_moved(self):
        unknown = self.make_project(self.root / 'unrecognized')
        before = snapshot(unknown)
        status, body = self.call('project/delete', {'path': str(unknown)})
        self.assertEqual(status, 400, body)
        self.assertEqual(json.loads(body)['error']['code'], 'not_found')
        self.assertEqual(snapshot(unknown), before)

    def test_parent_of_another_listed_project_is_not_moved(self):
        parent = self.root / 'projects'
        self.app.open_project(str(parent))
        before = snapshot(parent)
        status, body = self.call('project/delete', {'path': str(parent)})
        self.assertEqual(status, 400, body)
        self.assertEqual(json.loads(body)['error']['code'], 'project_contains_data')
        self.assertEqual(snapshot(parent), before)

    def test_compile_handle_obtained_before_move_cannot_recreate_deleted_folder(self):
        self.app.open_project(str(self.target))
        project = self.app.projects[str(self.target)]
        ready, release = threading.Event(), threading.Event()
        errors = []
        def engine():
            ready.set()
            if not release.wait(5):
                raise AssertionError('test did not release compile')
            return 'synthetic-engine'
        def compile_later():
            try:
                project.compile('main.tex')
            except AppError as error:
                errors.append(error.code)
        with patch('core.find_engine', side_effect=engine), patch.object(project, '_compile') as work:
            thread = threading.Thread(target=compile_later)
            thread.start()
            try:
                self.assertTrue(ready.wait(3))
                status, body = self.call('project/delete', {'path': str(self.target)})
            finally:
                release.set()
                thread.join(5)
            self.assertEqual(status, 200, body)
            self.assertFalse(thread.is_alive())
            work.assert_not_called()
            self.assertEqual(errors, ['not_open'])
            self.assertFalse(self.target.exists())


class ProjectDeletionUiTests(unittest.TestCase):
    def test_cancel_confirmation_and_failure_feedback(self):
        import subprocess
        script = Path(__file__).with_name('project_deletion.mjs')
        result = subprocess.run(['node', '--test', str(script)], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
