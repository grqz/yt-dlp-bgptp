// make sure canvas is installed
import "@napi-rs/canvas";

import axios, { type AxiosRequestConfig } from "axios";
import JSON5 from "json5";
import { Agent } from "node:https";
import { ProxyAgent } from "proxy-agent";
import { JSDOM, VirtualConsole } from "jsdom";
import { Innertube } from "youtubei.js";
import { Script } from "node:vm";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve as resolvePath } from "node:path";
import { strerror } from "./utils.ts";
import type {
    MinterCallback,
    SmuggleData,
    SnapshotData,
} from "../types/shared.d.ts";
import { vmScriptText } from "./generated/embed.ts";

const myDeno = (globalThis as any).Deno;
if ((globalThis as any).Deno !== undefined) {
    myDeno.permissions.revokeSync({ name: "ffi" });
    if (
        myDeno.permissions.requestSync({ name: "read", path: "/usr/bin/ldd" })
            .state === "granted"
    ) {
        myDeno.permissions.revokeSync({ name: "read", path: "/usr/bin/ldd" });
    } else if (process.platform === "linux") {
        throw new Error("unreachable: ldd must be readable");
    }
} else if (typeof process.permission?.drop === "function") {
    // node 24+
    if (process.permission.has("fs.read", "/usr/bin/ldd")) {
        process.permission.drop("fs.read", "/usr/bin/ldd");
    } else if (process.platform === "linux") {
        throw new Error("unreachable: ldd must be readable");
    }
    process.permission.drop("addon");
} else if (Number(...process.versions.node.split(".", 1)) < 24) {
    process.emitWarning("Could not drop permissions", {
        type: "SecurityWarning",
        code: "BGPTP_NODE_PERM_DROP_FAIL",
        detail:
            "Failed to drop fs.read /usr/bin/ldd and addon permissions: " +
            "process.permission.drop is not a function. " +
            "Switch to Node.js 24+ for better security.",
    });
} else if (process.permission === undefined) {
    process.emitWarning("Running without the permission model", {
        type: "SecurityWarning",
        code: "BGPTP_NODE_NO_PERM_MODEL",
        detail: "No permission model is used. This might make the server less secure.",
    });
} else {
    throw new Error("permission: unreachable");
}

interface BGChallengeInfo {
    globalName: string;
    interpreter: Script;
    program: string;
    ytcfg: object;
    challenge: string;
}

const enum MinterState {
    Uninitialised = 0,
    NeedsIntegrityToken = 1,
    MinterAvailable = 2,
}

export interface PoTokenRequest {
    vmId: string;
    contentBinding: string;
    webpage?: string;

    integrityToken?: string;
    itTtlSec?: number; // seconds, capped at 43200=12h

    // legacy fields, pending removal
    bypassCache?: boolean;
}

export type PoTokenResponse = {
    vmId: string;
    error?: string;
} & PotResponseBase;

type PotResponseBase =
    | {
          state: MinterState.Uninitialised;
          error?: string;
      }
    | {
          state: MinterState.Uninitialised;
          poToken?: string;
      }
    | {
          state: MinterState.NeedsIntegrityToken;
          snapshot: SnapshotData;
      }
    | {
          state: MinterState.MinterAvailable;
          snapshot?: SnapshotData;
          poToken: string; // urlsafe
      };

type TokenMinterData =
    | {
          state: MinterState.Uninitialised | MinterState.NeedsIntegrityToken;
      }
    | {
          state: MinterState.MinterAvailable;
          minter: MinterCallback;
      };

type PotResp<state> = Extract<PoTokenResponse, { state: state }>;

class TokenMinter {
    private static readonly bg = new Script(vmScriptText, {
        filename: "bg.js",
    });
    // NOTE: this uses the console instead of Logger
    private static readonly virtualConsole = new VirtualConsole()
        .on("jsdomError", (e) => {
            console.error(
                (e as any).type === "unhandled-exception"
                    ? (e.cause as Error).stack
                    : e.message,
            );
        })
        .on("trace", (...args) => {
            console.trace("vm trace:", ...args);
        })
        .on("debug", (...args) => {
            console.warn("vm debug:", ...args);
        });

