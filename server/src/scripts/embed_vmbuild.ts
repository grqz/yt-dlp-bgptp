import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const serverHome = resolve(import.meta.dirname, "..", "..");
const embedScript = `export const vmScriptText = ${JSON.stringify(
    readFileSync(resolve(serverHome, "build", "vm", "bg.js")).toString(),
)};
export const version = ${JSON.stringify(
    JSON.parse(readFileSync(resolve(serverHome, "package.json")).toString())
        .version,
)}`;
writeFileSync(
    resolve(serverHome, "src", "main", "generated", "embed.ts"),
    embedScript,
);
