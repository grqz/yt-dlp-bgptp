from __future__ import annotations

import abc
import contextlib
import functools
import os
import pathlib
import re
import subprocess
import sys
import sysconfig
import typing

from yt_dlp.extractor.youtube.pot.provider import (
    PoTokenProviderError,
    PoTokenRequest,
    register_preference,
    register_provider,
)
from yt_dlp.utils import Popen, int_or_none, shell_quote
from yt_dlp.utils.traversal import traverse_obj

from yt_dlp_plugins.extractor.bgptp import BGPTPBase

T = typing.TypeVar('T')

_FALLBACK_PATHEXT = ('.COM', '.EXE', '.BAT', '.CMD')


# Copied from https://github.com/yt-dlp/yt-dlp/blob/74783ff0fa868813bbecce7f9ba6e1c964e4ca8d/yt_dlp/utils/_jsruntime.py#L16-L64
# NOTE: keep in sync with upstream
def _find_exe(basename: str) -> str:
    # Check in Python "scripts" path, e.g. for pipx-installed binaries
    binary = os.path.join(
        sysconfig.get_path('scripts'),
        basename + sysconfig.get_config_var('EXE'))
    if os.access(binary, os.F_OK | os.X_OK) and not os.path.isdir(binary):
        return binary

    if os.name != 'nt':
        return basename

    paths: list[str] = []

    # binary dir
    if getattr(sys, 'frozen', False):
        paths.append(os.path.dirname(sys.executable))
    # cwd
    paths.append(os.getcwd())
    # PATH items
    if path := os.environ.get('PATH'):
        paths.extend(filter(None, path.split(os.path.pathsep)))

    pathext = os.environ.get('PATHEXT')
    if pathext is None:
        exts = _FALLBACK_PATHEXT
    else:
        exts = tuple(ext for ext in pathext.split(os.pathsep) if ext)

    visited = set()
    for path in map(os.path.realpath, paths):
        normed = os.path.normcase(path)
        if normed in visited:
            continue
        visited.add(normed)

        for ext in exts:
            binary = os.path.join(path, f'{basename}{ext}')
            if os.access(binary, os.F_OK | os.X_OK) and not os.path.isdir(binary):
                return binary

    return basename


def _determine_runtime_path(path, basename):
    if not path:
        return _find_exe(basename)
    if os.path.isdir(path):
        return os.path.join(path, basename)
    return path