    private readonly snapshot = Promise.withResolvers<SnapshotData>();
    private readonly minter = Promise.withResolvers<MinterCallback>();
    private readonly smuggle: SmuggleData;
    public readonly t = {
        state: MinterState.Uninitialised,
    } as TokenMinterData;
    public expiry = -1;

    private readonly dom = new JSDOM(
        '<!DOCTYPE html><html lang="en"><head><title>yt-dlp wins!</title></head><body></body></html>',
        {
            url: "https://www.youtube.com/",
            referrer: "https://www.youtube.com/",
            runScripts: "outside-only",
            pretendToBeVisual: true,
            resources: {
                // from bgutils-js
                userAgent:
                    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36(KHTML, like Gecko)",
            },
            virtualConsole: TokenMinter.virtualConsole,
        },
    );

    public constructor(
        chInfo: BGChallengeInfo,
        logger: Logger,
        config: CoreConfig,
    ) {
        this.smuggle = {
            hsInfo: JSON.stringify(chInfo),
            hError: Error,
            hcbSnapshotResolve: this.snapshot.resolve,
            hcbSnapshotReject: this.snapshot.reject,
            hcbMinterResolve: this.minter.resolve,
            hcbMinterReject: this.minter.reject,
            hcbLog: logger.log,
            hbDoForceNoPotato: config.doForceNoPotato,
        } as SmuggleData;

        const ctx = this.dom.getInternalVMContext();
        this.wrapGuestError(() => {
            TokenMinter.bg
                .runInContext(ctx, { timeout: 3000 })
                .call(this.smuggle);
            chInfo.interpreter.runInContext(ctx, { timeout: 5000 });
        });
    }

    public delete(): void {
        this.smuggle.gcbShutdown?.();
        this.dom.window.close();
    }

    public get state(): MinterState {
        return this.t.state;
    }

    private rethrow(e: any): never {
        if (e instanceof Error) throw e;
        throw new Error(e?.message ?? "Guest error", { cause: e });
    }
    private wrapGuestError<T>(cb: () => Promise<T>): Promise<T>;
    private wrapGuestError<T>(cb: () => T): T;
    private wrapGuestError<T>(cb: () => T | Promise<T>): T | Promise<T> {
        try {
            const res = cb();
            return res instanceof Promise
                ? res.catch((e) => this.rethrow(e))
                : res;
        } catch (e) {
            this.rethrow(e);
        }
    }

    private updateResp<T extends Partial<PotResponseBase>>(
        resp: PoTokenResponse,
        update: T,
    ): T & PoTokenResponse {
        return Object.assign(resp, update);
    }

    private update<T extends TokenMinterData>(update: T): T {
        return Object.assign(this.t, update);
    }

    private as<State extends MinterState>(): asserts this is {
        t: { state: State };
    } {}

    public async getSnapshot(
        challenge: string,
        resp: PoTokenResponse,
    ): Promise<PotResp<MinterState.NeedsIntegrityToken>> {
        this.as<MinterState.Uninitialised>();

        const snapshot = await this.wrapGuestError(async () => {
            this.smuggle.gcbBg(challenge);
            return await this.snapshot.promise;
        });

        const t = this.update({
            state: MinterState.NeedsIntegrityToken,
        });

        return this.updateResp(resp, {
            state: t.state,
            snapshot,
        });
    }

    public async onIntegrityToken(
        resp: PoTokenResponse,
        integrityToken: string,
        expiry: number,
    ): Promise<PotResp<MinterState.MinterAvailable>> {
        this.as<MinterState.NeedsIntegrityToken>();

        this.expiry = expiry;

        const minter = await this.wrapGuestError(async () => {
            this.smuggle.gcbContinue(integrityToken);
            return await this.minter.promise;
        });

        const t = this.update({
            state: MinterState.MinterAvailable,
            minter,
        });

        return this.updateResp(resp, {
            state: t.state,
        });
    }

