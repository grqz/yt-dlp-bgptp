from __future__ import annotations

__version__ = '2.0.2'

import abc
import json
import os
from typing import TypeVar

from yt_dlp.extractor.youtube.pot.provider import (
    ExternalRequestFeature,
    PoTokenContext,
    PoTokenProvider,
    PoTokenProviderError,
    PoTokenProviderRejectedRequest,
    PoTokenRequest,
    PoTokenResponse,
)
from yt_dlp.extractor.youtube.pot.utils import WEBPO_CLIENTS, get_webpo_content_binding

T = TypeVar('T')


class BgUtilPTPBase(PoTokenProvider, abc.ABC):
    PROVIDER_VERSION = __version__
    BUG_REPORT_LOCATION = 'https://github.com/Brainicism/bgutil-ytdlp-pot-provider/issues'
    _SUPPORTED_EXTERNAL_REQUEST_FEATURES = (
        ExternalRequestFeature.PROXY_SCHEME_HTTP,
        ExternalRequestFeature.PROXY_SCHEME_HTTPS,
        ExternalRequestFeature.PROXY_SCHEME_SOCKS4,
        ExternalRequestFeature.PROXY_SCHEME_SOCKS4A,
        ExternalRequestFeature.PROXY_SCHEME_SOCKS5,
        ExternalRequestFeature.PROXY_SCHEME_SOCKS5H,
        ExternalRequestFeature.SOURCE_ADDRESS,
        ExternalRequestFeature.DISABLE_TLS_VERIFICATION,
    )
    _SUPPORTED_CLIENTS = WEBPO_CLIENTS
    _SUPPORTED_CONTEXTS = (
        PoTokenContext.GVS,
        PoTokenContext.PLAYER,
        PoTokenContext.SUBS,
    )
    _GETPOT_TIMEOUT = 20.0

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

        if script_path := self._script_config_arg('script_path'):
            return self._resolve_script_path(script_path, os.pardir, os.pardir)

        return None

    def _check_version(self, got_version, *, default='unknown', name):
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
            self._warn_and_raise(
                f'Plugin and {name} major versions are mismatched. '
                f'Update both the plugin and the {name} to the same version to proceed.')

    def _real_request_pot(
        self,
        request: PoTokenRequest,
    ) -> PoTokenResponse:
        webpage = request.video_webpage
        if not webpage and request.internal_client_name == 'web_music':
            self._warn_and_raise(
                'BotGuard challenges could not be obtained from the webpage, '
                'a PO Token cannot be generated because InnerTube challenges '
                'are currently broken for the web_music client. ')

        req_obj = {
            'contentBinding': get_webpo_content_binding(request)[0],
            'webpage': webpage,
            'proxy': request.request_proxy,
            'bypassCache': request.bypass_cache,
            'sourceAddress': request.request_source_address,
            'disableTlsVerification': not request.request_verify_tls,
            'innertubeContext': request.innertube_context,
        }
        req = json.dumps(req_obj)

        self.logger.trace(f'sending request of length {len(req)} bytes')
        filtered = {k: v for k, v in req_obj.items() if v and k not in {'webpage', 'innertubeContext'}}
        self.logger.trace(f'filtered request: {filtered}')
        raw_resp = self._real_send_req(req, request)
        try:
            resp = json.loads(raw_resp)
        except json.JSONDecodeError as e:
            raise PoTokenProviderError(
                f'Error parsing response JSON (caused by {e!r}). '
                f'response = {raw_resp}')

        if error_msg := resp.get('error'):
            raise PoTokenProviderError(error_msg)
        if pot := resp.get('poToken'):
            return PoTokenResponse(po_token=pot)
        raise PoTokenProviderError(
            f'Did not get a poToken. Response: {resp}')

    @abc.abstractmethod
    def _real_send_req(self, req: str, request: PoTokenRequest) -> str:
        raise NotImplementedError


__all__ = ['__version__']
