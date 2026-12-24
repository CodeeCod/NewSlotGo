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

function gitOutput(args: string[]): string {
  try {
    return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

function getBuildVersion(): string {
  const commit = process.env.GITHUB_SHA
    || process.env.AMVERA_GIT_COMMIT
    || gitOutput(["rev-parse", "HEAD"]);
  const subject = commit
    ? gitOutput(["show", "-s", "--format=%s", commit])
    : "";
  const runNumber = process.env.GITHUB_RUN_NUMBER;
  const fallback = commit ? commit.slice(0, 12) : new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

  // Squash-merged PR commits carry the PR title and number in their subject,
  // e.g. "Align TypeScript Node.js definitions with Node 24 (#96)".
  const label = (subject || process.env.SLOTGO_BUILD_VERSION || `Build ${fallback}`).slice(0, 110);
  return runNumber ? `${label} · #${runNumber}` : label;
}

async function buildAll() {
  await rm("dist", { recursive: true, force: true });

  process.env.SLOTGO_BUILD_VERSION = getBuildVersion();
  console.log(`SlotGo build: ${process.env.SLOTGO_BUILD_VERSION}`);

  console.log("building client...");
  await viteBuild();

  console.log("building server...");
  const pkg = JSON.parse(await readFile("package.json", "utf-8"));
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