    public onContentBinding(
        resp: PoTokenResponse,
        contentBinding: string,
    ): PotResp<MinterState.MinterAvailable> {
        this.as<MinterState.MinterAvailable>();

        return this.updateResp(resp, {
            state: this.t.state,
            poToken: this.t.minter(contentBinding),
        });
    }
}

class LRUCache<T> {
    private readonly map = new Map<string, T>();
    public constructor(
        public readonly capacity: number,
        public readonly deletor?: (this: LRUCache<T>, elem: T) => void,
    ) {
        if (capacity < 0) throw new Error("negative capacity is not allowed");
    }

    public clear(): void {
        if (this.deletor) for (const v of this.map.values()) this.deletor(v);
        this.map.clear();
    }

    public delete(key: string): boolean {
        if (this.deletor) {
            const v = this.map.get(key);
            if (v) this.deletor(v);
        }
        return this.map.delete(key);
    }

    public get(key: string): T | undefined {
        return this.map.get(key);
    }

    public get size(): number {
        return this.map.size;
    }

    public set<U extends T>(key: string, value: U): U {
        if (this.capacity) this.map.set(key, value);
        if (this.map.size <= this.capacity) return value;

        if (this.deletor) {
            for (const [key, val] of this.map) {
                this.deletor(val);
                this.map.delete(key);
                if (this.map.size <= this.capacity) return value;
            }
        } else {
            for (const key of this.map.keys()) {
                this.map.delete(key);
                if (this.map.size <= this.capacity) return value;
            }
        }
        throw new Error("unreachable");
    }

    public get keys(): string[] {
        return Array.from(this.map.keys());
    }

    public forEach(
        callback: (value: T, key: string, map: this) => void,
        thisArg?: any,
    ): void {
        this.map.forEach((v, k) => callback.call(thisArg, v, k, this));
    }
}

type SessionStatistics = Partial<
    Record<
        | "mintRequests"
        | "fetch"
        | "fetchAttempts"
        | "tokensMinted"
        | "reqErrors"
        | "challengesExecuted"
        | "integrityTokenResolved"
        | "integrityTokensStolen"
        | "itCacheApplied"
        | "autoPrune",
        number
    >
>;

class Counter {
    public readonly stats: SessionStatistics = {};

    inc(key: keyof SessionStatistics): number {
        return (this.stats[key] = (this.stats[key] || 0) + 1);
    }
}

export interface StaticPotCache {
    [contentBinding: string]: {
        poToken: string;
        expiresAt: Date;
    };
}

class Logger {
    readonly debug: (msg: string) => void;
    readonly log: (msg: string) => void;

    constructor(verbose: boolean) {
        const log = (message: string) => {
                process.stderr.write(`${message}\n`);
            },
            nop = () => {};

        this.debug = verbose ? log : nop;
        this.log = log;
    }
}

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

export class SessionManager {
    private static readonly SUPPORTED_PROXY_PROTOCOLS = new Set([
        "http:",
        "https:",
        "socks:",
        "socks4:",
        "socks4a:",
        "socks5:",
        "socks5h:",
    ]);
    private _minterCache;
    private _scriptCache;
    private itCache = {
        integrityToken: "",
        expiry: -1,
    };
    private config: CoreConfig;
    private logger: Logger;
    private bgFetch: typeof fetch;
    private counter = new Counter();
    private pruneIntervalTimer;

    private cfgFromFile(configDir: string | undefined): SessionManagerConfig {
        if (!configDir) return {};
        const configFile = resolvePath(configDir, "config.json5");
        if (!existsSync(configFile)) return {};
        return JSON5.parse(readFileSync(configFile).toString());
    }

    constructor(
        configDir: string | undefined,
        public staticCache?: StaticPotCache,
    ) {
        const {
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
        } = this.cfgFromFile(configDir);
        this.logger = new Logger(verbose);
        this.config = {
            staticCacheTtlMs,
            minterMaxTtlMs,
            doCheckInterpreterHash,
            interpreterOverrideDir,
            doLoadInterpFromNetwork,
            minterInitialTtlMs,
            doStealIntegrityToken,
            doForceNoPotato,
        };
        this.bgFetch = this.getFetch(
            proxy,
            fetchRetries,
            fetchRetryInterval,
            useHttp2,
        );
        if (pruneIntervalMs !== null)
            this.pruneIntervalTimer = setInterval(
                () => this.autoPrune(),
                pruneIntervalMs,
            );
        this._minterCache = new LRUCache(
            minterLruCapacity,
            (minter: TokenMinter) => minter.delete(),
        );
        this._scriptCache = new LRUCache<Script>(scriptLruCapacity);
    }

