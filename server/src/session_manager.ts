import axios, { AxiosRequestConfig } from "axios";
import { buildURL, getHeaders, USER_AGENT } from "bgutils-js/utils";
import JSON5 from "json5";
import { Agent } from "node:https";
import { ProxyAgent } from "proxy-agent";
import { JSDOM } from "jsdom";
import { Innertube, Context as InnertubeContext } from "youtubei.js";
import { runInContext, Script } from "node:vm";

interface YoutubeSessionData {
    poToken: string;
    contentBinding: string;
    expiresAt: Date;
}

interface BGChallengeInfo {
    globalName: string;
    interpreterHash: string;
    program: string;
    ytcfg: object;
}

type MinterCallback = (contentBinding: string) => string;
interface SmuggleData {
    // host
    hsInfo: string;
    hError: typeof Error;

    hcbGetIT: (body: string) => Promise<void>;
    hsIT: string;
    hdExpiry: number;
    hcbResolve: (cb: MinterCallback) => void;
    hcbReject: (cb: Error) => void;

    // guest
    goInfo: unknown;
    gaWpso: unknown[];
    gcbContinue: () => Promise<void>;
}

export interface PoTokenRequest {
    contentBinding?: string;
    webpage?: string;
    proxy?: string;
    bypassCache?: boolean;
    sourceAddress?: string;
    disableTlsVerification?: boolean;
    innertubeContext?: InnertubeContext;
}

const SUPPORTED_PROXY_PROTOCOLS = new Set([
    "http:",
    "https:",
    "socks:",
    "socks4:",
    "socks4a:",
    "socks5:",
    "socks5h:",
]);

export class InvalidProxyError extends Error {
    constructor(message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "InvalidProxyError";
    }
}

export interface YoutubeSessionDataCaches {
    [contentBinding: string]: YoutubeSessionData;
}

class Logger {
    readonly debug: (msg: string) => void;
    readonly log: (msg: string) => void;
    readonly warn: (msg: string) => void;
    readonly error: (msg: string) => void;

    constructor(shouldLog = true) {
        if (shouldLog) {
            this.debug = (msg: string) => {
                process.stderr.write(`${msg}\n`);
            };
            this.log = (msg: string) => {
                process.stderr.write(`${msg}\n`);
            };
        } else {
            this.debug = this.log = () => {};
        }
        this.warn = console.warn.bind(console);
        this.error = console.error.bind(console);
    }
}

class ProxySpec {
    public proxyUrl?: URL;
    public sourceAddress?: string;
    public disableTlsVerification: boolean = false;
    public readonly ipFamily?: number;
    constructor({ sourceAddress, disableTlsVerification }: Partial<ProxySpec>) {
        this.sourceAddress = sourceAddress;
        this.disableTlsVerification = disableTlsVerification || false;
        if (!this.sourceAddress) {
            this.ipFamily = undefined;
        } else {
            this.ipFamily = this.sourceAddress?.includes(":") ? 6 : 4;
        }
    }

    public get proxy(): string | undefined {
        return this.proxyUrl?.href;
    }

    public set proxy(newProxy: string | undefined) {
        if (newProxy) {
            // Normalize and sanitize the proxy URL
            let proxyUrl: URL;
            try {
                proxyUrl = new URL(newProxy);
            } catch {
                newProxy = `http://${newProxy}`;
                try {
                    proxyUrl = new URL(newProxy);
                } catch (e) {
                    throw new InvalidProxyError(
                        `Invalid proxy URL: ${newProxy}`,
                        { cause: e },
                    );
                }
            }
            if (!SUPPORTED_PROXY_PROTOCOLS.has(proxyUrl.protocol)) {
                throw new InvalidProxyError(
                    `Unsupported proxy protocol: ${proxyUrl.protocol}`,
                );
            }
            this.proxyUrl = proxyUrl;
        }
    }

    public asDispatcher(
        this: Readonly<this>,
        logger: Logger,
    ): Agent | undefined {
        const { proxyUrl, sourceAddress, disableTlsVerification } = this;
        if (!proxyUrl) {
            return new Agent({
                localAddress: sourceAddress,
                family: this.ipFamily,
                rejectUnauthorized: !disableTlsVerification,
            });
        }
        // Proxy must be a string as long as the URL is truthy
        const pxyStr = this.proxy!;
        const { password } = proxyUrl;

        const loggedProxy = password
            ? pxyStr.replace(password, "****")
            : pxyStr;

        logger.log(`Using proxy: ${loggedProxy}`);
        try {
            return new ProxyAgent({
                getProxyForUrl: () => pxyStr,
                localAddress: sourceAddress,
                family: this.ipFamily,
                rejectUnauthorized: !disableTlsVerification,
            });
        } catch (e) {
            throw new Error(`Failed to create proxy agent for ${loggedProxy}`, {
                cause: e,
            });
        }
    }
}

