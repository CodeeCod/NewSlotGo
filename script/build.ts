import { build as esbuild } from "esbuild";
import { build as viteBuild } from "vite";
import { rm, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";

// server deps to bundle to reduce openat(2) syscalls
// which helps cold start times
const allowlist = [
  "@google/generative-ai",
  "axios",
  "cors",
  "date-fns",
  "drizzle-orm",
  "drizzle-zod",
  "express",
  "express-rate-limit",
  "express-session",
  "jsonwebtoken",
  "memorystore",
  "multer",
  "nanoid",
  "nodemailer",
  "openai",
  "passport",
  "passport-local",
  "stripe",
  "uuid",
  "ws",
  "xlsx",
  "zod",
  "zod-validation-error",
];

function getBuildVersion(packageVersion: string): string {
  const commit = process.env.GITHUB_SHA
    || process.env.AMVERA_GIT_COMMIT
    || (() => {
      try {
        return execFileSync("git", ["rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
      } catch {
        return "";
      }
    })();
  const buildId = commit ? commit.slice(0, 12) : new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
  return process.env.SLOTGO_BUILD_VERSION || `${packageVersion}+${buildId}`;
}

async function buildAll() {
  await rm("dist", { recursive: true, force: true });

  const pkg = JSON.parse(await readFile("package.json", "utf-8"));
  process.env.SLOTGO_BUILD_VERSION = getBuildVersion(pkg.version || "0.0.0");
  console.log(`SlotGo build version: ${process.env.SLOTGO_BUILD_VERSION}`);

  console.log("building client...");
  await viteBuild();

  console.log("building server...");
  const allDeps = [
    ...Object.keys(pkg.dependencies || {}),
    ...Object.keys(pkg.devDependencies || {}),
  ];
  const externals = allDeps.filter((dep) => !allowlist.includes(dep));

  await esbuild({
    entryPoints: ["server/index.ts"],
    platform: "node",
    bundle: true,
    format: "cjs",
    outfile: "dist/index.cjs",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
    minify: true,
    external: externals,
    logLevel: "info",
  });
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