    public close() {
        // clean up the doms
        this._minterCache.clear();
        this.cleanupStaticCache();
        if (this.pruneIntervalTimer) {
            clearInterval(this.pruneIntervalTimer);
            this.pruneIntervalTimer = undefined;
        }
    }

    public invalidateCache() {
        if (this.staticCache !== undefined) this.staticCache = {};
        this._minterCache.clear();
        this._scriptCache.clear();
        this.itCache.expiry = -1;
    }

    public invalidateIT() {
        this.itCache.expiry = -1;
    }

    public autoPrune() {
        this.counter.inc("autoPrune");
        const now = performance.now();
        this._minterCache.forEach((v, k) => {
            if (now > v.expiry) this._minterCache.delete(k);
        });
    }

    public cleanupStaticCache() {
        for (const contentBinding in this.staticCache) {
            const sessionData = this.staticCache[contentBinding];
            if (sessionData && new Date() > sessionData.expiresAt)
                delete this.staticCache[contentBinding];
        }
    }

    public vmIds(): string[] {
        return this._minterCache.keys;
    }

    public get status() {
        return {
            config: this.config,
            stats: this.counter.stats,
            cache: {
                script: [this._scriptCache.size, this._scriptCache.capacity],
                minter: [this._minterCache.size, this._minterCache.capacity],
            },
        };
    }

    private async fetchScriptText(interpreterHash: string): Promise<string> {
        const filename = `${interpreterHash}.js`;
        if (this.config.interpreterOverrideDir) {
            try {
                const buf = await readFile(
                    resolvePath(this.config.interpreterOverrideDir, filename),
                );
                return buf.toString();
            } catch (e) {
                this.logger.debug(
                    `Failed to read interpreter override file ${filename} (${e}).`,
                );
            }
        }
        if (this.config.doLoadInterpFromNetwork) {
            const interpreterJSResponse = await this.bgFetch(
                `https://www.google.com/js/th/${filename}`,
            );
            return await interpreterJSResponse.text();
        }
        throw new Error(
            "Could not get interpreter JS via either network or local override",
        );
    }

    private async getChallengeInfo(
        webpage: string,
        bypassCache?: boolean,
    ): Promise<BGChallengeInfo> {
        try {
            this.logger.debug("Using challenge from the webpage");

            const ytcfgMatch = webpage.match(/ytcfg\.set\(({.+?})\);/s);
            if (!ytcfgMatch) throw new Error("Could not find ytcfg");
            const ytcfg = JSON.parse(ytcfgMatch[1] as string);

            const attMatch = webpage.match(
                /window\.ytAtN\(\s*({[\s\S]*?})\s*\)/,
            );
            if (!attMatch) throw new Error("Could not match ytAtN challenge");
            const attData = JSON5.parse(attMatch[1] as string);
            const { challenge, bgChallenge } = JSON5.parse(attData.R);

            const { program, globalName, interpreterHash } = bgChallenge;
            if (!program || !globalName || !interpreterHash)
                throw new Error("invalid challenge info");
            if (!/^[\w-]{42}[048AEIMQUYcgkosw]$/.test(interpreterHash))
                throw new Error("unexpected interpreter hash format");

            let interpreter: Script | undefined;
            if (!bypassCache)
                interpreter = this._scriptCache.get(interpreterHash);

            if (interpreter === undefined) {
                const interpreterJS =
                    await this.fetchScriptText(interpreterHash);
                if (!interpreterJS) throw new Error("js source empty");

                if (this.config.doCheckInterpreterHash) {
                    const myHash = Buffer.from(
                        await crypto.subtle.digest(
                            "SHA-256",
                            new TextEncoder().encode(interpreterJS),
                        ),
                    ).toString("base64url"); // this strips the padding
                    if (myHash !== interpreterHash)
                        throw new Error(
                            `interpreter js hash check failed! got ${myHash}, expected ${interpreterHash}`,
                        );
                }

                this._scriptCache.set(
                    interpreterHash,
                    (interpreter = new Script(interpreterJS)),
                );
            }
            return {
                program,
                globalName,
                interpreter,
                ytcfg,
                challenge,
            };
        } catch (e) {
            throw new Error("Could not get BotGuard challenge", { cause: e });
        }
    }

