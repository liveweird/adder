// Drift guard for the toolchain pins that no Dependabot ecosystem moves together (node built-ins only;
// see .claude/docs/dependencies.md "CI toolchain pins and scans"):
//   node: mise.toml == .nvmrc == the Dockerfile and E2E SSO provider image pins
//   java: mise.toml == the CI and Dockerfile Temurin pins, including the respin and build
// Run from anywhere: node scripts/check-toolchain-pins.mjs — exits 1 with one line per mismatch.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => readFileSync(join(root, f), "utf8");
const all = (text, re) => [...text.matchAll(re)].map((m) => m[1]);

const mise = read("mise.toml");
const dockerfile = read("Dockerfile");
const ci = read(".github/workflows/ci.yml");
const ssoCompose = read("e2e/compose.sso.yaml");

const misePin = (tool) => mise.match(new RegExp(`^${tool}\\s*=\\s*"([^"]+)"`, "m"))?.[1];
const problems = [];
const expect = (label, want, wantFrom, got) => {
  if (got.length === 0) problems.push(`${label}: no pin found (expected ${want} from ${wantFrom})`);
  for (const g of got) if (g !== want) problems.push(`${label}: found ${g}, expected ${want} (${wantFrom})`);
};

const node = misePin("node");
const javaRaw = misePin("java");
const javaMatch = javaRaw?.match(/^temurin-(\d+\.\d+\.\d+)(?:\.(\d+))?\+(\d+)/);
// mise can spell a respin explicitly (21.0.13.1+2) or fold it into the build (21.0.12+101).
const [, java, javaExplicitRespin, javaBuild] = javaMatch ?? [];
const javaRespin = Number(javaExplicitRespin ?? Math.floor(Number(javaBuild) / 100));
const javaFull = javaRespin > 0 ? `${java}.${javaRespin}` : java;
const javaFullBuild = javaExplicitRespin ? Number(javaBuild) : Number(javaBuild) % 100;
if (!node) problems.push("mise.toml: no node pin");
if (!java) problems.push(`mise.toml: cannot read the java patch version from "${javaRaw}"`);

if (node) {
  expect(".nvmrc", node, "mise.toml node", [read(".nvmrc").trim().replace(/^v/, "")]);
  expect("Dockerfile node tag", node, "mise.toml node", all(dockerfile, /^FROM node:([\d.]+)-/gm));
  expect("e2e/compose.sso.yaml node tag", node, "mise.toml node", all(ssoCompose, /^\s*image: node:([\d.]+)-/gm));
}
if (java) {
  expect("ci.yml java-version", `${javaFull}+${javaFullBuild}`, "mise.toml java", all(ci, /^\s*java-version:\s*['"]?([\d.+]+)['"]?\s*$/gm));
  expect("Dockerfile eclipse-temurin tag", `${javaFull}_${javaFullBuild}`, "mise.toml java", all(dockerfile, /^FROM eclipse-temurin:([\d.]+_\d+)-/gm));
}

if (problems.length) {
  console.error("Toolchain pins have drifted apart:");
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`toolchain pins agree: node ${node}, java ${javaFull}+${javaFullBuild}`);