class BGScriptPTPBase(BGPTPBase, abc.ABC):
    # @napi-rs/canvas; dropped at init time unless node 22
    _LDD_IF_LINUX = ('/usr/bin/ldd', ) if sys.platform == 'linux' else ()

    @staticmethod
    def _jsrt_vsn_tup(v: str) -> tuple[int, ...]:
        return tuple(int_or_none(x, default=0) for x in v.split('.'))

    def __init_subclass__(cls):
        super().__init_subclass__()
        pref = cls._JSRT_PREF
        register_preference(cls)(lambda provider, request: pref)

    _SCRIPT_BASENAME: str
    _JSRT_NAME: str  # Name of the JS Runtime shown in logs
    _JSRT_EXEC: str  # Name of the executable, and the name used in yt-dlp
    _JSRT_VSN_REGEX: str
    _JSRT_MIN_VER: tuple[int, ...]
    _JSRT_PREF: int

    @abc.abstractmethod
    def _script_path_impl(self) -> typing.Iterable[str]:
        pass

    def _jsrt_args(
        self,
        reads: tuple[str, ...] = (),
        writes: tuple[str, ...] = (),
    ) -> typing.Iterable[str]:
        return ()

    def _jsrt_envs(self) -> dict[str, str]:
        return {
            **os.environ,
            # @napi-rs/canvas
            'DISABLE_SYSTEM_FONTS_LOAD': '1',
            'TZ': 'America/New_York',
        }

    def _jsrt_path_impl(self) -> str | None:
        jsrt_info = self.ie.get_param('js_runtimes').get(self._JSRT_EXEC)
        if jsrt_info is None:
            return None
        jsrt_path = _determine_runtime_path(
            traverse_obj(jsrt_info, 'path'), self._JSRT_EXEC)

        try:
            output = self._run_and_strip(jsrt_path, '--version', timeout=5)
        except PoTokenProviderError as e:
            self.logger.debug(
                f'Failed to check {self._JSRT_NAME} version: {e}', once=True)
            return None

        if mobj := re.search(self._JSRT_VSN_REGEX, output):
            if self._jsrt_has_support(mobj.group(1)):
                return jsrt_path

        self.logger.debug(
            f'Failed to check {self._JSRT_NAME} version.'
            f'Version regex match failed. Process output:\n{output}', once=True)
        return None

    def _jsrt_has_support(self, v: str) -> bool:
        self._jsrt_version = self._jsrt_vsn_tup(v)
        if self._jsrt_version >= self._JSRT_MIN_VER:
            self.logger.trace(f'{self._JSRT_NAME} version: {v}')
            return True
        else:
            min_vsn_str = '.'.join(map(str, self._JSRT_MIN_VER))
            self.logger.debug(
                f'{self._JSRT_NAME} version too low. '
                f'(got {v}, but at least {min_vsn_str} is required)', once=True)
            return False

    @functools.cached_property
    def _script_path(self) -> str:
        return os.path.join(self._server_home, *self._script_path_impl())

    @functools.cached_property
    def _jsrt_path(self) -> str | None:
        return self._jsrt_path_impl()

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._check_script = functools.cache(self._check_script_impl)
        self._subproc: Popen | None = None
        self._jsrt_version: tuple[int, ...]

    def _script_config_arg_multi(self, key: str, default: T = (), *, casesense=True) -> list[str] | T:
        return self.ie._configuration_arg(
            ie_key='youtubepot-bgscript', key=key, default=default, casesense=casesense)

    def _script_config_arg(self, key: str, default: T = None, *, casesense=True) -> str | T:
        return self._script_config_arg_multi(key, default=(default,), casesense=casesense)[0]

    @staticmethod
    def _resolve_script_path(*ps: str):
        # realpath resolves symlinks and internally calls abspath
        return os.path.realpath(
            os.path.expanduser(os.path.expandvars(os.path.join(*ps))))

    def _relative_server_home(self) -> str | None:
        with contextlib.suppress(Exception):
            plugin = pathlib.Path(__file__).resolve().parents[2]
            if plugin.name != 'plugin':
                return None
            server = plugin.parent / 'server'
            if server.exists():
                return str(server)
        return None

    @functools.cached_property
    def _server_home(self) -> str:
        if server_home := self._script_config_arg('server_home'):
            return self._resolve_script_path(server_home)

        if server_home := self._relative_server_home():
            return server_home

        default_home = self._resolve_script_path('~', 'yt-dlp-bgptp', 'server')
        self.logger.debug(
            f'No server_home passed or relative server home found, '
            f'defaulting to {default_home}')
        return default_home

    # Follow XDG Base Directory Specification: https://specifications.freedesktop.org/basedir-spec/latest/
    @classmethod
    def script_dir(cls, dir_type: str) -> str:
        if (xdg_cache := os.getenv(f'XDG_{dir_type.upper()}_HOME')) is not None:
            return cls._resolve_script_path(xdg_cache, 'yt-dlp-bgptp')

        return cls._resolve_script_path('~', f'.{dir_type}', 'yt-dlp-bgptp')

    def is_available(self) -> bool:
        return self._check_script(self._script_path)

    def _run_and_strip(self, *args: str, timeout: int | float | None = None, **kw) -> str:
        args_str = shell_quote(args)
        try:
            self.logger.debug(f'Executing command: {args_str}')
            output, _, returncode = Popen.run(
                args, env=self._jsrt_envs(), timeout=timeout,
                text=kw.pop('text', True),
                stdin=kw.pop('stdin', subprocess.DEVNULL),
                cwd=self._server_home,
                stdout=subprocess.PIPE, **kw)
            if returncode:
                raise subprocess.CalledProcessError(returncode, args, output=output)
            return output.strip()
        except subprocess.TimeoutExpired as e:
            raise PoTokenProviderError(
                f'Timeout expired running {args_str}. '
                f'The {self._JSRT_NAME} process did not finish in {e.timeout} seconds.'
                + (f' Process stdout:\n{e.output}' if e.output else ''))
        except subprocess.CalledProcessError as e:
            raise PoTokenProviderError(
                f'Error running {args_str}. '
                f'{self._JSRT_NAME} returned {e.returncode} exit status.'
                + (f' Process stdout:\n{e.output}' if e.output else ''))
        except FileNotFoundError:
            raise PoTokenProviderError(
                f'{self._JSRT_NAME} executable not found. Please ensure {self._JSRT_NAME} is '
                f'installed and available in PATH or passed to yt-dlp with --js-runtimes.',
                expected=True)
        except Exception as e:
            raise PoTokenProviderError(
                f'Error running {args_str} (caused by {e!r}).')

    def _check_script_impl(self, script_path) -> bool:
        if not os.path.isfile(script_path):
            self.logger.debug(
                f"Script path doesn't exist: {script_path}", once=True)
            return False
        if not self._jsrt_path:
            return False

        try:
            version = self._run_and_strip(
                self._jsrt_path, *self._jsrt_args(reads=self._LDD_IF_LINUX),
                self._script_path, '--version', timeout=30)
            if not version:
                raise ValueError('empty output')
        except Exception as e:
            self.logger.warning(f'Could not get script version: {e}')
            return False

        return self._check_version(version, name='script')

    def _real_send_req(self, req: bytes, request: PoTokenRequest) -> bytes:
        assert b'\n' not in req, 'serialised request contains the newline character'
        for i in range(2):
            subproc = self._ensure_subproc()
            try:
                subproc.stdin.write(req + b'\n')
                subproc.stdin.flush()
                resp = subproc.stdout.readline().strip()
                if not resp:
                    raise BrokenPipeError('reached script EOF')
                return resp
            except (BrokenPipeError, OSError):
                self._shutdown_subproc()
                if i:
                    raise
        assert False, 'unreachable'

    def _shutdown_subproc(self):
        if self._subproc:
            self.logger.trace('shutting down subprocess')
            out, err = self._subproc.communicate_or_kill(timeout=4)  # eMudhra.getPrivateKey()
            if out:
                self.logger.warning(f'got extra output of {len(out)} bytes')
            if b'Not implemented: HTMLCanvasElement\'s' in err:
                self.logger.warning('canvas absent! check your installation')
            if b'disabling potato' in err:
                self.logger.info('forced potato=false')
            self.logger.trace(f'script stderr: {err.decode()}')
            if self._subproc.returncode:
                self.logger.warning(f'non-zero return code: {self._subproc.returncode}')
            self._subproc.__exit__(None, None, None)
            self._subproc = None

    def _ensure_subproc(self) -> Popen:
        if self._subproc is not None and self._subproc.poll() is not None:  # terminated
            self._shutdown_subproc()
        if self._subproc is None:
            config_dir, cache_dir = self.script_dir('config'), self.script_dir('cache')
            enable_cache = self._script_config_arg(
                'enable_cache', default='false', casesense=False) != 'false'
            additional_reads = self._script_config_arg_multi('perm_fs_read')
            additional_writes = self._script_config_arg_multi('perm_fs_write')
            if enable_cache or additional_reads or additional_writes:
                self.logger.warning(
                    'You have enabled enable_cache, perm_fs_read or perm_fs_write extractor args '
                    'for the POT provider. They are developer options intended for debugging.\n'
                    '        If you experience any issues while using these options, '
                    'DO NOT open a bug report', once=True)
            os.makedirs(config_dir, exist_ok=True)

            additional_rw = ()
            if enable_cache:
                additional_rw = (cache_dir,)
                os.makedirs(cache_dir, exist_ok=True)

            args = [
                self._jsrt_path,
                *self._jsrt_args(reads=(
                    config_dir,
                    *self._LDD_IF_LINUX,
                    *additional_reads,
                    *additional_rw,
                ), writes=(
                    *additional_writes,
                    *additional_rw,
                )),
                self._script_path,
                '--config-dir', config_dir,
            ]
            if enable_cache:
                args.extend(('--cache-dir', cache_dir))

            self.logger.trace(f'starting subprocess: {shell_quote(args)}')

            self._subproc = Popen(
                args, env=self._jsrt_envs(), stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                cwd=self._server_home).__enter__()
        return self._subproc

    def close(self):
        self._shutdown_subproc()


