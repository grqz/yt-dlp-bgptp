import {
    SessionManager,
    StaticPotCache,
    PoTokenRequest,
} from "./session_manager.ts";
import { strerror, VERSION } from "./utils.ts";
import { Command } from "commander";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline/promises";

const program = new Command()
    .option("--cache-dir <path to cache>")
    .option("--config-dir <path to config>")
    .option("--version")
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
    if (options.version) return console.log(VERSION);
    process.on("SIGINT", () => {});

    let cache: StaticPotCache | undefined;
    const cacheFile =
        options.cacheDir && path.resolve(options.cacheDir, "static.json");
    if (cacheFile) {
        try {
            const parsedCacheObj = JSON.parse(
                fs.readFileSync(cacheFile, "utf8").toString(),
            );
            cache = {};
            for (const contentBinding in parsedCacheObj) {
                const parsedCache = parsedCacheObj[contentBinding];
                if (parsedCache) {
                    const expiresAt = new Date(parsedCache.expiresAt);
                    if (isNaN(expiresAt.getTime()))
                        console.warn(
                            `Ignored cache entry: invalid expiresAt for content binding '${contentBinding}'.`,
                        );
                    else
                        cache[contentBinding] = {
                            poToken: parsedCache.poToken,
                            expiresAt,
                        };
                }
            }
        } catch (e) {
            console.warn(`Error parsing cache. e = ${e}`);
        }
    }

    const sessionManager = new SessionManager(options.configDir, cache);

    try {
        for await (const line of readline.createInterface({
            input: process.stdin,
        })) {
            let response = {};
            try {
                response = await sessionManager.onRequest(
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
        sessionManager.close();
        if (cacheFile) {
            try {
                sessionManager.cleanupStaticCache();
                fs.writeFileSync(
                    cacheFile,
                    JSON.stringify(sessionManager.staticCache),
                    "utf8",
                );
            } catch (e) {
                console.warn(`Error writing cache. ${e.stack}`);
            }
        }
    }
})();
