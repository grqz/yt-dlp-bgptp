import { writeFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const serverHome = resolve(import.meta.dirname, "..", "..");
const vmScript = JSON.stringify(
    readFileSync(resolve(serverHome, "build", "vm", "bg.js")).toString(),
);
const embedScript = `export const vmScriptText = ${vmScript};`;
writeFileSync(
    resolve(serverHome, "src", "main", "generated", "embed.ts"),
    embedScript,
);