    private getProxyDispatcher({
        proxy,
        sourceAddress,
        disableTlsVerification,
    }: ProxyConfig): Agent | undefined {
        let ipFamily: number | undefined = undefined;
        if (sourceAddress) ipFamily = sourceAddress?.includes(":") ? 6 : 4;
        let proxyUrl: URL | undefined;
        if (proxy) {
            // Normalize and sanitize the proxy URL
            try {
                proxyUrl = new URL(proxy);
            } catch {
                proxy = `http://${proxy}`;
                try {
                    proxyUrl = new URL(proxy);
                } catch (e) {
                    throw new Error(`Invalid proxy URL: ${proxy}`, {
                        cause: e,
                    });
                }
            }
            if (
                !SessionManager.SUPPORTED_PROXY_PROTOCOLS.has(proxyUrl.protocol)
            ) {
                throw new Error(
                    `Unsupported proxy protocol: ${proxyUrl.protocol}`,
                );
            }
        }

        if (!proxyUrl) {
            return new Agent({
                localAddress: sourceAddress,
                family: ipFamily,
                rejectUnauthorized: !disableTlsVerification,
            });
        }
        // Proxy must be a string as long as the URL is truthy
        const pxyStr = proxy!;
        const { password } = proxyUrl;

        const loggedProxy = password
            ? pxyStr.replace(password, "****")
            : pxyStr;

        this.logger.log(`Using proxy: ${loggedProxy}`);
        try {
            return new ProxyAgent({
                getProxyForUrl: () => pxyStr,
                localAddress: sourceAddress,
                family: ipFamily,
                rejectUnauthorized: !disableTlsVerification,
            });
        } catch (e) {
            throw new Error(`Failed to create proxy agent for ${loggedProxy}`, {
                cause: e,
            });
        }
    }

    private getFetch(
        proxy: ProxyConfig,
        maxRetries: number,
        intervalMs: number,
        useHttp2: boolean,
    ): typeof fetch {
        const { counter, logger } = this;
        const agent = this.getProxyDispatcher(proxy);
        return async (url: any, options: any): Promise<any> => {
            const method = (options?.method || "GET").toUpperCase();
            counter.inc("fetch");
            for (let attempts = 1; attempts <= maxRetries; attempts++) {
                counter.inc("fetchAttempts");
                logger.debug(`${method} ${url}`);
                try {
                    const ctype = method === "POST" && {
                        "content-type": "application/json",
                    };
                    const axiosOpt: AxiosRequestConfig = {
                        headers: { ...ctype, ...options?.headers },
                        params: options?.params,
                        httpsAgent: agent,
                        proxy: false,
                        httpVersion: useHttp2 ? 2 : 1,
                    };
                    const response = await (method === "GET"
                        ? axios.get(url, axiosOpt)
                        : axios.post(url, options?.body, axiosOpt));

                    return {
                        ok: response.status >= 200 && response.status < 300,
                        status: response.status,
                        json: () => response.data,
                        text: () =>
                            typeof response.data === "string"
                                ? response.data
                                : JSON.stringify(response.data),
                    };
                } catch (e) {
                    if (attempts >= maxRetries)
                        throw new Error(
                            `Error reaching ${method} ${url}: All ${attempts} retries failed.`,
                            { cause: e },
                        );
                    await new Promise((resolve) =>
                        setTimeout(resolve, intervalMs),
                    );
                }
            }
        };
    }

