from __future__ import annotations

__version__ = '0.0.2'

import abc
import base64
import hashlib
import json
import secrets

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
from yt_dlp.utils.traversal import require, traverse_obj


class BGPTPBase(PoTokenProvider, abc.ABC):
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
    _REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo'
    _UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)'

    def _check_version(self, got_version: str, *, default='unknown', name) -> bool:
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
            webpage = self._request_webpage(
                Request('https://www.youtube.com'),
                pot_request=request).read().decode()

        r_host = traverse_obj(request.innertube_context, ('client', 'remoteHost'))
        if r_host:
            cache_key = [
                r_host,
                request.request_source_address,
                request.request_proxy,
            ]
            self.logger.trace(f'vmId cache key: {cache_key}')
            vm_id = hashlib.sha384(json.dumps(cache_key).encode()).hexdigest()
        else:
            self.logger.trace('using random vmId')
            vm_id = secrets.token_hex(48)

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
                    l = len(base64.urlsafe_b64decode(req['integrityToken']))
                    if l >= 69:
                        self.logger.warning(f'ITL!got integrity token length {l}')
                req.pop('bypassCache')  # the cache should've been updated
        raise PoTokenProviderError(
            f'Did not get a poToken in two iterations. '
            f'Responses: {dbg_resps}')

    def _generate_it(self, request: PoTokenRequest, snapdata: dict[str, dict]) -> dict[str, str | int]:
        potato = snapdata.pop('potato')
        if potato == 1:
            req = snapdata['request']
            req['context'] = request.innertube_context
            resp = self._request_webpage(Request(
                'https://www.youtube.com/youtubei/v1/att/log?prettyPrint=false',
                data=json.dumps(req).encode(),
                headers={
                    'Content-Type': 'application/json',
                    'User-Agent': self._UA,
                }), request, note='Generating an integrity token (potato)').read()
            return traverse_obj(resp, ({json.loads}, 'integrityToken', {
                'integrityToken': ('integrityToken', {require('integrityToken')}),
                'itTtlSec': 'estimatedTtlSecs',
            }))
        elif potato == 0:
            self.logger.debug('no potatoes for me :(')
            resp = self._request_webpage(Request(
                'https://www.youtube.com/api/jnn/v1/GenerateIT',
                data=json.dumps([self._REQUEST_KEY, snapdata['snapshot']]).encode(),
                headers={
                    'Content-Type': 'application/json+protobuf',
                    'X-Goog-Api-Key': 'AIzaSyDyT5W0Jh49F30Pqqtyfdf7pDLFKLJoAnw',
                    'X-User-Agent': 'grpc-web-javascript/0.1',
                    'User-Agent': self._UA,
                }), request, note='Generating an integrity token').read()
            jresp = json.loads(resp)
            if jresp[0] is None:
                raise PoTokenProviderError('Got null integrityToken')
            return {
                'integrityToken': jresp[0],
                'itTtlSec': jresp[1],
            }
        else:
            raise PoTokenProviderError(f'potato {potato} is reserved')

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
