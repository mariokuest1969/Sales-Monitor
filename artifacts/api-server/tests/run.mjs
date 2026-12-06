import { build } from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const testFiles = [
  "dailyArchive.test.ts",
  "dropboxCredentials.test.ts",
  "monthlyArchive.test.ts",
  "revenueReporting.test.ts",
  "cardReconciliation.test.ts",
  "historicalReconciliation.test.ts",
  "sumupResilience.test.ts",
  "voucherTotals.test.ts",
  "../../umsatz-monitor/tests/cardReconciliation.test.ts",
  "../../umsatz-monitor/tests/paymentStatus.test.ts",
  "../../umsatz-monitor/tests/bonFeedSearch.test.ts",
];
const outputFiles = testFiles.map((file, index) => path.join(testsDir, `.test-${index}.cjs`));
const sourceFixture = path.join(testsDir, "dailyArchive.fixture.txt");
const isolatedDir = fs.mkdtempSync(path.join(os.tmpdir(), "umsatz-monitor-test-"));
const cacheFile = path.join(isolatedDir, "cache.txt");
const dropboxPath = path.join(isolatedDir, "journal.txt");

fs.mkdirSync(path.dirname(dropboxPath), { recursive: true });
fs.copyFileSync(sourceFixture, cacheFile);
process.env["NODE_ENV"] = "production";
process.env["DROPBOX_JOURNAL_PATH"] = dropboxPath;
process.env["DROPBOX_CACHE_FILE"] = cacheFile;
process.env["GUESTS_LOG_FILE"] = path.join(isolatedDir, "guests.csv");
process.env["DISABLE_STORED_APP_SETTINGS"] = "1";
delete process.env["SUMUP_API_KEY"];

for (let index = 0; index < testFiles.length; index++) {
  await build({
    entryPoints: [path.join(testsDir, testFiles[index])],
    bundle: true,
    format: "cjs",
    platform: "node",
    outfile: outputFiles[index],
    sourcemap: "inline",
    external: ["@replit/connectors-sdk", "express", "pino", "pino-pretty"],
  });
}

const result = spawnSync(process.execPath, ["--test", ...outputFiles], {
  stdio: "inherit",
  env: process.env,
});

for (const outputFile of outputFiles) {
  fs.rmSync(outputFile, { force: true });
}
fs.rmSync(cacheFile, { force: true });
fs.rmSync(path.dirname(dropboxPath), { recursive: true, force: true });
process.exitCode = result.status ?? 1;