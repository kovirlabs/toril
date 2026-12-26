// @vitest-environment node
//
// GATE for the release helpers (scripts/release). They decide whether a signed
// update may be published, so every way a release can be incomplete, altered or
// signed with the wrong key has to stop it. Tauri only *warns* about a wrong key.
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
// @ts-expect-error plain JS on purpose: the release jobs run it with bare `node`
import { buildManifest, checkVersions, releaseAssets, verifySignature } from "../scripts/release/updater.mjs";

const V = "1.1.3";
const fixture = JSON.parse(readFileSync("tests/fixtures/release/latest-v1.1.3.json", "utf8"));
const signatures: Record<string, string> = Object.fromEntries(
  Object.values(fixture.platforms as Record<string, { url: string; signature: string }>).map((p) => [
    p.url.split("/").pop()!,
    p.signature,
  ]),
);

// A minisign key and signer, so the tests never need a real key.
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64");
function testKey() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const id = randomBytes(8);
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  const pubkey = b64(`untrusted comment: test\n${b64(Buffer.concat([Buffer.from("Ed"), id, raw]))}\n`);
  const signFile = (bytes: Buffer, version = V, alg = "ED") => {
    const s = sign(null, createHash("blake2b512").update(bytes).digest(), privateKey);
    const comment = `timestamp:1\tfile:x\tversion:${version}`;
    const global = sign(null, Buffer.concat([s, Buffer.from(comment)]), privateKey);
    return b64(
      `untrusted comment: test\n${b64(Buffer.concat([Buffer.from(alg), id, s]))}\ntrusted comment: ${comment}\n${b64(global)}\n`,
    );
  };
  return { pubkey, signFile };
}

describe("releaseAssets", () => {
  it("lists the v1.1.3 assets", () => {
    expect(releaseAssets(V)).toEqual({
      signed: [
        "Toril-1.1.3-1.x86_64.rpm",
        "Toril_1.1.3_amd64.AppImage",
        "Toril_1.1.3_amd64.deb",
        "Toril_1.1.3_x64-setup.exe",
        "Toril_1.1.3_x64_en-US.msi",
        "Toril_aarch64.app.tar.gz",
        "Toril_x64.app.tar.gz",
      ],
      unsigned: ["Toril_1.1.3_aarch64.dmg", "Toril_1.1.3_x64.dmg"],
    });
  });
});

describe("buildManifest", () => {
  it("reproduces the published v1.1.3 manifest exactly", () => {
    expect(buildManifest({ version: V, notes: fixture.notes, pubDate: fixture.pub_date, signatures })).toEqual(fixture);
  });
  it("throws naming the asset when a signature is missing", () => {
    const { "Toril_1.1.3_x64_en-US.msi": _, ...rest } = signatures;
    expect(() => buildManifest({ version: V, notes: "", pubDate: "", signatures: rest })).toThrow(
      "Toril_1.1.3_x64_en-US.msi",
    );
  });
});

describe("verifySignature", () => {
  const bytes = Buffer.from("installer");
  const { pubkey, signFile } = testKey();
  it("accepts a valid signature and reports its version", () => {
    expect(verifySignature({ bytes, sig: signFile(bytes), pubkey })).toEqual({
      keyMatches: true,
      fileValid: true,
      commentValid: true,
      version: V,
    });
  });
  it("rejects a changed file", () => {
    expect(verifySignature({ bytes: Buffer.from("installeR"), sig: signFile(bytes), pubkey }).fileValid).toBe(false);
  });
  it("rejects another key", () => {
    const r = verifySignature({ bytes, sig: testKey().signFile(bytes), pubkey });
    expect([r.keyMatches, r.fileValid]).toEqual([false, false]);
  });
  it("rejects an edited trusted comment", () => {
    const edited = b64(Buffer.from(signFile(bytes), "base64").toString().replace(`version:${V}`, "version:9.9.9"));
    expect(verifySignature({ bytes, sig: edited, pubkey }).commentValid).toBe(false);
  });
  it("throws on an unknown algorithm", () => {
    expect(() => verifySignature({ bytes, sig: signFile(bytes, V, "XX"), pubkey })).toThrow(/algorithm/i);
  });
});

describe("checkVersions", () => {
  const files = (pkg: string, conf = pkg, cargo = pkg) => ({
    packageJson: JSON.stringify({ version: pkg }),
    tauriConf: JSON.stringify({ version: conf }),
    cargoToml: `[workspace]\nmembers = []\n\n[package]\nname = "x"\nversion = "${cargo}"\n\n[dependencies]\n`,
  });
  it("accepts a tag matching all three files", () => {
    expect(() => checkVersions({ tag: "v1.1.3", ...files(V) })).not.toThrow();
  });
  it("rejects a tag that does not match", () => {
    expect(() => checkVersions({ tag: "v1.1.4", ...files(V) })).toThrow("package.json");
  });
  it.each([
    ["src-tauri/tauri.conf.json", files(V, "1.1.2")],
    ["src-tauri/Cargo.toml", files(V, V, "1.1.2")],
  ])("names %s when only it is stale", (name, f) => {
    expect(() => checkVersions({ tag: "v1.1.3", ...f })).toThrow(name);
  });
  it("rejects a pre-release tag, which the MSI bundler cannot build", () => {
    expect(() => checkVersions({ tag: "v1.2.0-beta.1", ...files("1.2.0-beta.1") })).toThrow(/pre-release/i);
  });
});

