# Configuration File

A configuration directory can be specified on the CLI with `--config-dir <path to config>` for both the script and the server. If a directory is specified and a `config.json5` file exists within the configuration directory, it's parsed as a [JSON5](https://json5.org/) representation of `SessionManagerConfig`:

```typescript
export type ProxyConfig = {
    proxy?: string;
    sourceAddress?: string;
    disableTlsVerification?: boolean;
};

export type CoreConfig = {
    staticCacheTtlMs: number;
    minterMaxTtlMs: number;
    doCheckInterpreterHash: boolean;
    interpreterOverrideDir: string | null;
    doLoadInterpFromNetwork: boolean;
    minterInitialTtlMs: number;
    doStealIntegrityToken: boolean;
    doForceNoPotato: boolean;
};

export type SessionManagerConfig = {
    core?: Partial<CoreConfig>;
    proxy?: ProxyConfig;
    fetchRetries?: number;
    fetchRetryInterval?: number;
    useHttp2?: boolean;
    pruneIntervalMs?: number | null;
    verbose?: boolean;
    minterLruCapacity?: number;
    scriptLruCapacity?: number;
};
```

Defaults:

> [!NOTE]
> Numeric separators (the underscore in `1_000`) are a feature of ECMAScript 2021 and are not supported by JSON5.

```typescript
{
    core: {
        staticCacheTtlMs = 21600_000,
        minterMaxTtlMs = 43200_000,
        doCheckInterpreterHash = false,
        interpreterOverrideDir = null,
        doLoadInterpFromNetwork = true,
        minterInitialTtlMs = 900_000,
        doStealIntegrityToken = false,
        doForceNoPotato = true,
    } = {},
    proxy = {},
    pruneIntervalMs = 300_000,
    fetchRetries = 3,
    fetchRetryInterval = 5_000,
    useHttp2 = true,
    verbose = false,
    minterLruCapacity = 15,
    scriptLruCapacity = 6,
}
```

# Interface to the minter state machine

> [!TIP]
> This section is intended for developers implementing a BGPTP protocol client or those interested in the technical details of this project. You don't need to read this if you are using the project with yt-dlp normally.

A minter has three possible states: 0 (`Uninitialised`), 1 (`NeedsIntegrityToken`), 2 (`MinterAvailable`). Minters are cached by the session manager (the core of this provider which manages all the cache and directs the requests to the corresponding methods of the token minter) by a 48-byte `vmId` cache key. A client is responsible for generating the `vmId` and encoding it in lowercase hex before sending it in the request. It's recommended to use a SHA-384 hash of the request public IP and other related information for the `vmId`.

A response from the minter state machine always includes the `state` and the `vmId` field. But note that when you use the interfaces, an error could be produced from outside the minter state machine. In that case, only an `error` field is guaranteed.

An `Uninitialised` state indicates that the minter does not exist in the cache or has expired. A minter in this state expects a request field `webpage`, which allows the minter to transition to the `NeedsIntegrityToken` state.  
A state=0 (`Uninitialised`) in the response usually indicates one of the following:
- An error was encountered while processing the request. Inspect the `error` field to find out more details.
- The static cache was enabled and the server managed to retrieve a fresh token (stored in the `poToken` response field) from the static cache before it tries to query the minter cache.

The state `NeedsIntegrityToken` indicates the minter has taken a snapshot and a minter should be available once an integrity token is provided. When the configuration option `core.doStealIntegrityToken` is set to `true` and a cached integrity token for another VM is available, and the client did not provide an integrity token in the request, the server attempts to resolve the integrity token using the one from another VM to transition to state `MinterAvailable`. This might speed up token generation as it reduces the number of round trips. Note that YouTube might not accept the same integrity token for different VMs (any more), and turning this option on can give you 403s.  
When a response has this state, it is guaranteed to include the field `snapshot`. A client should then use this snapshot to retrieve an integrity token from YouTube and submit it back to the server in request field `integrityToken` and `itTtlSec`.

When a minter is in state `MinterAvailable`, the minter is ready to mint tokens without additional information. A client may use the `contentBinding` request field to specify the content binding to mint the PO Token for. Currently, only one `contentBinding` is allowed at a time. This may not be ideal if a round trip to the server takes long.  
A response with state `MinterAvailable` will always have a `poToken` field containing the minted token in URL-safe Base64.

The client should keep in mind that minters can expire in the cache regardless of its state. Therefore, it's recommended for a client to send the `webpage`, which is required for the minter to transition from `Uninitialised` to `NeedsIntegrityToken` on every request instead of only sending the `contentBinding` once the minter reached the `MinterAvailable` state, unless doing so slows down the request significantly due to the size of the webpage.

When the client's request does not provide enough information for the minter to move into the next state, an error is returned.

# Server

