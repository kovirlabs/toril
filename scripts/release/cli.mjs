// Release steps for .github/workflows/release.yml. Run from the repository root.
//   preflight <tag>
//   collect <bundleDir> <outDir> <macArch|->
//   check-assets <dir> <version>
//   manifest <dir> <version> <notesFile> <pubkey>
//   signed-assets <version>
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildManifest, checkVersions, releaseAssets, verifySignature } from "./updater.mjs";

const text = (path) => readFileSync(path, "utf8");
const sumLine = (dir, name) =>
  `${createHash("sha256").update(readFileSync(join(dir, name))).digest("hex")}  ${name}\n`;
const filesIn = (dir) => readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);
const isPartialSums = (name) => name.startsWith("SHA256SUMS-");

const commands = {
  preflight(tag) {
    const tauriConf = text("src-tauri/tauri.conf.json");
    checkVersions({ tag, packageJson: text("package.json"), tauriConf, cargoToml: text("src-tauri/Cargo.toml") });
    if (!JSON.parse(tauriConf).plugins?.updater?.pubkey) {
      throw new Error(
        "plugins.updater.pubkey is empty in src-tauri/tauri.conf.json. Installed copies verify updates " +
          "against it, so this release could never update itself. See docs/RELEASE-SIGNING.md.",
      );
    }
  },

  // The build signs with a throwaway key, so its .sig files must not leave it.
  collect(bundleDir, outDir, macArch) {
    const { signed, unsigned } = releaseAssets(JSON.parse(text("package.json")).version);
    const wanted = new Set([...signed, ...unsigned]);
    const found = [];
    mkdirSync(outDir, { recursive: true });
    for (const entry of readdirSync(bundleDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const name = entry.name === "Toril.app.tar.gz" ? `Toril_${macArch}.app.tar.gz` : entry.name;
      if (!wanted.has(name)) continue;
      copyFileSync(join(entry.parentPath, entry.name), join(outDir, name));
      found.push(name);
    }
    if (found.length === 0) throw new Error(`No release files found in ${bundleDir}`);
    const target = macArch === "-" ? process.platform : `macos-${macArch}`;
    writeFileSync(join(outDir, `SHA256SUMS-${target}`), found.sort().map((n) => sumLine(outDir, n)).join(""));
    console.log(found.join("\n"));
  },

  "check-assets"(dir, version) {
    const { signed, unsigned } = releaseAssets(version);
    const expected = [...signed, ...unsigned];
    const present = filesIn(dir);
    const sums = present.filter(isPartialSums).map((n) => text(join(dir, n))).join("").split("\n");
    const problems = [
      ...expected.filter((n) => !present.includes(n)).map((n) => `missing: ${n}`),
      ...present.filter((n) => !expected.includes(n) && !isPartialSums(n)).map((n) => `unexpected: ${n}`),
      ...expected
        .filter((n) => present.includes(n) && !sums.includes(sumLine(dir, n).trimEnd()))
        .map((n) => `checksum mismatch: ${n}`),
    ];
    if (problems.length > 0) throw new Error(problems.join("; "));
  },

  manifest(dir, version, notesFile, pubkey) {
    const { signed, unsigned } = releaseAssets(version);
    const signatures = {};
    for (const name of signed) {
      const sigPath = join(dir, `${name}.sig`);
      if (!existsSync(sigPath)) throw new Error(`No signature for ${name}`);
      const sig = text(sigPath).trim();
      const result = verifySignature({ bytes: readFileSync(join(dir, name)), sig, pubkey });
      if (!result.keyMatches) throw new Error(`${name} was signed with a key that does not match the updater pubkey`);
      if (!result.fileValid || !result.commentValid) throw new Error(`Invalid signature for ${name}`);
      if (result.version !== version) {
        throw new Error(`${name} was signed for version ${result.version}, not ${version}`);
      }
      signatures[name] = sig;
    }
    const notes = text(notesFile).trimEnd();
    const manifest = buildManifest({ version, notes, pubDate: new Date().toISOString(), signatures });
    writeFileSync(join(dir, "latest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const published = [...signed.flatMap((n) => [n, `${n}.sig`]), ...unsigned, "latest.json"];
    writeFileSync(join(dir, "SHA256SUMS"), published.map((n) => sumLine(dir, n)).join(""));
    for (const name of filesIn(dir).filter(isPartialSums)) rmSync(join(dir, name));
  },

  "signed-assets"(version) {
    console.log(releaseAssets(version).signed.join("\n"));
  },
};

const [command, ...args] = process.argv.slice(2);
try {
  if (!Object.hasOwn(commands, command ?? "")) throw new Error(`Unknown command: ${command}`);
  if (args.length !== commands[command].length || args.includes("")) {
    throw new Error(`${command} needs ${commands[command].length} non-empty argument(s)`);
  }
  commands[command](...args);
} catch (error) {
  console.error(`::error::${error.message}`);
  process.exit(1);
}
