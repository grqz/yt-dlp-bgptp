import {
    SessionManager,
    YoutubeSessionDataCaches,
    PoTokenRequest,
} from "./session_manager.ts";
import { strerror, VERSION } from "./utils.ts";
import { Command } from "commander";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";

// Follow XDG Base Directory Specification: https://specifications.freedesktop.org/basedir-spec/latest/
let cachedir;
const homeDirectory = process.env.HOME || process.env.USERPROFILE;
const { XDG_CACHE_HOME } = process.env;
if (XDG_CACHE_HOME !== undefined) {
    cachedir = path.resolve(XDG_CACHE_HOME, "bgutil-ytdlp-pot-provider");
} else if (homeDirectory) {
    cachedir = path.resolve(
        homeDirectory,
        ".cache",
        "bgutil-ytdlp-pot-provider",
    );
} else {
    // fall back to a known path if environment variables are not found
    cachedir = path.resolve(import.meta.dirname, "..");
}
if (!fs.existsSync(cachedir)) {
    fs.mkdir(cachedir, { recursive: true }, (err) => {
        if (err) throw err;
    });
}
const CACHE_PATH = path.resolve(cachedir, "cache.json");

const program = new Command()
    .option("--version")
    .option("-v, --verbose")
    .exitOverride();

try {
    program.parse();
} catch (err) {
    if (err.code === "commander.unknownOption") {
        console.log();
        program.outputHelp();
    }
}

const options = program.opts();

(async () => {
    if (options.version) {
        console.log(VERSION);
        process.exit(0);
    }

    const verbose = options.verbose || false;
    const cache: YoutubeSessionDataCaches = {};
    if (fs.existsSync(CACHE_PATH)) {
        try {
            const parsedCaches = JSON.parse(
                fs.readFileSync(CACHE_PATH, "utf8"),
            );
            for (const contentBinding in parsedCaches) {
                const parsedCache = parsedCaches[contentBinding];
                if (parsedCache) {
                    const expiresAt = new Date(parsedCache.expiresAt);
                    if (!isNaN(expiresAt.getTime()))
                        cache[contentBinding] = {
                            poToken: parsedCache.poToken,
                            expiresAt,
                            contentBinding: contentBinding,
                        };
                    else
                        console.warn(
                            `Ignored cache entry: invalid expiresAt for content binding '${contentBinding}'.`,
                        );
                }
            }
        } catch (e) {
            console.warn(`Error parsing cache. e = ${e}`);
        }
    }

    const sessionManager = new SessionManager(verbose, cache || {});

    try {
        for await (const line of readline.createInterface({
            input: process.stdin,
        })) {
            let response = {};
            try {
                response = await sessionManager.generatePoToken(
                    JSON.parse(line) as PoTokenRequest,
                );
            } catch (e) {
                console.error(
                    `Failed while generating POT. (Caused by ${strerror(e)})`,
                );
                console.log(JSON.stringify({ error: strerror(e) }));
                continue;
            }
            console.log(JSON.stringify(response));
        }
    } finally {
        try {
            fs.writeFileSync(
                CACHE_PATH,
                JSON.stringify(
                    sessionManager.getYoutubeSessionDataCaches(true),
                ),
                "utf8",
            );
        } catch (e) {
            console.warn(`Error writing cache. ${e.stack}`);
        }
    }
})();
