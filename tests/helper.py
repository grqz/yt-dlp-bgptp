import abc
import base64
import collections
import contextlib
import json
import logging
import re
import shutil
import subprocess
import time
import typing
import unittest
import unittest.mock

from yt_dlp.extractor.youtube import YoutubeIE
from yt_dlp.extractor.youtube.pot.provider import (
    PoTokenContext,
    PoTokenProvider,
    PoTokenRequest,
)
from yt_dlp.networking.common import Request
from yt_dlp.networking.exceptions import HTTPError, TransportError
from yt_dlp.utils import Popen

VM_ID = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
CONTENT_BINDING = 'YE7VzlLtp-4'


@contextlib.contextmanager
def import_ptp():
    with unittest.mock.patch(
        'yt_dlp.extractor.youtube.pot.provider.register_provider',
        new=lambda x: x), \
            unittest.mock.patch(
                'yt_dlp.extractor.youtube.pot.provider.register_preference'):
        yield


with import_ptp():
    from yt_dlp_plugins.extractor.bghttp import BGHTTPPTP


class YdlLogger:
    def __init__(self):
        self.logger = logging.getLogger('ydl')

    def debug(self, msg):
        if msg.startswith('[debug] '):
            self.logger.debug(msg)
        else:
            self.info(msg)

    def info(self, msg):
        self.logger.info(msg)

    def warning(self, msg):
        self.logger.warning(msg)

    def error(self, msg):
        self.logger.error(msg)


class MockIECPLogger:
    log_level = 0  # trace

    def __init__(self, logger: logging.Logger):
        self.logger = logger
        self.messages = collections.defaultdict(list)

    def _reset(self):
        self.messages.clear()

    def trace(self, message: str):
        self.logger.debug(message)

    def debug(self, message: str, *, once=False):
        self.logger.debug(message)

    def info(self, message: str, *, once=False):
        info = self.messages['info']
        if not (once and message in info):
            self.logger.info(message)
            self.messages['info'].append(message)

    def warning(self, message: str, *, once=False):
        warning = self.messages['warning']
        if not (once and message in warning):
            self.logger.warning(message)
            warning.append(message)

    def error(self, message: str, cause=None):
        self.logger.error(message)

class TestBgptpScript(unittest.TestCase, abc.ABC):
    @classmethod
    @abc.abstractmethod
    def _get_ptp_class(cls) -> type[PoTokenProvider]:
        pass

    @classmethod
    @abc.abstractmethod
    def _getie(cls) -> YoutubeIE:
        pass

    @classmethod
    def _get_settings(cls) -> dict[str, list[str]]:
        return {}

    @classmethod
    def _extra_ie_args(cls) -> dict[str, dict[str, list[str]]]:
        return {}

    @classmethod
    def setUpClass(cls):
        ptp_cls = cls._get_ptp_class()
        ie = cls._getie()
        cls.LOGGER = MockIECPLogger(logging.getLogger('ydl.' + ptp_cls.PROVIDER_NAME))
        cls.PTP = ptp_cls(ie, cls.LOGGER, cls._get_settings())
        if not cls.PTP.is_available():
            raise unittest.SkipTest(f'{ptp_cls.PROVIDER_NAME} is not available')

    def _webpo_req(
        self,
        content_binding: str,
        ctx: typing.Literal['player'] | typing.Literal['gvs'] | typing.Literal['subs'] = 'gvs',
        *,
        ip: str = '127.0.0.1',
        bypass_cache: bool = False,
        **kw,
    ) -> PoTokenRequest:
        return PoTokenRequest(
            context=PoTokenContext(ctx),
            is_authenticated=False,
            # webpo content binding uses visitor data
            visitor_data=content_binding,
            video_id=content_binding,
            internal_client_name='web',
            innertube_context={
                'client': {
                    'clientName': 'WEB',
                    'clientVersion': '2.20261206.00.00',
                    'remoteHost': ip,
                },
                'request': {},
                'user': {},
            },
            bypass_cache=bypass_cache,
            **kw)

    def _check_urlsafe_b64(self, b64: str, blen: int | None = None):
        self.assertIsNotNone(re.fullmatch(r'[a-zA-Z\d_\-]+={,2}', b64))
        if blen is not None:
            self.assertEqual(len(b64), blen)
        decoded = base64.urlsafe_b64decode(b64)
        self.assertEqual(
            base64.urlsafe_b64encode(decoded),
            b64.encode())

    def test_invalid_vm_id(self):
        self.assertDictEqual(
            json.loads(self.PTP._real_send_req(
                json.dumps({
                    'vmId': 3,
                    'contentBinding': CONTENT_BINDING,
                }).encode(),
                self._webpo_req('dummy binding')).decode()), {
                'vmId': 3,
                'state': 0,
                'error': 'Invalid vmId',
            })

    def test_invalid_content_binding(self):
        self.assertDictEqual(
            json.loads(self.PTP._real_send_req(
                json.dumps({
                    'vmId': VM_ID,
                    'contentBinding': 67,
                }).encode(),
                self._webpo_req('dummy binding')).decode()), {
                'vmId': VM_ID,
                'state': 0,
                'error': 'Invalid contentBinding',
            })

    def test_no_work_done(self):
        self.assertDictEqual(
            json.loads(self.PTP._real_send_req(
                json.dumps({
                    'vmId': VM_ID,
                    'contentBinding': CONTENT_BINDING,
                }).encode(),
                self._webpo_req('dummy binding')).decode()), {
                'vmId': VM_ID,
                'state': 0,
                'error': 'Error: No work done due to insufficient information provided',
            })

    def tearDown(self):
        self.LOGGER._reset()
        self.assertEqual(len(self.LOGGER.messages['warning']), 0)

    def test_b64_format(self):
        pot = self.PTP.request_pot(self._webpo_req(CONTENT_BINDING, 'player')).po_token
        self.assertIn(
            'Generating a player PO Token for web client',
            self.LOGGER.messages['info'])
        # self._check_urlsafe_b64(pot, 120)
        self._check_urlsafe_b64(pot)
        self.assertTrue(pot.startswith('Ml'))  # video id

    def test_visitor_data(self):
        pot = self.PTP.request_pot(self._webpo_req(
            'Cgs3WjBZYnRWWTBTQij57ujYBjIKCgJOWhIEGgAgXmKrAgqoAkN0c0JDQVVTalFFQk'
            'RCNlBESHUxWE9JS1ZpWTNGcG9vSWJtRE9tOUVXaWtzUVhnTTZLaHdNTXhZSlMtdTlj'
            'OG45ZGpZYXJTckdYbUgtSF94YlNUUk50cWstT1h6QWthRlNQbVBxbkNiZG1RMEx4MG'
            'FaU1Zra0c5UlpxLWZjM2FzVFN1M2ozNkppZTh3eVNVcWQyTDdIbHNURGlNenctV2pQ'
            'cHRYX3BqanZtOTVEalQtQ1EzNDFWUERicFZaWE45NTZpaWhXcWNvQlRKRkFSeFk5V2'
            '9nZ194bXVNSUJKWFpjenBPajd3SzQybmlYLTI0MEN1ZzE4NnBUQU1SeDVMckZNR0F1'
            'SnV3UWl4anlPZklWMTlXSi1oQ0tkMnVFc0JSSlh3N2FlWm9F')).po_token
        self.assertIn(
            'Generating a gvs PO Token for web client',
            self.LOGGER.messages['info'])
        self._check_urlsafe_b64(pot)

    @classmethod
    def tearDownClass(cls):
        cls.PTP.close()