describe("cli", () => {
  let dir: string;
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve("scripts/release/cli.mjs"), ...args], { encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const { signed, unsigned } = { signed: Object.keys(signatures), unsigned: ["Toril_1.1.3_aarch64.dmg", "Toril_1.1.3_x64.dmg"] };
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  // What `sign` sees after downloading every build artifact into one folder.
  const fill = () => {
    const names = [...signed, ...unsigned];
    for (const n of names) writeFileSync(join(dir, n), n);
    writeFileSync(join(dir, "SHA256SUMS-all"), names.map((n) => `${sha(n)}  ${n}\n`).join(""));
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "toril-release-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("preflight accepts the version in this checkout and rejects another", () => {
    const tag = `v${JSON.parse(readFileSync("package.json", "utf8")).version}`;
    expect(cli("preflight", tag).code).toBe(0);
    const bad = cli("preflight", "v0.0.1");
    expect(bad.code).toBe(1);
    expect(bad.out).toContain("::error::");
  });

  it("collect copies only release assets, renames the macOS archive, and drops signatures", () => {
    const v = JSON.parse(readFileSync("package.json", "utf8")).version;
    const bundle = join(dir, "bundle");
    mkdirSync(join(bundle, "macos"), { recursive: true });
    mkdirSync(join(bundle, "dmg"));
    writeFileSync(join(bundle, "macos/Toril.app.tar.gz"), "tar");
    writeFileSync(join(bundle, "macos/Toril.app.tar.gz.sig"), "throwaway");
    writeFileSync(join(bundle, `dmg/Toril_${v}_aarch64.dmg`), "dmg");
    writeFileSync(join(bundle, "dmg/bundle_dmg.sh"), "script");
    const out = join(dir, "out");
    expect(cli("collect", bundle, out, "aarch64").code).toBe(0);
    const files = readdirSync(out).sort();
    expect(files.filter((f) => !f.startsWith("SHA256SUMS-"))).toEqual([`Toril_${v}_aarch64.dmg`, "Toril_aarch64.app.tar.gz"]);
    const sums = files.find((f) => f.startsWith("SHA256SUMS-"))!;
    expect(readFileSync(join(out, sums), "utf8")).toContain(`${sha("tar")}  Toril_aarch64.app.tar.gz\n`);
  });
  it("collect fails when a build produced nothing", () => {
    mkdirSync(join(dir, "bundle"));
    expect(cli("collect", join(dir, "bundle"), join(dir, "out"), "-").code).toBe(1);
  });

  it("signed-assets prints one name per line for the signing loop", () => {
    expect(cli("signed-assets", V).out.trim().split("\n")).toEqual(releaseAssets(V).signed);
  });
  it("stops when an argument is empty, such as an unset workflow variable", () => {
    expect(cli("signed-assets", "").code).toBe(1);
  });

  it("check-assets passes on a complete set", () => {
    fill();
    expect(cli("check-assets", dir, V)).toMatchObject({ code: 0 });
  });
  it.each<[string, () => void, string]>([
    ["a missing installer", () => rmSync(join(dir, "Toril_1.1.3_x64_en-US.msi")), "Toril_1.1.3_x64_en-US.msi"],
    ["an unexpected file", () => writeFileSync(join(dir, "extra.exe"), "x"), "extra.exe"],
    ["a changed file", () => writeFileSync(join(dir, "Toril_1.1.3_amd64.deb"), "x"), "Toril_1.1.3_amd64.deb"],
    ["a file with no checksum", () => writeFileSync(join(dir, "SHA256SUMS-all"), ""), "Toril_1.1.3_amd64.deb"],
  ])("check-assets stops on %s", (_name, breakIt, mentions) => {
    fill();
    breakIt();
    const r = cli("check-assets", dir, V);
    expect(r.code).toBe(1);
    expect(r.out).toContain(mentions);
  });

  const signAll = (key: ReturnType<typeof testKey>, version = V) => {
    for (const n of signed) writeFileSync(join(dir, `${n}.sig`), key.signFile(Buffer.from(n), version));
  };
  it("manifest writes latest.json and checksums for all 17 published files", () => {
    const key = testKey();
    fill();
    signAll(key);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src/notes.md"), "Notes\n");
    expect(cli("manifest", dir, V, join(dir, "src/notes.md"), key.pubkey)).toMatchObject({ code: 0 });
    const m = JSON.parse(readFileSync(join(dir, "latest.json"), "utf8"));
    expect(m.notes).toBe("Notes");
    expect(Object.keys(m.platforms).sort()).toEqual(Object.keys(fixture.platforms).sort());
    const listed = readFileSync(join(dir, "SHA256SUMS"), "utf8").trimEnd().split("\n").map((l) => l.slice(66));
    expect(listed.sort()).toEqual([...signed, ...signed.map((n) => `${n}.sig`), ...unsigned, "latest.json"].sort());
    expect(readdirSync(dir).filter((f) => f.startsWith("SHA256SUMS-"))).toEqual([]);
  });
  it.each<[string, string, () => void]>([
    ["the wrong key", "key", () => signAll(testKey())],
    ["a signature for another version", "version", () => signAll(good, "1.1.2")],
    ["a missing signature", "Toril_1.1.3_amd64.deb", () => (signAll(good), rmSync(join(dir, "Toril_1.1.3_amd64.deb.sig")))],
    ["a file changed after signing", "Toril_1.1.3_amd64.deb", () => (signAll(good), writeFileSync(join(dir, "Toril_1.1.3_amd64.deb"), "x"))],
  ])("manifest stops on %s and writes nothing", (_name, mentions, setup) => {
    fill();
    setup();
    const r = cli("manifest", dir, V, "package.json", good.pubkey);
    expect(r.code).toBe(1);
    expect(r.out).toContain(mentions);
    expect(readdirSync(dir)).not.toContain("latest.json");
  });
});
const good = testKey();

