// Portable dry-run test for the pi-switch /sw extension.
// Runs entirely inside a sandboxed temp home (PI_CODING_AGENT_DIR) against
// synthetic settings — never touches your real configuration.
//
// The extension is TypeScript-loaded by pi in production; for a dependency-free
// test on stock Node, we copy sw.ts to a .mjs stub (it is plain JS syntax)
// and import it via pathToFileURL.
//
// Usage: node scripts/test-sw.mjs   (Node 20.11+)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const repoRoot = path.resolve(import.meta.dirname, "..");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-switch-test-"));
process.env.PI_CODING_AGENT_DIR = home;

const settingsFile = path.join(home, "settings.json");
const snapshotFile = path.join(home, "sw-default.json");

// Synthetic fixture: a lean default with "pkg-heavy" fully off.
const DEFAULT_PACKAGES = [
	"npm:pkg-a",
	{ source: "npm:pkg-heavy", extensions: [], skills: [], prompts: [], themes: [] },
	"npm:pkg-b",
];

const reset = () => fs.writeFileSync(settingsFile, JSON.stringify({ packages: structuredClone(DEFAULT_PACKAGES) }, null, 2));
const readPkgs = () => JSON.parse(fs.readFileSync(settingsFile, "utf8")).packages;
const formOf = (source) => {
	const e = readPkgs().find((x) => (typeof x === "string" ? x : x?.source) === source);
	return typeof e === "string" ? "string" : e === undefined ? "absent" : "object";
};

// --- load the extension from a portable .mjs copy -------------------------
const stub = path.join(home, "sw-extension.mjs");
fs.copyFileSync(path.join(repoRoot, "extensions", "sw.ts"), stub);
const { default: ext } = await import(pathToFileURL(stub).href);

let commands = {};
let beforeAgentStart;
ext({
	registerCommand: (n, d) => (commands[n] = d),
	on: (name, handler) => {
		if (name === "before_agent_start") beforeAgentStart = handler;
	},
});

let reloads = 0;
const notified = [];
const ctx = {
	ui: { notify: (m, k) => { notified.push([k, m]); console.log(`  [${k}] ${m}`); } },
	reload: async () => { reloads++; console.log("  [reload] ok"); },
};
const run = async (a) => { console.log(`\n>>> /sw ${a}`); await commands["sw"].handler(a, ctx); };
const runGuard = async (systemPrompt = "base") => {
	const result = await beforeAgentStart({ systemPrompt }, ctx);
	return result?.systemPrompt ?? systemPrompt;
};

let failures = 0;
const check = (name, cond) => { console.log(`  ${cond ? "PASS" : "FAIL"} — ${name}`); if (!cond) failures++; };
const lastNotify = () => notified.at(-1)?.[1] ?? "";