@register_provider
class BGScriptNodePTP(BGScriptPTPBase):
    PROVIDER_NAME = 'bgptp:script-node'
    _SCRIPT_BASENAME = 'cli.js'
    _JSRT_NAME = 'Node.js'
    _JSRT_EXEC = 'node'
    _JSRT_VSN_REGEX = r'^v(\d+(?:\.\d+)+)'
    _JSRT_MIN_VER = (22, 0, 0)
    _JSRT_PREF = 10

    def _script_path_impl(self) -> typing.Iterable[str]:
        return 'build', 'main', 'cli.js'

    def _jsrt_args(
        self,
        reads: tuple[str, ...] = (),
        writes: tuple[str, ...] = (),
    ) -> typing.Iterable[str]:
        node_mods_path = os.path.join(self._server_home, 'node_modules')
        cmd = [
            '--allow-addons',  # dropped at init time unless node 22
            *(f'--allow-fs-read={path}' for path in (
                *reads,
                node_mods_path,
                os.path.join(self._server_home, 'build', 'main'),
            )),
            *(f'--allow-fs-write={path}' for path in writes),
        ]

        def add(ver_spec: dict[int, tuple[int, ...] | int | None] | int | tuple[int, ...], *args) -> bool:
            if isinstance(ver_spec, dict):
                _sentinel = object()
                support = ver_spec.get(self._jsrt_version[0], _sentinel)
                if support is _sentinel:
                    cmd.extend(args)
                    return True
                elif support is not None:
                    if not isinstance(support, tuple):
                        support = (support, )
                    if self._jsrt_version[1:] >= support:
                        cmd.extend(args)
                        return True
            else:
                if not isinstance(ver_spec, tuple):
                    ver_spec = (ver_spec, )
                if self._jsrt_version >= ver_spec:
                    cmd.extend(args)
                    return True
            return False

        add(25, '--allow-net')
        if not add({22: 13, 23: 5}, '--permission'):
            cmd.append('--experimental-permission')
        return cmd