class CacheSpec {
    constructor(
        public pxySpec: ProxySpec,
        public ip: string | null,
    ) {}
    public get key(): string {
        return JSON.stringify(
            this.ip || [this.pxySpec.proxy, this.pxySpec.sourceAddress],
        );
    }
}

type TokenMinter = {
    expiry: number;
    integrityToken: string;
    minter: MinterCallback;
    dom: JSDOM;
};

type MinterCache = Map<string, TokenMinter>;
type ScriptCache = Map<string, Script>;

export class SessionManager {
    // hardcoded API key that has been used by youtube for years
    private static readonly REQUEST_KEY = "O43z0dpjhgX20SCx4KAo";
    private static readonly initScript = new Script(`
        window.smuggle.goInfo = JSON.parse(window.smuggle.hsInfo);
        window.yt = {config_: window.smuggle.goInfo.ytcfg};
    `);
    private static readonly bgScript = new Script(`

        (async function () {
            const {ytcfg, globalName, program} = this.goInfo;
            console.warn(globalThis === window, globalThis === this, globalThis === self,
                    yt.config_ instanceof Object);
            try {
                const vm = globalThis[globalName];
                if (!vm)
                    throw new this.hError('VM not found');
                if (!vm.a)
                    throw new this.hError('VM init fn not found');
                const vmFns = {};
                const asnap = await new Promise(resolve=>vm.a(
                    program,
                    resolve,
                    true,
                    undefined,
                    function() { },
                    [[], []]));
                if (!asnap)
                    throw new this.hError('asnap not found');
                this.gaWpso = [];
                const resp = await new Promise(resolve=>asnap(resolve, [
                    void 0, void 0,
                    this.gaWpso, void 0,
                ]));
                this.hcbGetIT(resp);
                smuggle.gcbContinue = async function (){
                    try {
                        const it = new Uint8Array(
                            [ ...this.hsIT ].map(
                                (char) => char.charCodeAt(0)
                            )
                        );

                        const getm = this.gaWpso[0];
                        if (!getm)
                            throw new this.hError('PMD getminter');
                        const cb = await getm(it);
                        if (!(cb instanceof Function))
                            throw new this.hError('APF func');
                        this.hcbResolve((contentBinding)=>{
                            const raw = cb(
                                new TextEncoder().encode(contentBinding),
                            )
                            if (!raw)
                                throw new this.hError('YNJ:Undefined');
                            if (!(raw instanceof Uint8Array))
                                throw new this.hError('ODM:Invalid');
                            return btoa(String.fromCharCode(...raw))
                                .replace('+', '-')
                                .replace('/', '_');
                        });
                    } catch (e) {
                        this.hcbReject(e);
                    }
                };
            } catch(e) {
                this.hcbReject(e);
            }
        }).call(smuggle);

    `);
    private static readonly resolveITScript = new Script("smuggle.gcbContinue();");
    private _minterCache: MinterCache = new Map();
    private _scriptLruCache: ScriptCache = new Map();
    private TOKEN_TTL_HOURS: number;
    private logger: Logger;

    constructor(
        shouldLog = true,
        // This needs to be reworked as POTs are IP-bound
        private youtubeSessionDataCaches?: YoutubeSessionDataCaches,
    ) {
        this.logger = new Logger(shouldLog);
        this.TOKEN_TTL_HOURS = process.env.TOKEN_TTL
            ? parseInt(process.env.TOKEN_TTL)
            : 6;
    }

    public invalidateCaches() {
        this.setYoutubeSessionDataCaches();
        this._minterCache.clear();
    }

    public invalidateIT() {
        this._minterCache.clear();
    }

    public cleanupCaches() {
        for (const contentBinding in this.youtubeSessionDataCaches) {
            const sessionData = this.youtubeSessionDataCaches[contentBinding];
            if (sessionData && new Date() > sessionData.expiresAt)
                delete this.youtubeSessionDataCaches[contentBinding];
        }
    }

    public getYoutubeSessionDataCaches(cleanup = false) {
        if (cleanup) this.cleanupCaches();
        return this.youtubeSessionDataCaches;
    }

    public setYoutubeSessionDataCaches(
        youtubeSessionData?: YoutubeSessionDataCaches,
    ) {
        this.youtubeSessionDataCaches = youtubeSessionData;
    }

    public get minterCache(): MinterCache {
        return this._minterCache;
    }

