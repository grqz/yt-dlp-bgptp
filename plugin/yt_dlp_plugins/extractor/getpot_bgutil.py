from __future__ import annotations

__version__ = '0.0.2'

import abc
import hashlib
import json
import os
import secrets
from typing import TypeVar

from yt_dlp.extractor.youtube.pot.provider import (
    PoTokenContext,
    PoTokenProvider,
    PoTokenProviderError,
    PoTokenProviderRejectedRequest,
    PoTokenRequest,
    PoTokenResponse,
)
from yt_dlp.extractor.youtube.pot.utils import WEBPO_CLIENTS, get_webpo_content_binding
from yt_dlp.networking.common import Request
from yt_dlp.utils.traversal import traverse_obj

T = TypeVar('T')


class BgUtilPTPBase(PoTokenProvider, abc.ABC):
    PROVIDER_VERSION = __version__
    BUG_REPORT_LOCATION = 'https://github.com/grqz/yt-dlp-bgptp/issues'
    _SUPPORTED_EXTERNAL_REQUEST_FEATURES = None
    _SUPPORTED_CLIENTS = WEBPO_CLIENTS
    _SUPPORTED_CONTEXTS = (
        PoTokenContext.GVS,
        PoTokenContext.PLAYER,
        PoTokenContext.SUBS,
    )
    _GETPOT_TIMEOUT = 20.0
    # hardcoded API key that has been used by youtube for years
    REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo'

    def _info_and_raise(self, msg, raise_from=None):
        self.logger.info(msg)
        raise PoTokenProviderRejectedRequest(msg) from raise_from

    def _warn_and_raise(self, msg, once=True, raise_from=None):
        self.logger.warning(msg, once=once)
        raise PoTokenProviderRejectedRequest(msg) from raise_from

    def _script_config_arg(self, key: str, default: T = None, *, casesense=True) -> str | T:
        return self.ie._configuration_arg(
            ie_key='youtubepot-bgutilscript', key=key, default=[default], casesense=casesense)[0]

    @staticmethod
    def _resolve_script_path(*ps: str):
        # realpath resolves symlinks and internally calls abspath
        return os.path.realpath(
            os.path.expanduser(os.path.expandvars(os.path.join(*ps))))

    def _script_path_provided(self) -> str | None:
        if server_home := self._script_config_arg('server_home'):
            return self._resolve_script_path(server_home)

        return None

    def _check_version(self, got_version: str, *, default='unknown', name, throw=False) -> bool:
        def _major(version):
            return version.split('.', 1)[0]

        if got_version != self.PROVIDER_VERSION:
            self.logger.warning(
                f'The provider plugin and the {name} are on different versions, '
                f'this may cause compatibility issues. '
                f'Please ensure they are on the same version. '
                f'Otherwise, help will NOT be provided for any issues that arise. '
                f'(plugin: {self.PROVIDER_VERSION}, {name}: {got_version or default})',
                once=True)

        if not got_version or _major(got_version) != _major(self.PROVIDER_VERSION):
            msg = (
                f'Plugin and {name} major versions are mismatched. '
                f'Update both the plugin and the {name} to the same version to proceed.')
            self.logger.warning(msg, once=True)
            if throw:
                raise PoTokenProviderError(msg, expected=True)
            return False
        return True

    def _real_request_pot(
        self,
        request: PoTokenRequest,
    ) -> PoTokenResponse:
        content_binding, _ = get_webpo_content_binding(request)
        if content_binding is None:
            raise PoTokenProviderRejectedRequest('Could not get WebPO content binding')

        webpage = request.video_webpage
        if not webpage:
            if False and request.internal_client_name == 'web_music':  # TODO: test?
                self._warn_and_raise(
                    'BotGuard challenges could not be obtained from the webpage, '
                    'a PO Token cannot be generated because InnerTube challenges '
                    'are currently broken for the web_music client. ')
            else:
                webpage = self._request_webpage(
                    Request('https://www.youtube.com'),
                    pot_request=request).read().decode()

        r_host = traverse_obj(request.innertube_context, ('client', 'remoteHost'))
        vm_id = hashlib.sha384(json.dumps([
            r_host,
            request.request_source_address,
            request.request_proxy,
        ]).encode()).hexdigest() if r_host else secrets.token_hex(48)

        # used for test
        self.logger.info(
            f'Generating a {request.context.value} PO Token for '
            f'{request.internal_client_name} client')

        req = {
            'vmId': vm_id,
            'contentBinding': content_binding,
            'webpage': webpage,
            'bypassCache': request.bypass_cache,
        }

        dbg_resps = []
        for i in range(2):
            resp = self._send_req(req, request)
            dbg_resps.append(resp)

            if error_msg := resp.get('error'):
                raise PoTokenProviderError('server reported ' + error_msg)
            if pot := resp.get('poToken'):
                return PoTokenResponse(po_token=pot)
            if not i:
                if snap := resp.get('snapshot'):
                    req.update(self._generate_it(request, snap))
                req.pop('bypassCache')  # the cache should've been updated
        raise PoTokenProviderError(
            f'Did not get a poToken in two iterations. '
            f'Responses: {dbg_resps}')

    def _generate_it(self, request: PoTokenRequest, snapshot: str) -> dict[str, str | int]:
        resp = self._request_webpage(Request(
            'https://jnn-pa.googleapis.com/$rpc/google.internal.waa.v1.Waa/GenerateIT',
            data=json.dumps([self.REQUEST_KEY, snapshot]).encode(),
            headers={
                'Content-Type': 'application/json+protobuf',
                'X-Goog-Api-Key': 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw',
                'X-User-Agent': 'grpc-web-javascript/0.1',
                'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)',
            }), request, note='Generating an integrity token').read()
        jresp = json.loads(resp)
        if jresp[0] is None:
            raise PoTokenProviderError('Got null integrityToken')
        return {
            'integrityToken': jresp[0],
            'itTtlSec': jresp[1],
        }

    def _send_req(
        self,
        req: dict[str, str | bool | None],
        request: PoTokenRequest,
    ) -> dict[str, str | int]:
        filtered = {k: v for k, v in req.items() if v and k != 'webpage'}
        self.logger.trace(f'filtered request: {filtered}')
        req_bytes = json.dumps(req).encode()
        self.logger.trace(f'sending request of length {len(req_bytes)} bytes')
        raw_resp = self._real_send_req(req_bytes, request).decode()
        try:
            resp = json.loads(raw_resp)
        except json.JSONDecodeError as e:
            raise PoTokenProviderError(
                f'Error parsing response JSON (caused by {e!r}). '
                f'response = {raw_resp}')
        self.logger.trace(f'got response: {resp}')
        return resp

    @abc.abstractmethod
    def _real_send_req(self, req: bytes, request: PoTokenRequest) -> bytes:
        raise NotImplementedError


__all__ = ['__version__']