The CLI options are documented in the [repository README](https://github.com/grqz/yt-dlp-bgptp?tab=readme-ov-file#b-nativehttp).

## Endpoints

> [!CAUTION]
> I try to maintain a stable interface for POST /mint, but the request/response format for other endpoints are not guaranteed to remain stable.

- **POST /mint**: Interact with the Minter state machine using data provided. See [Interface to the minter state machine](#interface-to-the-minter-state-machine)
    - The request data must be a JSON object including:
        - `vmId`: the 48-byte cache key in lowercase hex to use for the token minter. (required)
        - `content_binding`: The [Content binding](#content-binding) used for minting PO Tokens. (required)
        - `bypassCache`: boolean, when set to true, disables reading from cache. Note that the provider still writes to the cache. (optional)
        - `webpage`: string, the YouTube video/home page. (optional, required in state `Uninitialised`)
        - `integrityToken`: string, the integrity token retrieved from Google's server. (optional, required in state `NeedsIntegrityToken` unless `core.doStealIntegrityToken` is enabled and a cached integrity token is available)
        - `itTtlSec`: number, used only when processing `integrityToken`, specifies the time-to-live for the integrity token in seconds. Set this field to a number less than or equal to zero to disable sharing integrity tokens with other clients. (optional)
    - The response is a JSON object containing these fields:
        - `vmId`: string, the cache key from the client. (required)
        - `error`: string, a description of an error that occurred while processing the request. (optional)
        - `state`: number, the state of the minter. (optional)
        - `snapshot`: object. (optional)
            - `potato`: number, whether the potato experiment is enabled. If 1, the field `request` is required. If 0, the field `snapshot` is required. Other numbers are reserved. (required)
            - `snapshot`: string, a snapshot of the VM. (optional)
            - `request`: object containing the request to send to `/att/log`. (optional)
                - `[k: string]`: any. (required)
        - `poToken`: string, the PO token encoded in URL-safe Base64. (optional)
- **POST /clearCache**: Clears all cached data on the server and returns the 204 status code.
- **POST /itInv**: Clears the cached integrity token and returns the 204 status code. Has no effects if the configuration option `core.doStealIntegrityToken` is disabled.
- **GET /ping**: Ping the server. Responds with a JSON object:
    - `server_uptime`: number, the uptime of the server process in seconds. (optional)
    - `version`: string, the current server version. (required)
    - `status`: object, contains the diagnostic and statistics generated by the server. Its format is not guaranteed to be stable. (optional)
- **GET /vmsCached**: Returns a JSON array containing all keys for the minter cache:
    - `[index: number]`: string, the `vmId` of a minter cache entry. The cache entry is not guaranteed to be fresh. Cache keys may be pruned from this array upon expiry. (required)
- **GET /genVisitorData**: **(TO BE REMOVED IN A FUTURE VERSION)** Generates a visitor data with `youtubei.js`. The response JSON object may include _either_ of the following (the keys MUST NOT appear simultaneously):
    - `visitorData`: string, the visitor data generated. (required)
    - `error`: string, a description of an error encountered during the attempt to generate a visitor data. (required)

# Script

## Options

- `--cache-dir <path to cache>`: Cache directory. When passed, PO Tokens are cached to disk in `static.json` in the specified directory. It's NOT created automatically. The cache key for the PO Tokens are currently only the content binding. This may make the script return invalid cached PO Tokens if you use the same cache file for multiple client public IPs.
- `--config-dir <path to config>`: Same as the server's `--config-dir`, specifies the path to a configuration directory. If `config.json5` exists within that directory, it is used for the session manager.
- `--version`: Prints the provider version plus a newline character to stdout and immediately exits.

## Usage

The script ignores SIGINT or Ctrl-C signal/breaks because Ctrl-C can be used to interrupt a livestream download in yt-dlp, in which case the script process shouldn't die, and the script process receives the signal because it's spawned in the same process group.

The script tries to parse each line piped to its stdin as a JSON request. The JSON request must take exactly one line and is expected to have the same format as the server's /mint endpoint's POST data. Once a request finishes, a response corresponding to the response body from the POST /mint endpoint is written to the script's stdout in JSON. The stdout of the script should contain only the responses and diagnostic information are logged to stderr. Each JSON response takes exactly one line.

# Environment Variables

- **DISABLE_SYSTEM_FONTS_LOAD**: Setting it to 1 tells the `@napi-rs/canvas` not to read the home directory. This is the desired behaviour as we want to expose as few permissions as possible to the provider.
- **TZ**: It's not recommended to leave this variable unset or set to `UTC` because this might indicate the use of a container. You can set it to something like `America/New_York`.

# Content Binding

Content bindings refer to the data used to generate a PO Token.

GVS WEBPO tokens (See [_PO Tokens for GVS_](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide#po-tokens-for-gvs) from the PO Token Guide) used to be session-bound so the content binding for a GVS token was either a Visitor ID (also known as `visitorData`, `VISITOR_INFO1_LIVE`, used when not logged in) or the account Session ID (first part of the Data Sync ID, used when logged in). They are mostly bound to the video ID now.

Player tokens are mostly content-bound and their content bindings are the video IDs. Note that the `web_music` client uses the session token instead of video ID to generate player tokens.