try {
	console.log("== Scenario 1: /sw without a snapshot warns, does nothing, no reload ==");
	reset();
	await run("");
	check("warned about missing snapshot", notified.some(([k]) => k === "warning"));
	check("settings untouched", JSON.stringify(readPkgs()) === JSON.stringify(DEFAULT_PACKAGES));
	check("no reload fired", reloads === 0);

	console.log("\n== Scenario 2: /sw save stores the packages array verbatim ==");
	await run("save");
	check("snapshot deep-equals packages", fs.readFileSync(snapshotFile, "utf8").trim() === JSON.stringify(DEFAULT_PACKAGES, null, 2));
	check("no reload on save", reloads === 0);

	console.log("\n== Scenario 3: /sw from default goes to everything-on ==");
	await run("");
	check("all packages are plain strings", readPkgs().every((e) => typeof e === "string"));
	check("announced everything-on", lastNotify().includes("everything on"));
	check("reloaded once", reloads === 1);
	check("all-on guard injects nothing", (await runGuard()) === "base");

	console.log("\n== Scenario 4: /sw from everything-on returns to default ==");
	await run("");
	check("pkg-heavy is an object (off)", formOf("npm:pkg-heavy") === "object");
	check("others are strings (on)", formOf("npm:pkg-a") === "string" && formOf("npm:pkg-b") === "string");
	check("announced default", lastNotify().includes("default"));
	check("reloaded again", reloads === 2);
	const restrictedPrompt = await runGuard();
	check(
		"restricted guard names package and gives accurate /sw guidance",
		restrictedPrompt.includes("/sw") && restrictedPrompt.includes("pkg-heavy") && restrictedPrompt.includes("until it reports")
	);

	console.log("\n== Scenario 5: pi-expanded per-file form is distinct — resync then toggle ==");
	// pi rewrites `[]` into per-file `-path` exclusions; under strict semantics
	// that is a different fingerprint, so the first /sw lands on default again.
	reset();
	await run("save");
	const j = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
	const i = j.packages.findIndex((e) => e?.source === "npm:pkg-heavy");
	j.packages[i] = { source: "npm:pkg-heavy", extensions: ["-index.ts"], skills: ["-skills\\x\\SKILL.md"], prompts: ["-prompts\\y.md"], themes: [] };
	fs.writeFileSync(settingsFile, JSON.stringify(j, null, 2));
	await run("");
	check("resynced to default snapshot ([] form)", JSON.stringify(readPkgs()[i]) === JSON.stringify(DEFAULT_PACKAGES[1]));
	await run("");
	check("then toggled to everything-on", readPkgs().every((e) => typeof e === "string"));

	console.log("\n== Scenario 6: same expanded form saved as snapshot toggles directly ==");
	reset();
	await run(""); // to everything-on
	const jx = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
	const ix = jx.packages.findIndex((e) => typeof e === "object"); // none — all strings now
	check("(pre) everything-on", ix === -1);
	const expandedFwd = { source: "npm:pkg-heavy", extensions: ["-index.ts"], skills: ["-skills/x/SKILL.md"], prompts: [], themes: [] };
	fs.writeFileSync(snapshotFile, JSON.stringify(["npm:pkg-a", expandedFwd, "npm:pkg-b"], null, 2));
	const jy = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
	const iy = jy.packages.findIndex((e) => e === "npm:pkg-heavy");
	jy.packages[iy] = { source: "npm:pkg-heavy", extensions: ["-index.ts"], skills: ["-skills\\x\\SKILL.md"], prompts: [], themes: [] };
	fs.writeFileSync(settingsFile, JSON.stringify(jy, null, 2));
	await run("");
	check("backslash vs forward-slash fingerprint equal → everything-on", readPkgs().every((e) => typeof e === "string"));

	console.log("\n== Scenario 7: unknown argument warns without reload ==");
	const reloadsBefore = reloads;
	await run("bogus");
	check("usage warning shown", lastNotify().includes("Usage"));
	check("no reload fired", reloads === reloadsBefore);

	console.log("\n== Scenario 8: packages missing from the snapshot are preserved ==");
	fs.writeFileSync(snapshotFile, JSON.stringify(DEFAULT_PACKAGES, null, 2));
	const j2 = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
	j2.packages.push("npm:pkg-new");
	fs.writeFileSync(settingsFile, JSON.stringify(j2, null, 2));
	await run("");
	check(
		"pkg-heavy restored to the fully-off default entry",
		JSON.stringify(readPkgs().find((e) => e?.source === "npm:pkg-heavy")) === JSON.stringify(DEFAULT_PACKAGES[1])
	);
	check("pkg-new preserved as string (on)", formOf("npm:pkg-new") === "string");

	console.log("\n== Scenario 9: pi-config style (absent keys) syncs to default first, then toggles ==");
	// pi config omits keys for resource types the package does not have; the
	// absent keys ("on") differ from the snapshot's explicit empties ("off"),
	// so /sw lands on default once (resync), then toggles normally.
	reset();
	const j3 = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
	const k = j3.packages.findIndex((e) => e?.source === "npm:pkg-heavy");
	j3.packages[k] = { source: "npm:pkg-heavy", extensions: ["-index.ts"], skills: ["-skills\\x\\SKILL.md"] };
	fs.writeFileSync(settingsFile, JSON.stringify(j3, null, 2));
	await run("");
	check(
		"resynced to the exact default snapshot entry",
		JSON.stringify(readPkgs().find((e) => e?.source === "npm:pkg-heavy")) === JSON.stringify(DEFAULT_PACKAGES[1])
	);
	await run("");
	check("then toggled to everything-on", readPkgs().every((e) => typeof e === "string"));

	console.log("\n== Scenario 10: selectively filtered snapshot round-trips verbatim ==");
	const selective = { source: "npm:pkg-heavy", extensions: ["+index.ts"], skills: [], prompts: [], themes: [] };
	fs.writeFileSync(snapshotFile, JSON.stringify([selective, "npm:pkg-a", "npm:pkg-b"], null, 2));
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: ["npm:pkg-a", "npm:pkg-heavy", "npm:pkg-b"] }, null, 2));
	await run("");
	const restored = readPkgs().find((e) => e?.source === "npm:pkg-heavy");
	check("selective filters restored verbatim", JSON.stringify(restored) === JSON.stringify(selective));
	await run("");
	check("distinct from everything-on → toggles back", readPkgs().every((e) => typeof e === "string"));

	console.log("\n== Scenario 11: missing or malformed packages field is safe ==");
	fs.writeFileSync(settingsFile, JSON.stringify({}, null, 2));
	await run("save");
	check("save on settings without packages works (snapshot [])", JSON.parse(fs.readFileSync(snapshotFile, "utf8")).length === 0);
	await run("");
	check("switch with no packages does not crash", lastNotify().includes("everything on"));
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: "oops" }, null, 2));
	await run("");
	check("non-array packages reports an error", lastNotify().includes("not an array"));

	console.log("\n== Scenario 12: fingerprint distinctness (`-` ≠ `!` ≠ comma variants) ==");
	reset();
	await run("save"); // snapshot = DEFAULT_PACKAGES so the next toggle is genuine
	await run(""); // → everything-on (pkg-heavy is now a plain string)
	check("(pre) everything-on", readPkgs().every((e) => typeof e === "string"));
	const setEntry = (entry) => {
		const jx = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
		const ix = jx.packages.findIndex((e) => (typeof e === "string" ? e : e?.source) === "npm:pkg-heavy");
		jx.packages[ix] = entry;
		fs.writeFileSync(settingsFile, JSON.stringify(jx, null, 2));
	};
	fs.writeFileSync(
		snapshotFile,
		JSON.stringify(["npm:pkg-a", { source: "npm:pkg-heavy", extensions: ["!index.ts"], skills: [], prompts: [], themes: [] }, "npm:pkg-b"], null, 2)
	);
	setEntry({ source: "npm:pkg-heavy", extensions: ["-index.ts"], skills: [], prompts: [], themes: [] });
	await run("");
	check(
		"`-index.ts` ≠ `!index.ts` → restores snapshot (!glob kept)",
		readPkgs().find((e) => e?.source === "npm:pkg-heavy")?.extensions[0] === "!index.ts"
	);
	await run("");
	check("matching `!glob` state → toggles to everything-on", readPkgs().every((e) => typeof e === "string"));
	// comma collision: ["x,y"] vs ["x","y"] must be distinct fingerprints
	fs.writeFileSync(
		snapshotFile,
		JSON.stringify(["npm:pkg-a", { source: "npm:pkg-heavy", extensions: ["x,y"], skills: [], prompts: [], themes: [] }, "npm:pkg-b"], null, 2)
	);
	setEntry({ source: "npm:pkg-heavy", extensions: ["x", "y"], skills: [], prompts: [], themes: [] });
	await run("");
	check(
		"`[\"x,y\"]` ≠ `[\"x\",\"y\"]` (no comma collision) → restores snapshot",
		JSON.stringify(readPkgs().find((e) => e?.source === "npm:pkg-heavy")?.extensions) === JSON.stringify(["x,y"])
	);

	console.log("\n== Scenario 13: invalid settings roots are reported ==");
	fs.writeFileSync(settingsFile, "null", "utf8");
	await run("");
	check("null root rejected", lastNotify().includes("not a JSON object"));
	fs.writeFileSync(settingsFile, "[]", "utf8");
	await run("");
	check("array root rejected", lastNotify().includes("not a JSON object"));
	reset();
	fs.writeFileSync(snapshotFile, JSON.stringify({ oops: true }, null, 2), "utf8");
	await run("");
	check("object snapshot rejected", lastNotify().includes("does not contain an array"));

	console.log("\n== Scenario 14: corrupt snapshot is reported distinctly ==");
	reset();
	fs.writeFileSync(snapshotFile, "{ broken json", "utf8");
	await run("");
	check("corrupt snapshot error", lastNotify().includes("could not be read"));

	console.log("\n== Scenario 15: soft guard is safe, concise, and capped ==");
	fs.rmSync(settingsFile, { force: true });
	check("missing settings guard injects nothing", (await runGuard()) === "base");
	fs.writeFileSync(settingsFile, "{ broken json", "utf8");
	check("malformed settings guard injects nothing", (await runGuard()) === "base");
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: "oops" }, null, 2), "utf8");
	check("non-array packages guard injects nothing", (await runGuard()) === "base");
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: [{ source: "npm:object-on", note: true }] }, null, 2), "utf8");
	check("object without resource filters injects nothing", (await runGuard()) === "base");
	const manyRestricted = ["npm:pkg-6", "git:pkg-5", "npm:pkg-4", "npm:pkg-3", "npm:pkg-2", "npm:pkg-1", "npm:pkg-1"].map(
		(source) => ({ source, extensions: [] })
	);
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: manyRestricted }, null, 2), "utf8");
	const manyNamesPrompt = await runGuard();
	check(
		"more than four restricted names are capped with +N more",
		manyNamesPrompt.includes("pkg-1, pkg-2, pkg-3, pkg-4 +2 more") &&
			!manyNamesPrompt.includes("pkg-5") &&
			!manyNamesPrompt.includes("npm:")
	);
	check("guard remains compact", manyNamesPrompt.slice("base\n\n".length).split(/\s+/).length <= 85);
	const longCollision = [
		"npm:abcdefghijklmnopqrstuvwx-one",
		"npm:abcdefghijklmnopqrstuvwx-two",
	].map((source) => ({ source, extensions: [] }));
	fs.writeFileSync(settingsFile, JSON.stringify({ packages: longCollision }, null, 2), "utf8");
	const collisionPrompt = await runGuard();
	const compactLabels = collisionPrompt.match(/restricted \(([^)]+)\)/)?.[1]?.split(", ") ?? [];
	check(
		"distinct long sources keep distinct compact labels after truncation",
		compactLabels.length === 2 && new Set(compactLabels).size === 2 && compactLabels.every((name) => name.includes("~"))
	);
} finally {
	fs.rmSync(home, { recursive: true, force: true });
}

console.log(`\n${failures === 0 ? "All scenarios passed." : failures + " check(s) FAILED."}`);
process.exit(failures === 0 ? 0 : 1);