    private async getChallengeInfo(
        bgFetch: typeof fetch,
        webpage?: string,
    ): Promise<BGChallengeInfo> {
        try {
            if (!webpage) {
                const pageResponse = await bgFetch("https://www.youtube.com", {
                    headers: {
                        accept: "*/*",
                        "accept-language": "en-US,en;q=0.7",
                        "user-agent": USER_AGENT,
                    },
                });
                webpage = await pageResponse.text();
                this.logger.debug("Using challenge from the homepage");
            } else {
                this.logger.debug("Using challenge from the webpage");
            }

            const ytcfgMatch = webpage.match(/ytcfg\.set\(({.+?})\);/s);
            if (!ytcfgMatch) throw new Error("Could not find ytcfg");
            const ytcfg = JSON.parse(ytcfgMatch[1] as string);

            const attMatch = webpage.match(
                /window\.ytAtN\(\s*({[\s\S]*?})\s*\)/,
            );
            if (!attMatch) throw new Error("Could not match ytAtN challenge");
            const attData = JSON5.parse(attMatch[1] as string);
            const { bgChallenge } = JSON5.parse(attData.R);

            const { program, globalName, interpreterHash } = bgChallenge;
            if (program && globalName && interpreterHash) {
                return {
                    program,
                    globalName,
                    interpreterHash,
                    ytcfg,
                };
            }
            throw new Error("invalid challenge info");
        } catch (e) {
            throw new Error("Could not get BotGuard challenge", { cause: e });
        }
    }

    private async generateTokenMinter(
        cacheSpec: CacheSpec,
        bgFetch: typeof fetch,
        webpage?: string,
    ): Promise<TokenMinter> {
        const challengeInfo = await this.getChallengeInfo(bgFetch, webpage);

        const { interpreterHash } = challengeInfo;
        if (!/^[\w-]{43}$/.test(interpreterHash))
            throw new Error("unexpected interpreter hash format");
        let ijs = this._scriptLruCache.get(interpreterHash);
        if (ijs === undefined) {
            const interpreterJSResponse = await bgFetch(
                `https://www.google.com/js/th/${interpreterHash}.js`,
            );
            const interpreterJS = await interpreterJSResponse.text();
            if (!interpreterJS) throw new Error("could not get js source");

            this._scriptLruCache.delete(interpreterHash);
            this._scriptLruCache.set(interpreterHash, ijs = new Script(interpreterJS));
            if (this._scriptLruCache.size > 6)
                this._scriptLruCache.delete(this._scriptLruCache.keys().next().value!);
        }

        const dom = new JSDOM(
            '<!DOCTYPE html><html lang="en"><head><title></title></head><body></body></html>',
            {
                url: "https://www.youtube.com/",
                referrer: "https://www.youtube.com/",
                resources: { userAgent: USER_AGENT },
                runScripts: "outside-only",
            },
        );
        const ctx = dom.getInternalVMContext();
        const smuggle: Partial<SmuggleData> = {
            hsInfo: JSON.stringify(challengeInfo),
            hError: Error,
            async hcbGetIT(sshot: string) {
                try {
                    // TODO: statem, reduce args, delegate IT to client
                    const integrityTokenResp = await bgFetch(
                        buildURL("GenerateIT"),
                        {
                            method: "POST",
                            headers: getHeaders(),
                            body: JSON.stringify([SessionManager.REQUEST_KEY, sshot]),
                        },
                    );

                    const [
                        integrityToken,
                        estimatedTtlSecs,
                        mintRefreshThreshold,
                        websafeFallbackToken,
                    ] = (await integrityTokenResp.json()) as [
                        string,
                        number,
                        number,
                        string,
                    ];

                    if (!integrityToken) throw new Error("no it");
                    console.warn(integrityToken);
                    smuggle.hsIT = atob(
                        integrityToken.replace("-", "+").replace("_", "/"),
                    );
                    smuggle.hdExpiry =
                        performance.now() +
                        Math.min(43200, estimatedTtlSecs) * 1000;
                    SessionManager.resolveITScript.runInContext(ctx, {timeout: 5000});
                } catch (e) {
                    (this as SmuggleData).hcbReject(e);
                }
            },
        };
        dom.window.smuggle = smuggle;

        const cb = await new Promise((res, rej) => {
            smuggle.hcbResolve = res;
            smuggle.hcbReject = rej;
            SessionManager.initScript.runInContext(ctx, {timeout: 1000});
            ijs.runInContext(ctx, {timeout: 5000});
            SessionManager.bgScript.runInContext(ctx, {timeout: 5000});
        });
        // TODO: kill clients on timeout(?)
        const fullSmuggle = smuggle as SmuggleData;
        const tm: TokenMinter = {
            expiry: fullSmuggle.hdExpiry,
            integrityToken: fullSmuggle.hsIT,
            minter: cb as MinterCallback,
            dom,
        };
        this._minterCache.set(cacheSpec.key, tm);
        return tm;
    }