@register_provider
class BGScriptDenoPTP(BGScriptPTPBase):
    PROVIDER_NAME = 'bgptp:script-deno'
    _JSRT_NAME = 'Deno'
    _JSRT_EXEC = 'deno'
    _JSRT_VSN_REGEX = r'^deno (\d+(?:\.\d+)+)'
    _JSRT_MIN_VER = (2, 9, 8)
    _JSRT_PREF = 20

    def _script_path_impl(self) -> typing.Iterable[str]:
        return 'src', 'main', 'cli.ts'

    def _jsrt_args(
        self,
        reads: tuple[str, ...] = (),
        writes: tuple[str, ...] = (),
    ) -> typing.Iterable[str]:
        def escpath(*strs: str):
            return ','.join(s.replace(',', ',,') for s in strs)
        node_mods_path = os.path.join(self._server_home, 'node_modules')
        args = [
            'run', '--allow-env',
            '--allow-net=www.google.com',  # for interp js
            f'--allow-ffi={escpath(node_mods_path)}',
            f'--allow-read={escpath(*reads, node_mods_path)}',
        ]
        if writes:
            args.append(f'--allow-write={escpath(*writes)}')
        return args

    def _jsrt_envs(self) -> dict[str, str]:
        return {
            **super()._jsrt_envs(),
            'DENO_NO_PROMPT': '1',
            'DENO_NO_UPDATE_CHECK': '1',
            'FORCE_COLOR': 'false',
        }


__all__ = [
    BGScriptNodePTP.__name__,
    BGScriptDenoPTP.__name__,
]
