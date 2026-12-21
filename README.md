# BGPTP WebPO Provider Plugin for yt-dlp

> [!CAUTION]
> Providing a PO token does not guarantee bypassing 403 errors or bot checks, but it _may_ help your traffic seem more legitimate.

[![Docker Image Version (tag)](https://img.shields.io/docker/v/grqz/yt-dlp-bgptp/latest?style=for-the-badge&label=docker)](https://hub.docker.com/r/grqz/yt-dlp-bgptp)
[![GitHub Release](https://img.shields.io/github/v/release/grqz/yt-dlp-bgptp?style=for-the-badge)](https://github.com/grqz/yt-dlp-bgptp/releases)
[![PyPI - Version](https://img.shields.io/pypi/v/yt-dlp-bgptp?style=for-the-badge)](https://pypi.org/project/yt-dlp-bgptp/)
[![CI Status](https://img.shields.io/github/actions/workflow/status/grqz/yt-dlp-bgptp/test.yml?branch=master&label=Tests&style=for-the-badge)](https://github.com/grqz/yt-dlp-bgptp/actions/workflows/test.yml)

[Frequently Asked Questions](https://github.com/grqz/yt-dlp-bgptp?tab=readme-ov-file#faq)

A web proof-of-origin token (POT) provider plugin for yt-dlp forked from [bgutil-ytdlp-pot-provider](https://github.com/Brainicism/bgutil-ytdlp-pot-provider). See _[PO Token Guide](https://github.com/yt-dlp/yt-dlp/wiki/PO-Token-Guide)_ for more details.  
The part of the project that interacts with BotGuard is based on [LuanRT/BgUtils](https://github.com/LuanRT/BgUtils) and its _[Research](https://github.com/LuanRT/BgUtils?tab=readme-ov-file#research)_ section.

The provider comes in two parts:

1. **Provider**: Three options -
   - (a) DockerHTTP: An HTTP server running in the background in a pre-built docker image
   - (b) NativeHTTP: An HTTP server running in the background natively, requires either Deno or Node.js
   - (c) Script: A CLI version of the server natively invoked by the plugin, requires either Deno or Node.js
2. **Provider plugin**: retrieves tokens from the provider and provides the token for yt-dlp using _[PO Token Provider Framework](https://github.com/yt-dlp/yt-dlp/blob/master/yt_dlp/extractor/youtube/pot/README.md)_.

## Installation

### Base Requirements

1. yt-dlp `2025.05.22` or above.

2. If using option (a) DockerHTTP for the provider, the Docker runtime is required.  
   Otherwise, Node.js (>= 22, >= 24 recommended) or Deno (>= 2.9.8) is required. You will also need git to clone the repository.

### 1. Install the plugin

#### Manual with git

> [!TIP]
> This is recommended if using option (c) Script for the provider.

Clone the repository:

```shell
# Replace X.Y.Z with the latest version or the one that matches the plugin
git clone --single-branch --branch X.Y.Z https://github.com/grqz/yt-dlp-bgptp.git
```

Then add `--plugin-dirs path/to/repo/yt-dlp-bgptp` to your yt-dlp command or your yt-dlp config file.

#### Manual with the .whl release asset

1. Download the `yt_dlp_bgptp-X.Y.Z-py3-none-any.whl` (X.Y.Z are replaced with the latest version number) from [the latest release](https://github.com/grqz/yt-dlp-bgptp/releases/latest).
2. Install it by placing the zip into one of the [yt-dlp default plugin folders](https://github.com/yt-dlp/yt-dlp#installing-plugins), or pass `--plugin-dirs <path/to/your/downloaded/whl/file>` to yt-dlp.

#### PyPI

If yt-dlp is installed through `pip` or `pipx`, you can install or upgrade the plugin with the following:

```shell
python3 -m pip install -U yt-dlp-bgptp
```

### 2. Set up the provider

There are three options for the provider as stated above. The HTTP server has to run in the background (on port 4421 by default) and its cache persists across yt-dlp invocations. The script is automatically invoked by the plugin, which means it couldn't cache across yt-dlp invocations. **You only need to choose one option.**

If you are using the DockerHTTP option, you may skip this step and jump to _[(a) DockerHTTP](#a-dockerhttp)_.

First clone the repository:

> [!NOTE]
> If you've already cloned the repository during the plugin installation, you may skip this step.

```shell
# Replace X.Y.Z with the latest version or the one that matches the plugin
git clone --single-branch --branch X.Y.Z https://github.com/grqz/yt-dlp-bgptp.git
```

If you wish to use Node.js:

```
cd yt-dlp-bgptp/server
npm ci
npm run build
```

Otherwise, if you want to use Deno:

> [!NOTE]
> `deno install` installs development dependencies as well as application dependencies. It's recommended to use `npm ci --omit=dev` if you have npm available.

```shell
cd yt-dlp-bgptp/server
deno install --frozen

mkdir build
mkdir build/vm
deno task d-build
```


#### (a) DockerHTTP

The server in the pre-built Docker image binds to all interfaces (`0.0.0.0`) inside the container so that port forwarding works. Publish it only to the host's IPv4 loopback interface (`127.0.0.1` using `-p 127.0.0.1:4421:4421`).

To start and detach the Docker container:

```shell
docker run --name bgptp -d -p 127.0.0.1:4421:4421 grqz/yt-dlp-bgptp
```

To stop it when you finished using it:
```shell
docker stop bgptp
```

Alternatively, don't detach the container and let it run in the foreground, which allows you to inspect the logs easily and stop it with a signal or a Ctrl-C:
```shell
docker run -p 127.0.0.1:4421:4421 grqz/yt-dlp-bgptp
```

> [!CAUTION]
> Omitting `127.0.0.1` from the port mapping publishes the server on all host interfaces by default. This may allow untrusted local or external clients to access the unauthenticated server, generate tokens, consume system and network resources and potentially perform RCE (Remote Code Execution).

Our pre-built Docker image comes in two flavors: Node.js or Deno. You can specify an alternate version/flavor like so: `grqz/yt-dlp-bgptp:X.Y.Z-node`. The `:node` tag also points to the latest Node.js image, and `:deno` points to the latest Deno image. The filesystem layouts of the images are not guaranteed to be stable. The `:latest` and `:X.Y.Z` tags currently point to `:deno`, but this may change in the future.

The BGPTP server does not use a proxy server by default. If `www.google.com` isn't accessible from your network without a proxy, you need to mount a config file with a proxy setting onto `/app/config/config.json5`:
```shell
docker run -p 127.0.0.1:4421:4421 --mount=type=bind,ro,src=/path/to/yt-dlp-bgptp/config/dir,dst=/app/config grqz/yt-dlp-bgptp
```

An additional `--config-dir` option is not required because the Docker image's command defaults to `--config-dir /app/config` and the entrypoint has already configured the required read permission for it.

> [!IMPORTANT]
> Note that the docker container's network is isolated from your local network by default. If you are using a local proxy server, it will not be accessible from within the container unless you pass `--net=host` as well.

#### (b) NativeHTTP

> [!NOTE]
> When run natively as a JavaScript application, the server only binds to localhost (`127.0.0.1` / `::1`) by default.

First change into the `yt-dlp-bgptp/server` directory if you haven't already.

Export a environment variable:

POSIX shell:
```sh
export TZ=America/New_York DISABLE_SYSTEM_FONTS_LOAD=1
```

Windows cmd:
```cmd
set TZ=America/New_York & set DISABLE_SYSTEM_FONTS_LOAD=1
```

Run the server with the selected JavaScript runtime with the following command in the same shell you ran the command above. Replace `[OPTIONS]` with the server command line options. For example, replace it with `--port 8080` to run the server on port 8080.

<!--TODO: test if this works-->
> [!NOTE]
> If you are on Android, use the Non-Linux version of the command.

Deno, Linux:

```shell
deno run --no-prompt --allow-env "--allow-net=www.google.com,[::1],127.0.0.1" --allow-ffi=node_modules --allow-read=node_modules,/usr/bin/ldd src/main/main.ts [OPTIONS]
```

Deno, Non-Linux:

```shell
deno run --no-prompt --allow-env "--allow-net=www.google.com,[::1],127.0.0.1" --allow-ffi=node_modules --allow-read=node_modules src/main/main.ts [OPTIONS]
```

Node.js version >= 25, Linux:

```shell
node --allow-addons --allow-fs-read=node_modules --allow-fs-read=build/main --allow-fs-read=/usr/bin/ldd --allow-net --permission build/main/main.js [OPTIONS]
```

Node.js version >= 25, Non-Linux:

```shell
node --allow-addons --allow-fs-read=node_modules --allow-fs-read=build/main --allow-net --permission build/main/main.js [OPTIONS]
```

22.13 <= Node.js version < 25, Linux:

```shell
node --allow-addons --allow-fs-read=node_modules --allow-fs-read=build/main --allow-fs-read=/usr/bin/ldd --permission build/main/main.js [OPTIONS]
```

22.13 <= Node.js version < 25, Non-Linux:

```shell
node --allow-addons --allow-fs-read=node_modules --allow-fs-read=build/main --permission build/main/main.js [OPTIONS]
```

To stop the server, simply send a Ctrl-C break or a signal to the process.

**Server Command Line Options:**

- `-p, --port <PORT>`: The port on which the server listens.
- `-H, --host <HOST>`: Host/IP to listen on. Repeat it or separate values with commas to bind multiple addresses. Defaults to localhost only (`127.0.0.1` and `::1`).
- `--config-dir <path to config directory>`: A directory containing a `config.json5` file used to configure the server. Note that for the server to access the configuration, you must add it to the `--allow-read` comma separated list (Deno), or add a `--allow-fs-read=/path/to/your/config/dir` (Node.js).

#### (c) Script

> [!IMPORTANT]
> This method is **NOT** recommended for concurrent usage. Every yt-dlp call incurs the overhead of spawning a new JavaScript runtime process. Also, this method could not share its cache across yt-dlp calls or parallel yt-dlp processes.

Make sure either `node` or `deno` is available to yt-dlp's JavaScript Runtime Framework. This means if you're using Node.js or you don't have `deno` or `node` in your `PATH`, you will need to pass a `--js-runtimes RUNTIME[:PATH]` to yt-dlp. To force Node.js, use `--no-js-runtimes --js-runtimes node`.

The configuration directory for the script is at:
1. `${XDG_CONFIG_HOME}/yt-dlp-bgptp` if XDG_CONFIG_HOME is set
2. `~/.config/yt-dlp-bgptp` otherwise

## Usage

### Using (a) or (b) HTTP Server
If you're using the default IP/port number (<http://127.0.0.1:4421>), you can use yt-dlp like normal 🙂.

If the provider server is reachable at a different URL (e.g. if you used a custom port for the server), pass it to yt-dlp via the extractor argument `base_url` like such:

```shell
--extractor-args "youtubepot-bghttp:base_url=http://127.0.0.1:8080"
```

If you wish to configure you server using a custom configuration file, refer to the [Configuration File](server/README.md#configuration-file) section of the server's documentation.

### Using Option (c) Script
If you installed the plugin manually with git and `--plugin-dirs`, or if you cloned the git repository to your home directory (i.e. `$HOME/yt-dlp-bgptp` or `%USERPROFILE%\yt-dlp-bgptp`), no additional setup is required.

Otherwise, if you installed the script in a different location, pass it as the extractor argument `server_home` to `youtube-bgscript` for each yt-dlp call or add it to your yt-dlp configuration file. `~` and shell variables are automatically expanded from the provided path.

```shell
--extractor-args "youtubepot-bgscript:server_home=/path/to/yt-dlp-bgptp/server"
```

### Provider Priority

If both methods are available for use, the option (a)/(b) HTTP server method will be prioritized.

## Verification

To check if the plugin was installed correctly, you should see the `bgptp` providers in yt-dlp's verbose output: `yt-dlp -v YOUTUBE_URL`.

```
[debug] [youtube] [pot] PO Token Providers: bgptp:http-X.Y.Z (external), bgptp:script-node-X.Y.Z (external, unavailable), bgptp:script-deno-X.Y.Z (external)
```

This only confirms that yt-dlp loaded the plugin. To confirm that a PO Token was actually requested and generated, also look for a line like _one of_ these in the same output:

```
[youtube] [pot:bgptp:http] Generating a gvs PO Token for web client
[youtube] [pot:bgptp:script-node] Generating a player PO Token for mweb client
[youtube] [pot:bgptp:script-deno] Generating a subs PO Token for web_music client
```

(the logger prefix/provider name, the PO Token context and the client may differ, e.g. `player` instead of `gvs`, or `tv_simply` instead of `web`).

If the providers are listed but no `Generating a ... PO Token` line ever appears, the PO Token plugin was never called. This usually means the selected player clients failed earlier (e.g. with `LOGIN_REQUIRED`) before fetching a PO Token, so the provider itself is not the problem. Try a different set of player clients.

### FAQ

#### I'm still getting "Sign in to confirm you're not a bot" after installing this plugin

A PO Token does not bypass IP-based login restrictions (common on datacenter IPs). In that case, you additionally need to pass cookies; See also [Brainicism/bgutil-ytdlp-pot-provider#37](https://github.com/Brainicism/bgutil-ytdlp-pot-provider/issues/37).

<!--TODO: confirm whether this is still required
#### I'm getting errors during `npm ci` on Termux

For provider versions >=1.2.0, you may have issues while installing the `canvas` dependency on Termux. The Termux environment is missing a `android_ndk_path` and two packages by default. Run the following commands to setup the dependencies correctly.

```shell
mkdir ~/.gyp && echo "{'variables':{'android_ndk_path':''}}" > ~/.gyp/include.gypi
pkg install libvips xorgproto
```
-->