class TestBgptpHTTP(TestBgptpScript, abc.ABC):
    PORT: int
    @classmethod
    def _get_ptp_class(cls) -> type[PoTokenProvider]:
        return BGHTTPPTP

    @classmethod
    def _get_settings(cls) -> dict[str, list[str]]:
        return {'base_url': [cls.BASE_URL]}

    @classmethod
    def _send(
        cls,
        path: str,
        timeout: int | float = 0.5,
        headers: dict[str, str] | None = None,
        data: bytes | None = None,
    ) -> bytes:
        return cls.PTP.ie._downloader.urlopen(Request(
            f'{cls.BASE_URL}{path}',
            extensions={'timeout': timeout},
            proxies={'all': None},
            headers=headers,
            data=data)).read()

    @classmethod
    @abc.abstractmethod
    def startServer(cls) -> None:
        pass

    @classmethod
    @abc.abstractmethod
    def killServer(cls) -> None:
        pass

    @classmethod
    def setUpClass(cls) -> None:
        cls.BASE_URL = f'http://127.0.0.1:{cls.PORT}'
        super().setUpClass()
        cls.startServer()
        timeout = time.time() + 5
        while True:
            try:
                time.sleep(0.5)
                resp = cls._send('/ping', timeout=0.5).decode()
            except TransportError as e:
                if time.time() > timeout:
                    raise TimeoutError('timeout waiting for the server to be up')
                logging.warning(f'/ping failed({e}), retrying')
            else:
                logging.info(resp)
                break

    def test_415(self):
        with self.assertRaisesRegex(HTTPError, r'HTTP Error 415: Unsupported Media Type'):
            self._send('/mint', data=b'vmId=3')

    @classmethod
    def tearDownClass(cls) -> None:
        logging.info(cls._send('/ping').decode())
        cls.killServer()
        super().tearDownClass()

    @classmethod
    def _start_subprocess(cls, *args, **kw) -> Popen:
        return Popen(args, **{
            'stdout': subprocess.PIPE,
            **kw,
            'stdin': subprocess.DEVNULL,
            'text': True,
        })

    @classmethod
    def _wait_subprocess(cls, proc: Popen, *args: str):
        with proc:
            stdout, _ = proc.communicate_or_kill()
            if proc.returncode:
                raise subprocess.CalledProcessError(proc.returncode, args, output=stdout)
            if not stdout:
                return stdout
            return stdout.strip()

    @classmethod
    def _run_subprocess(cls, *args, **kw):
        return cls._wait_subprocess(cls._start_subprocess(*args, **kw), *args)


class TestBgptpNativeHTTP(TestBgptpHTTP, abc.ABC):
    @classmethod
    @abc.abstractmethod
    def _args(cls) -> typing.Iterable[str]:
        pass

    @classmethod
    def startServer(cls):
        cls._PROC = cls._start_subprocess(*cls._args(), stderr=subprocess.PIPE).__enter__()

    @classmethod
    def killServer(cls) -> None:
        cls._PROC.terminate()
        _, stderr = cls._PROC.communicate_or_kill(timeout=1)
        assert 'Not implemented: HTMLCanvasElement\'s' not in stderr
        cls.LOGGER.trace(stderr)
        cls._PROC.__exit__(None, None, None)



class TestBgptpDockerHTTP(TestBgptpNativeHTTP, abc.ABC):
    @classmethod
    @abc.abstractmethod
    def _get_image(cls) -> str:
        pass

    @classmethod
    def _args(cls) -> typing.Iterable[str]:
        docker = shutil.which('docker')
        if docker is None:
            raise unittest.SkipTest('docker not found')
        return (
            docker, 'container', 'run',
            '--publish', f'127.0.0.1:{cls.PORT}:4421/tcp',
            '--rm', cls._get_image(),
        )
