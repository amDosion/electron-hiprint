"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..", "..", "..");

const warningPatterns = [
  {
    id: "ROLLUP-LARGE-CHUNK",
    pattern: /Some chunks are larger than .* after minification/i,
  },
  {
    id: "ROLLUP-ANNOTATION",
    pattern:
      /@__NO_SIDE_EFFECTS__|A comment[\s\S]*#__PURE__[\s\S]*Rollup cannot interpret/i,
  },
  {
    id: "NODE-DEP0190",
    pattern:
      /\bDEP0190\b|Passing args to a child process with shell option true/i,
  },
  {
    id: "NODE-DEPRECATION",
    pattern: /DeprecationWarning/i,
  },
  {
    id: "BUILD-WARNING",
    pattern:
      /(?:^|\n)\s*(?:\[plugin [^\]]+\]\s*)?\(!\)|\bwarn(?:ing)?s?\b/i,
  },
];

const nodeWarningSuppressionPattern =
  /(?:^|\s)--(?:no-warnings|no-deprecation)(?:=(?:true|1))?(?=\s|$)|(?:^|\s)--(?:disable-warning|redirect-warnings)(?:=|\s|$)/;

function findBuildWarnings(output) {
  const normalized = output.replace(/\x1b\[[0-9;]*m/g, "");
  return warningPatterns
    .filter(({ pattern }) => pattern.test(normalized))
    .map(({ id }) => id);
}

function assertDetectorCoverage() {
  const samples = [
    "Some chunks are larger than 500 kB after minification.",
    'A comment "/* #__PURE__ */" contains an annotation that Rollup cannot interpret.',
    "[DEP0190] DeprecationWarning: Passing args to a child process with shell option true",
    "WARN: synthetic build warning",
    "2 warnings found",
  ];

  for (const sample of samples) {
    if (findBuildWarnings(sample).length === 0) {
      throw new Error(`Warning detector does not recognize fixture: ${sample}`);
    }
  }

  const suppressionSamples = [
    "--no-warnings",
    "--no-deprecation",
    "--no-warnings=true",
    "--no-deprecation=true",
    "--no-warnings=1",
    "--disable-warning=DeprecationWarning",
    "--redirect-warnings=warnings.log",
  ];

  for (const sample of suppressionSamples) {
    if (!nodeWarningSuppressionPattern.test(sample)) {
      throw new Error(
        `Warning suppression detector does not recognize fixture: ${sample}`,
      );
    }
  }
}

function assertWarningsAreNotSuppressed() {
  if (process.env.NODE_NO_WARNINGS) {
    throw new Error("NODE_NO_WARNINGS must not be set during the warning check.");
  }

  if (
    nodeWarningSuppressionPattern.test(process.env.NODE_OPTIONS || "") ||
    process.env.NODE_REDIRECT_WARNINGS
  ) {
    throw new Error("Node warning suppression must be disabled during the warning check.");
  }

  const viteConfig = fs.readFileSync(
    path.join(repoRoot, "vite.config.ts"),
    "utf8",
  );
  if (
    /chunkSizeWarningLimit|\bonwarn\b|logLevel\s*:\s*["'](?:silent|error)["']/.test(
      viteConfig,
    )
  ) {
    throw new Error(
      "vite.config.ts must not raise the chunk warning limit or filter warnings.",
    );
  }
}

function assertBuildArtifacts() {
  const chunkDir = path.join(repoRoot, "assets", "assets");
  const oversizedChunks = fs
    .readdirSync(chunkDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => ({
      name: entry.name,
      size: fs.statSync(path.join(chunkDir, entry.name)).size,
    }))
    .filter(({ size }) => size > 500_000);

  if (oversizedChunks.length > 0) {
    throw new Error(
      `Renderer chunks exceed 500 kB: ${oversizedChunks
        .map(({ name, size }) => `${name}=${size}`)
        .join(", ")}.`,
    );
  }

  const bwipSource = path.join(
    path.dirname(require.resolve("bwip-js/browser")),
    "bwip-js-min.js",
  );
  const bwipOutput = path.join(
    repoRoot,
    "assets",
    "vendor",
    "bwip-js-min.js",
  );
  if (
    !fs.existsSync(bwipOutput) ||
    !fs.readFileSync(bwipOutput).equals(fs.readFileSync(bwipSource))
  ) {
    throw new Error("The built bwip-js vendor asset is missing or stale.");
  }
}

function main() {
  assertDetectorCoverage();
  assertWarningsAreNotSuppressed();

  const result = spawnSync(process.execPath, ["tools/build-renderer.js"], {
    cwd: repoRoot,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 50 * 1024 * 1024,
    shell: false,
  });

  const output = `${result.stdout || ""}${result.stderr || ""}`;
  process.stdout.write(output);

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    throw new Error(`Renderer build exited with status ${result.status}.`);
  }

  const warnings = findBuildWarnings(output);
  if (warnings.length > 0) {
    throw new Error(
      `Renderer build emitted prohibited warnings: ${warnings.join(", ")}.`,
    );
  }

  assertBuildArtifacts();

  console.log("[renderer-build-warning-check] build completed with zero warnings.");
}

main();