    private async tryMintPOT(
        contentBinding: string,
        tokenMinter: TokenMinter,
    ): Promise<YoutubeSessionData> {
        this.logger.log(`Generating POT for ${contentBinding}`);
        try {
            const poToken = await tokenMinter.minter(contentBinding);
            if (poToken) {
                this.logger.log(`poToken: ${poToken}`);
                const youtubeSessionData: YoutubeSessionData = {
                    contentBinding,
                    poToken,
                    expiresAt: new Date(
                        Date.now() + this.TOKEN_TTL_HOURS * 60 * 60 * 1000,
                    ),
                };
                if (this.youtubeSessionDataCaches)
                    this.youtubeSessionDataCaches[contentBinding] =
                        youtubeSessionData;
                return youtubeSessionData;
            } else throw new Error("Unexpected empty POT");
        } catch (e) {
            throw new Error(
                `Failed to mint POT for ${contentBinding}: ${e.message}`,
                { cause: e },
            );
        }
    }

    private getFetch(
        proxySpec: ProxySpec,
        maxRetries: number,
        intervalMs: number,
    ): typeof fetch {
        const { logger } = this;
        return async (url: any, options: any): Promise<any> => {
            const method = (options?.method || "GET").toUpperCase();
            for (let attempts = 1; attempts <= maxRetries; attempts++) {
                logger.debug(`${method} ${url}`);
                try {
                    const ctype =
                        method === "POST"
                            ? { "content-type": "application/json" }
                            : {};
                    const axiosOpt: AxiosRequestConfig = {
                        headers: { ...ctype, ...options?.headers },
                        params: options?.params,
                        httpsAgent: proxySpec.asDispatcher(logger),
                        proxy: false,
                        httpVersion: 2,
                    };
                    const response = await (method === "GET"
                        ? axios.get(url, axiosOpt)
                        : axios.post(url, options?.body, axiosOpt));

                    return {
                        ok: response.status >= 200 && response.status < 300,
                        status: response.status,
                        json: async () => response.data,
                        text: async () =>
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

    async generatePoToken({
        contentBinding,
        webpage,
        proxy,
        bypassCache,
        sourceAddress,
        disableTlsVerification,
        innertubeContext,
    }: PoTokenRequest): Promise<YoutubeSessionData> {
        this.cleanupCaches();

        const pxySpec = new ProxySpec({
            sourceAddress,
            disableTlsVerification,
        });
        if (proxy) {
            pxySpec.proxy = proxy;
        } else {
            pxySpec.proxy =
                process.env.HTTPS_PROXY ||
                process.env.HTTP_PROXY ||
                process.env.ALL_PROXY;
        }

        const cacheSpec = new CacheSpec(
            pxySpec,
            innertubeContext?.client.remoteHost || null,
        );

        const bgFetch = this.getFetch(pxySpec, 3, 5000);
        if (!contentBinding && innertubeContext) {
            this.logger.warn(
                "No content binding provided, using the one from the supplied Innertube context...",
            );
            contentBinding = innertubeContext.client.visitorData;
        }

        if (!contentBinding) {
            this.logger.warn(
                "No content binding provided, generating visitor data via Innertube...",
            );
            const innertube = await Innertube.create({
                retrieve_player: false,
                fetch: bgFetch,
            });
            contentBinding = innertube.session.context.client.visitorData;
        }

        if (!contentBinding) throw new Error("Unable to generate visitor data");

        if (!bypassCache) {
            if (this.youtubeSessionDataCaches) {
                const sessionData =
                    this.youtubeSessionDataCaches[contentBinding];
                if (sessionData) {
                    this.logger.log(
                        `POT for ${contentBinding} still fresh, returning cached token`,
                    );
                    return sessionData;
                }
            }
            let tokenMinter = this._minterCache.get(cacheSpec.key);
            if (tokenMinter) {
                // Replace minter if expired
                if (performance.now() >= tokenMinter.expiry) {
                    this.logger.log("POT minter expired, getting a new one");
                    tokenMinter = await this.generateTokenMinter(
                        cacheSpec,
                        bgFetch,
                        webpage,
                    );
                }
                return await this.tryMintPOT(contentBinding, tokenMinter);
            }
        }

        const tokenMinter = await this.generateTokenMinter(
            cacheSpec,
            bgFetch,
            webpage,
        );
        return await this.tryMintPOT(contentBinding, tokenMinter);
    }
}
