from __future__ import annotations

import functools
import json
import time

from yt_dlp.extractor.youtube.pot.provider import (
    PoTokenProviderError,
    PoTokenProviderRejectedRequest,
    PoTokenRequest,
    register_preference,
    register_provider,
)
from yt_dlp.networking.common import Request
from yt_dlp.networking.exceptions import TransportError

from yt_dlp_plugins.extractor.getpot_bgutil import BgUtilPTPBase


@register_provider
class BgUtilHTTPPTP(BgUtilPTPBase):
    PROVIDER_NAME = 'bgutil:http'
    DEFAULT_BASE_URL = 'http://127.0.0.1:4421'

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self._last_server_check = 0
        self._server_available = True

    @functools.cached_property
    def _base_url(self):
        base_url = self._configuration_arg('base_url', default=[None])[0]

        if base_url:
            return base_url

        # default if no arg was passed
        self.logger.debug(
            f'No base_url provided, defaulting to {self.DEFAULT_BASE_URL}')
        return self.DEFAULT_BASE_URL

    def _check_server_availability(self) -> bool:
        if self._last_server_check + 60 > time.time():
            return self._server_available

        self._server_available = False
        try:
            self.logger.trace(
                f'Checking server availability at {self._base_url}/ping')
            response = json.load(self._request_webpage(Request(
                f'{self._base_url}/ping', extensions={'timeout': 5.0}, proxies={'all': None}),
                note=False))
        except TransportError as e:
            # the server may be down
            warning_base = f'Error reaching GET {self._base_url}/ping (caused by {e.__class__.__name__}). '
            if self._script_path_provided() is not None:  # server down is expected, log info
                self._info_and_raise(
                    warning_base + 'This is expected if you are using the script method.')
            else:
                self._warn_and_raise(
                    warning_base + f'Please make sure that the server is reachable at {self._base_url}.')

            return
        except json.JSONDecodeError as e:
            # invalid server
            self._warn_and_raise(
                f'Error parsing ping response JSON (caused by {e!r})')
            return
        except Exception as e:
            self._warn_and_raise(
                f'Unknown error reaching GET /ping (caused by {e!r})', raise_from=e)
            return
        else:
            version = response.get('version')
            if not isinstance(version, str):
                return False
            self._check_version(version, name='HTTP server', throw=True)
            self._server_available = True
            return True
        finally:
            self._last_server_check = time.time()

    def is_available(self):
        return self._server_available or self._last_server_check + 60 < int(time.time())

    def _real_send_req(self, req: bytes, request: PoTokenRequest) -> bytes:
        if not self._check_server_availability():
            raise PoTokenProviderRejectedRequest(
                f'{self.PROVIDER_NAME} server is not available')

        try:
            return self._request_webpage(
                request=Request(
                    f'{self._base_url}/mint', data=req,
                    headers={'Content-Type': 'application/json'},
                    extensions={'timeout': self._GETPOT_TIMEOUT},
                    proxies={'all': None}),
                note=f'Generating a {request.context.value} PO Token for '
                f'{request.internal_client_name} client via bgutil HTTP server').read()
        except Exception as e:
            raise PoTokenProviderError(
                f'Error reaching POST /mint (caused by {e!r})')


@register_preference(BgUtilHTTPPTP)
def bgutil_HTTP_getpot_preference(provider, request):
    return 130


__all__ = [BgUtilHTTPPTP.__name__]