    public async onRequest({
        vmId,
        contentBinding,
        webpage,
        integrityToken,
        itTtlSec,
        bypassCache,
    }: PoTokenRequest): Promise<PoTokenResponse> {
        this.cleanupStaticCache();
        this.counter.inc("mintRequests");
        if (!/^[a-f0-9]{96}$/.test(vmId))
            return {
                vmId,
                state: MinterState.Uninitialised,
                error: "Invalid vmId",
            };
        if (!contentBinding || typeof contentBinding !== "string")
            return {
                vmId,
                state: MinterState.Uninitialised,
                error: "Invalid contentBinding",
            };

        if (!bypassCache && this.staticCache) {
            const sessionData = this.staticCache[contentBinding];
            if (sessionData) {
                this.logger.log(
                    `POT for ${contentBinding} still fresh, returning cached token`,
                );
                return {
                    vmId,
                    state: MinterState.Uninitialised,
                    poToken: sessionData.poToken,
                };
            }
        }

        const now = performance.now();
        let tokenMinter: TokenMinter | undefined;
        if (!bypassCache) {
            tokenMinter = this._minterCache.get(vmId);
            if (tokenMinter && now > tokenMinter.expiry)
                tokenMinter = undefined;
        }
        let resp: PoTokenResponse = {
            vmId,
            state: MinterState.Uninitialised,
        };
        let workDone = false;

        try {
            statem: {
                if (!tokenMinter?.state) {
                    if (!webpage) break statem;
                    workDone = true;

                    const info = await this.getChallengeInfo(
                        webpage,
                        bypassCache,
                    );
                    this._minterCache.set(
                        vmId,
                        (tokenMinter = new TokenMinter(
                            info,
                            this.logger,
                            this.config,
                        )),
                    );
                    this.counter.inc("challengesExecuted");
                    resp = await tokenMinter.getSnapshot(info.challenge, resp);
                    tokenMinter.expiry = now + this.config.minterInitialTtlMs;
                }

                if (tokenMinter.state === MinterState.NeedsIntegrityToken) {
                    let itTtlMs = this.config.minterMaxTtlMs;
                    if (typeof itTtlSec === "number")
                        itTtlMs = Math.min(
                            this.config.minterMaxTtlMs,
                            itTtlSec * 1000,
                        );
                    let expiry = now + itTtlMs;

                    if (!integrityToken) {
                        if (bypassCache || now > this.itCache.expiry)
                            break statem;
                        ({ integrityToken, expiry } = this.itCache);
                        this.counter.inc("itCacheApplied");
                    }
                    workDone = true;

                    resp = await tokenMinter.onIntegrityToken(
                        resp,
                        integrityToken,
                        expiry,
                    );
                    this.counter.inc("integrityTokenResolved");

                    // if onIntegrityToken succeeded, the token is valid
                    // in this case, we could steal the token as ITs are global
                    if (
                        this.config.doStealIntegrityToken &&
                        tokenMinter.expiry > this.itCache.expiry
                    ) {
                        this.counter.inc("integrityTokensStolen");
                        this.itCache = {
                            integrityToken,
                            expiry,
                        };
                    }
                }

                if (tokenMinter.state === MinterState.MinterAvailable) {
                    workDone = true;
                    resp = tokenMinter.onContentBinding(resp, contentBinding);
                    this.counter.inc("tokensMinted");

                    if (this.staticCache)
                        this.staticCache[contentBinding] = {
                            poToken: resp.poToken,
                            expiresAt: new Date(
                                Date.now() + this.config.staticCacheTtlMs,
                            ),
                        };
                }
            }

            if (!workDone)
                throw new Error(
                    "No work done due to insufficient information provided",
                );

            if (!tokenMinter?.state) this._minterCache.delete(vmId);
            else this._minterCache.set(vmId, tokenMinter);
            return resp;
        } catch (e) {
            this.counter.inc("reqErrors");
            if (e?.stack) this.logger.log(e.stack);
            return {
                vmId,
                state: MinterState.Uninitialised,
                error: strerror(e),
            };
        }
    }

    /** @deprecated pending removal */
    public async getVisitorData(): Promise<string | undefined> {
        const innertube = await Innertube.create({
            retrieve_player: false,
            fetch: this.bgFetch,
        });
        return innertube.session.context.client.visitorData;
    }
}
