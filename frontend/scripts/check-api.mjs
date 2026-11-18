import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";

const projectRoot = resolve(dirname(new URL(import.meta.url).pathname), "..");
const contractPath = resolve(projectRoot, "../contracts/openapi.json");
const generatedPath = resolve(projectRoot, "src/lib/generated/api.ts");
const cliPath = resolve(projectRoot, "node_modules/openapi-typescript/bin/cli.js");

async function generate(outputPath) {
  await new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [cliPath, contractPath, "-o", outputPath], {
      cwd: projectRoot,
      stdio: "inherit",
    });

    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      if (code === 0) {
        resolvePromise();
      } else {
        rejectPromise(new Error(`openapi-typescript exited with code ${code ?? "unknown"}`));
      }
    });
  });
}

try {
  await readFile(contractPath, "utf8");
} catch {
  console.error(`Missing ${contractPath}; the backend must publish OpenAPI before API drift can be checked.`);
  process.exit(1);
}

const temporaryDirectory = await mkdtemp(join(tmpdir(), "living-deal-twin-api-"));
const temporaryPath = join(temporaryDirectory, "api.ts");

try {
  await generate(temporaryPath);
  const [expected, actual] = await Promise.all([
    readFile(temporaryPath, "utf8"),
    readFile(generatedPath, "utf8"),
  ]);

  if (expected !== actual) {
    console.error("Generated API types are stale. Run `npm run generate:api` and review the resulting diff.");
    process.exitCode = 1;
  } else {
    console.log("Generated API types match contracts/openapi.json.");
  }
} finally {
  await rm(temporaryDirectory, { recursive: true, force: true });
}
