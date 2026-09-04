import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const outputFile = path.join(testsDir, ".dailyArchive.test.mjs");
const sourceFixture = path.join(testsDir, "dailyArchive.fixture.txt");
const cacheFile = path.join(os.tmpdir(), "rocJournalTemp_dropbox.txt");
const dropboxPath = path.join(os.tmpdir(), "umsatz-monitor-test", "journal.txt");

fs.mkdirSync(path.dirname(dropboxPath), { recursive: true });
fs.copyFileSync(sourceFixture, cacheFile);
process.env["NODE_ENV"] = "production";
process.env["DROPBOX_JOURNAL_PATH"] = dropboxPath;
delete process.env["SUMUP_API_KEY"];

await build({
  entryPoints: [path.join(testsDir, "dailyArchive.test.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: outputFile,
  sourcemap: "inline",
  external: ["@replit/connectors-sdk", "express", "pino", "pino-pretty"],
});

const result = spawnSync(process.execPath, ["--test", outputFile], {
  stdio: "inherit",
  env: process.env,
});

fs.rmSync(outputFile, { force: true });
fs.rmSync(cacheFile, { force: true });
fs.rmSync(path.dirname(dropboxPath), { recursive: true, force: true });
process.exitCode = result.status ?? 1;