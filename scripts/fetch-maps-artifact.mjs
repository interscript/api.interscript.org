#!/usr/bin/env node
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createWriteStream,
  mkdirSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "node:child_process";

const version = process.argv[2] ?? process.env.INTERSCRIPT_MAPS_VERSION;
const outDir = resolve(
  process.argv[3] ?? process.env.INTERSCRIPT_MAPS_DIR ?? "maps",
);
if (!version) {
  console.error("usage: fetch-maps-artifact.mjs <version> [out-dir]");
  process.exit(2);
}

const base = `https://github.com/interscript/maps/releases/download/v${version}`;
const irTarball = `interscript-maps-ir-${version}.tar.gz`;
const iscTarball = `interscript-maps-isc-${version}.tar.gz`;
const irTmp = resolve(`.tmp-${irTarball}`);
const iscTmp = resolve(`.tmp-${iscTarball}`);
const iscExtract = resolve(`.tmp-isc-${version}`);

async function download(url, path) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  await pipeline(res.body, createWriteStream(path));
}

async function downloadVerified(tarball, tmp) {
  const checksumFile = `${tmp}.sha256`;
  await download(`${base}/${tarball}`, tmp);
  await download(`${base}/${tarball}.sha256`, checksumFile);
  const expected = (await readFile(checksumFile, "utf8")).trim().split(/\s+/)[0];
  const actual = createHash("sha256").update(await readFile(tmp)).digest("hex");
  if (actual !== expected) {
    throw new Error(
      `${tarball}: sha256 mismatch; expected ${expected}, got ${actual}`,
    );
  }
}

await downloadVerified(irTarball, irTmp);
await downloadVerified(iscTarball, iscTmp);

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });
const irResult = spawnSync("tar", ["-xzf", irTmp, "-C", outDir], {
  stdio: "inherit",
});
if (irResult.status !== 0) process.exit(irResult.status ?? 1);

const manifest = JSON.parse(
  await readFile(resolve(outDir, "manifest.json"), "utf8"),
);
if (manifest.schema !== "interscript.maps.ir.v1")
  throw new Error(`unexpected artifact schema ${manifest.schema}`);

const jsonFiles = readdirSync(resolve(outDir, "maps")).filter((f) =>
  f.endsWith(".json"),
).length;

rmSync(iscExtract, { recursive: true, force: true });
mkdirSync(iscExtract, { recursive: true });
const iscResult = spawnSync("tar", ["-xzf", iscTmp, "-C", iscExtract], {
  stdio: "inherit",
});
if (iscResult.status !== 0) process.exit(iscResult.status ?? 1);

const iscOut = resolve(outDir, "maps", "isc");
mkdirSync(iscOut, { recursive: true });
const iscNames = new Set();
for (const sub of ["maps", "libs"]) {
  for (const name of readdirSync(resolve(iscExtract, sub))) {
    if (!name.endsWith(".isc")) continue;
    if (iscNames.has(name))
      throw new Error(`duplicate ISC source name across maps/ and libs/: ${name}`);
    iscNames.add(name);
    copyFileSync(resolve(iscExtract, sub, name), resolve(iscOut, name));
  }
}

if (typeof manifest.count !== "number" || jsonFiles !== manifest.count || iscNames.size !== manifest.count) {
  throw new Error(
    `artifact count mismatch: manifest.count=${manifest.count} json=${jsonFiles} isc=${iscNames.size}`,
  );
}

rmSync(irTmp, { force: true });
rmSync(`${irTmp}.sha256`, { force: true });
rmSync(iscTmp, { force: true });
rmSync(`${iscTmp}.sha256`, { force: true });
rmSync(iscExtract, { recursive: true, force: true });

await writeFile(resolve(outDir, ".artifact-version"), `${version}\n`);
console.log(
  `fetched ${manifest.count} maps (${version}) into ${outDir}: JSON IR at the assets root, ISC sources under maps/isc`,
);
