import logging
import os
import pathlib
import re
import shutil
import sys
import typing
import unittest

from yt_dlp.utils import int_or_none

from .helper import (
    TestBgptpDockerHTTP,
    TestBgptpNativeHTTP,
    YdlLogger,
    TestBgptpScript,
    import_ptp,
)
with import_ptp():
    from yt_dlp_plugins.extractor.getpot_bgutil_script import (
        BgUtilScriptNodePTP,
        BgUtilScriptDenoPTP,
    )

from yt_dlp.YoutubeDL import YoutubeDL
from yt_dlp.extractor.youtube import YoutubeIE
from yt_dlp.extractor.youtube.pot.provider import PoTokenProvider

SERVER_HOME = pathlib.Path(__file__).parents[1] / 'server'


def setUpModule():
    global ydl, ie, js_runtimes
    logging.basicConfig(
        level=logging.DEBUG,
        stream=sys.stdout,
        format='[%(name)s] %(message)s')
    ydl_logger = YdlLogger()
    js_runtimes = {rt: {'path': p} for rt in ('node', 'deno') if (p := shutil.which(rt)) is not None}
    ydl = YoutubeDL({
        'verbose': True,
        'logger': ydl_logger,
        'js_runtimes': js_runtimes,
        'extractor_args': {
            'youtube': {'pot_trace': ['true']},
            'youtubepot-bgutilscript': {
                'server_home': [str(SERVER_HOME)],
                'disable_cache': ['true'],
            },
        },
    }).__enter__()
    ie = YoutubeIE(downloader=ydl)
    ie.initialize()

def tearDownModule():
    ydl.__exit__(None, None, None)


class GetIEMixin:
    @classmethod
    def _getie(cls) -> YoutubeIE:
        return ie


class TestBgptpScriptDeno(GetIEMixin, TestBgptpScript):
    @classmethod
    def _get_ptp_class(cls) -> type[PoTokenProvider]:
        return BgUtilScriptDenoPTP


class TestBgptpScriptNode(GetIEMixin, TestBgptpScript):
    @classmethod
    def _get_ptp_class(cls) -> type[PoTokenProvider]:
        return BgUtilScriptNodePTP


class TestBgptpNativeHTTPDeno(GetIEMixin, TestBgptpNativeHTTP):
    PORT = 4422
    @classmethod
    def _args(cls) -> typing.Iterable[str]:
        if 'deno' not in js_runtimes:
            raise unittest.SkipTest('deno unavailable')
        path = js_runtimes['deno']['path']

        comps = re.search(r'([\d.]+)$', cls._run_subprocess(path, '-V')).group(1)
        tup = tuple(int_or_none(comp, default=0) for comp in comps.split('.'))
        if tup < (2, 9, 8):
            raise unittest.SkipTest('deno version too low')
        escpath = str(SERVER_HOME / 'node_modules').replace(',', ',,')
        and_linux_ldd = ',/usr/bin/ldd' if sys.platform == 'linux' else ''
        return (
            path, 'run', '--allow-env', '--allow-net',
            f'--allow-ffi={escpath}', f'--allow-read={escpath}{and_linux_ldd}',
            str(SERVER_HOME / 'src' / 'main' / 'main.ts'),
            '-p', str(cls.PORT),
        )

    @classmethod
    def _start_subprocess(cls, *args, **kw):
        return super()._start_subprocess(*args, **{
            **kw,
            'env': {
                **os.environ,
                'DENO_NO_PROMPT': '1',
                'DENO_NO_UPDATE_CHECK': '1',
                'FORCE_COLOR': 'false',
                'DISABLE_SYSTEM_FONTS_LOAD': '1',
            },
        })


class TestBgptpNativeHTTPNode(GetIEMixin, TestBgptpNativeHTTP):
    PORT = 4423
    @classmethod
    def _args(cls) -> typing.Iterable[str]:
        if 'node' not in js_runtimes:
            raise unittest.SkipTest('node unavailable')
        path = js_runtimes['node']['path']

        comps = re.search(r'([\d.]+)$', cls._run_subprocess(path, '--version')).group(1)
        tup = tuple(int_or_none(comp, default=0) for comp in comps.split('.'))
        if tup < (22, 0, 0):
            raise unittest.SkipTest('node version too low')
        node_mods_path = SERVER_HOME / 'node_modules'
        js_dirname = SERVER_HOME / 'build' / 'main'
        cmd = [
            path,
            '--allow-addons',
            *(f'--allow-fs-read={str(path)}' for path in (
                node_mods_path,
                js_dirname,
                *(('/usr/bin/ldd',) if sys.platform == 'linux' else ())
            )),
        ]

        def add(ver_spec: dict[int, tuple[int, ...] | int | None] | int | tuple[int, ...], *args) -> bool:
            if isinstance(ver_spec, dict):
                _sentinel = object()
                support = ver_spec.get(tup[0], _sentinel)
                if support is _sentinel:
                    cmd.extend(args)
                    return True
                elif support is not None:
                    # do we want to recurse?
                    if not isinstance(support, tuple):
                        support = (support, )
                    if tup[1:] >= support:
                        cmd.extend(args)
                        return True
            else:
                if not isinstance(ver_spec, tuple):
                    ver_spec = (ver_spec, )
                if tup >= ver_spec:
                    cmd.extend(args)
                    return True
            return False

        add(25, '--allow-net')

        if not add({22: 13, 23: 5}, '--permission'):
            cmd.append('--experimental-permission')

        cmd.extend((str(js_dirname / 'main.js'), '-p', str(cls.PORT)))
        cls.LOGGER.debug('colon delimited node server command: ' + ':'.join(cmd))
        return cmd

    @classmethod
    def _start_subprocess(cls, *args, **kw):
        return super()._start_subprocess(*args, **{
            **kw,
            'env': {
                **os.environ,
                'DISABLE_SYSTEM_FONTS_LOAD': '1',
            },
        })


class TestBgptpDockerHTTPNode(GetIEMixin, TestBgptpDockerHTTP):
    PORT = 4424
    @classmethod
    def _get_image(cls) -> str:
        if img := os.getenv('BGPTP_NODE_DOCKER'):
            return img
        raise unittest.SkipTest('env not set for node: BGPTP_NODE_DOCKER')


class TestBgptpDockerHTTPDeno(GetIEMixin, TestBgptpDockerHTTP):
    PORT = 4425
    @classmethod
    def _get_image(cls) -> str:
        if img := os.getenv('BGPTP_DENO_DOCKER'):
            return img
        raise unittest.SkipTest('env not set for deno: BGPTP_DENO_DOCKER')


if __name__ == '__main__':
    unittest.main()