// The workflow is where the key actually lives, so its safety rules are pinned too.
describe("release.yml", () => {
  type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
  const jobs = parse(readFileSync(".github/workflows/release.yml", "utf8")).jobs as Record<string, { steps: Step[] }>;
  const steps = Object.entries(jobs).flatMap(([job, j]) => j.steps.map((step) => ({ job, step })));

  it("pins every action to a commit", () => {
    const loose = steps.filter(({ step }) => step.uses && !/@[0-9a-f]{40}$/.test(step.uses)).map(({ step }) => step.uses);
    expect(loose).toEqual([]);
  });
  // A pinned action still downloads whatever version its input asks for.
  it("pins pnpm and Node to exact versions", () => {
    const asked = steps.flatMap(({ step }) =>
      /pnpm\/action-setup|actions\/setup-node/.test(step.uses ?? "") ? [String(step.with?.version ?? step.with?.["node-version"])] : [],
    );
    expect(asked).toHaveLength(4);
    expect(asked.filter((v) => !/^\d+\.\d+\.\d+$/.test(v))).toEqual([]);
  });
  it("gives the updater key to one step of the sign job only", () => {
    const users = steps.filter(({ step }) => JSON.stringify(step).includes("secrets.TAURI_SIGNING_PRIVATE_KEY"));
    expect(users.map(({ job, step }) => [job, step.name])).toEqual([["sign", "Sign the update files"]]);
  });
  it("does not replace an empty password secret with the rehearsal one", () => {
    const { env } = jobs.sign.steps.find((s) => s.name === "Sign the update files")!;
    expect(env!.TAURI_SIGNING_PRIVATE_KEY_PASSWORD).not.toContain("rehearsal");
  });

  // The publish script against a stand-in `gh`: no rehearsal ever reaches it.
  describe.runIf(process.platform === "linux")("publish script", () => {
    const publish = (fake: { tagSha: string; draft?: string }) => {
      const dir = mkdtempSync(join(tmpdir(), "toril-publish-"));
      try {
        writeFileSync(join(dir, "latest.json"), "{}");
        writeFileSync(join(dir, "SHA256SUMS"), `${createHash("sha256").update("{}").digest("hex")}  latest.json\n`);
        const gh = `gh() { case "$1 $2" in
          "release view") [ -n "$FAKE_DRAFT" ] && echo "$FAKE_DRAFT" ;;
          "release create") echo "CREATED $*" ;;
          api*) echo "$FAKE_SHA" ;;
        esac; }\n`;
        const run = jobs.publish.steps.find((s) => s.name === "Publish the release")!.run!;
        const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", gh + run], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, TAG: "v1.2.0", GH_REPO: "o/r", GITHUB_SHA: "abc", FAKE_SHA: fake.tagSha, FAKE_DRAFT: fake.draft ?? "" },
        });
        return { code: r.status, out: r.stdout + r.stderr };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    it("publishes when the tag still points at the commit that was built", () => {
      const r = publish({ tagSha: "abc" });
      expect(r.code).toBe(0);
      expect(r.out).toContain("CREATED release create v1.2.0");
    });
    it("refuses when the tag has moved since the build", () => {
      const r = publish({ tagSha: "def" });
      expect(r.code).toBe(1);
      expect(r.out).not.toContain("CREATED");
    });
    it("refuses a version that is already published", () => {
      const r = publish({ tagSha: "abc", draft: "false" });
      expect(r.code).toBe(1);
      expect(r.out).not.toContain("CREATED");
    });
  });
});
