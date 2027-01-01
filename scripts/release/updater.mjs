// What a Toril release contains, and how to prove an update is safe to publish.
//
// Only `node:` built-ins are allowed here: the signing job runs this next to the
// updater key, so it must not load npm packages. See docs/RELEASE-SIGNING.md.
import { createHash, createPublicKey, verify } from "node:crypto";

const DOWNLOADS = "https://github.com/kovirlabs/toril/releases/download";

// Every platform key `latest.json` carries, and the asset it points at. Installed
// copies look themselves up by these keys, so removing one strands its users.
// The bare `windows-x86_64` key has always meant the MSI; keep it that way.
const platformAssets = (v) => ({
  "darwin-aarch64": "Toril_aarch64.app.tar.gz",
  "darwin-aarch64-app": "Toril_aarch64.app.tar.gz",
  "darwin-x86_64": "Toril_x64.app.tar.gz",
  "darwin-x86_64-app": "Toril_x64.app.tar.gz",
  "linux-x86_64": `Toril_${v}_amd64.AppImage`,
  "linux-x86_64-appimage": `Toril_${v}_amd64.AppImage`,
  "linux-x86_64-deb": `Toril_${v}_amd64.deb`,
  "linux-x86_64-rpm": `Toril-${v}-1.x86_64.rpm`,
  "windows-x86_64": `Toril_${v}_x64_en-US.msi`,
  "windows-x86_64-msi": `Toril_${v}_x64_en-US.msi`,
  "windows-x86_64-nsis": `Toril_${v}_x64-setup.exe`,
});

/** Files in a release: `signed` ones can be installed by the updater. */
export function releaseAssets(version) {
  return {
    signed: [...new Set(Object.values(platformAssets(version)))].sort(),
    unsigned: [`Toril_${version}_aarch64.dmg`, `Toril_${version}_x64.dmg`],
  };
}

/** The `latest.json` the in-app updater reads. `signatures` maps asset name to `.sig` text. */
export function buildManifest({ version, notes, pubDate, signatures }) {
  const platforms = {};
  for (const [key, asset] of Object.entries(platformAssets(version))) {
    const signature = signatures[asset];
    if (!signature) throw new Error(`No signature for ${asset}`);
    platforms[key] = { signature, url: `${DOWNLOADS}/v${version}/${asset}` };
  }
  return { version, notes, pub_date: pubDate, platforms };
}

const decode = (s) => Buffer.from(s, "base64");
const COMMENT = "trusted comment: ";
// DER prefix that turns a raw 32-byte Ed25519 key into one node:crypto accepts.
const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

/** Check a minisign signature, as Tauri writes it: base64 around the whole file. */
export function verifySignature({ bytes, sig, pubkey }) {
  const rawKey = decode(decode(pubkey).toString().split("\n")[1] ?? "");
  const [, sigLine = "", commentLine = "", globalLine = ""] = decode(sig).toString().split("\n");
  const rawSig = decode(sigLine);
  if (rawKey.length !== 42) throw new Error("Malformed updater public key");
  if (rawSig.length !== 74) throw new Error("Malformed signature");
  if (rawSig.toString("latin1", 0, 2) !== "ED") throw new Error("Unsupported signature algorithm");

  const key = createPublicKey({
    key: Buffer.concat([SPKI_ED25519, rawKey.subarray(10)]),
    format: "der",
    type: "spki",
  });
  const signature = rawSig.subarray(10);
  const comment = commentLine.startsWith(COMMENT) ? commentLine.slice(COMMENT.length) : "";
  return {
    keyMatches: rawKey.subarray(2, 10).equals(rawSig.subarray(2, 10)),
    fileValid: verify(null, createHash("blake2b512").update(bytes).digest(), key, signature),
    commentValid: verify(null, Buffer.concat([signature, Buffer.from(comment)]), key, decode(globalLine)),
    version: /(?:^|\t)version:([^\t]+)/.exec(comment)?.[1] ?? null,
  };
}

/** Throw unless the tag and all three version declarations agree. */
export function checkVersions({ tag, packageJson, tauriConf, cargoToml }) {
  const found = {
    "package.json": JSON.parse(packageJson).version,
    "src-tauri/tauri.conf.json": JSON.parse(tauriConf).version,
    "src-tauri/Cargo.toml": /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(cargoToml)?.[1],
  };
  for (const [file, version] of Object.entries(found)) {
    if (tag !== `v${version}`) throw new Error(`Tag ${tag} does not match version ${version} in ${file}`);
  }
  if (tag.includes("-")) {
    throw new Error(
      `${tag} is a pre-release, which the MSI bundler cannot build. Drop msi from bundle.targets ` +
        "and from scripts/release/updater.mjs first (CLAUDE.md §9).",
    );
  }
}
