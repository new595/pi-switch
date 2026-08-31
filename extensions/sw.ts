/**
 * pi-switch — toggle between your default pi package set and everything-on.
 *
 *   /sw          switch between the two states (auto /reload, no restart)
 *   /sw save     save the current package state as your default
 *
 * Snapshot file: ~/.pi/agent/sw-default.json — it is simply the `packages`
 * array from settings.json. Hand-edit it if you prefer.
 *
 * Direction rule:
 *   current config == snapshot  →  switch to "everything on"
 *   anything else               →  switch back to "default" (one-key home)
 *
 * Notes:
 *   - Run /sw save again after installing or removing packages.
 *   - When switching back to default, packages missing from the snapshot
 *     are kept as-is instead of being dropped.
 *   - Only global settings (~/.pi/agent/settings.json) is managed.
 *
 * Repo: https://github.com/new595/pi-switch
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TYPES = ["extensions", "skills", "prompts", "themes"];

const agentDir = () => process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "agent");
const settingsPath = () => path.join(agentDir(), "settings.json");
const snapshotPath = () => path.join(agentDir(), "sw-default.json");

const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf8"));

// Atomic write: write a sibling temp file, then rename over the target, so a
// failed write can never truncate settings.json.
function writeJsonAtomic(p, value) {
	const tmp = `${p}.tmp`;
	fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
	fs.renameSync(tmp, p);
}

const label = (e) => (typeof e === "string" ? e : e?.source ?? "?");

// Everything-on form: every package entry reduced to a plain source string
// (pi then loads all of the package's resources).
const allOn = (pkgs) => pkgs.map((e) => label(e));

// Semantic signature per resource type, following pi's filtering semantics:
//   key absent or plain string  → "on"   (pi: omit a key = load all)
//   empty array []               → "off"  (load nothing of this type)
//   any non-empty filter list    → a distinct fingerprint of the list
//     (prefixes preserved — `!` glob ≠ `-` exact ≠ `+` force — paths
//     normalized to forward slashes, entries sorted)
// Consequence: pi's auto-expansion of `[]` into per-file `-path` exclusions
// is a *different* fingerprint than `[]`. If pi rewrote your config that
// way, the first /sw resyncs you to the saved default; the next one toggles
// to everything-on. Correct direction is guaranteed in every case.
function typeSig(e) {
	const sig = {};
	for (const k of TYPES) {
		if (typeof e === "string") {
			sig[k] = "on";
			continue;
		}
		const v = e?.[k];
		if (!Array.isArray(v)) {
			sig[k] = "on";
			continue;
		}
		if (v.length === 0) {
			sig[k] = "off";
			continue;
		}
		sig[k] = "f:" + JSON.stringify(v.map((p) => String(p).split(/[\\/]+/).join("/")).sort());
	}
	return sig;
}

// State fingerprint used to decide which way /sw flips.
// Order-insensitive: entries are sorted by source, so a reordered
// packages array still compares equal to its snapshot.
const sig = (pkgs) =>
	JSON.stringify(
		(pkgs ?? [])
			.map((e) => ({ s: label(e), t: JSON.stringify(typeSig(e)) }))
			.sort((a, b) => (a.s < b.s ? -1 : a.s > b.s ? 1 : a.t < b.t ? -1 : a.t > b.t ? 1 : 0))
	);

const isRestrictedPackage = (e) =>
	e !== null && typeof e === "object" && !Array.isArray(e) && TYPES.some((k) => Array.isArray(e[k]));

function sourceKey(e) {
	const source = e?.source;
	return typeof source === "string" ? source.trim().split(/[\\/]+/).join("/") : "unknown";
}

function shortHash(value) {
	let hash = 2166136261;
	for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
	return (hash >>> 0).toString(36).slice(0, 5);
}

function displayName(e, key = sourceKey(e)) {
	const trimmed = key.replace(/^git:/i, "");
	const raw = /^npm:/i.test(trimmed) ? trimmed.slice(4) : trimmed.split("/").filter(Boolean).slice(-2).join("/");
	const safe = (raw || "unknown").replace(/[^A-Za-z0-9@._/+:-]/g, "_");
	return safe.length <= 24 ? safe : `${safe.slice(0, 18)}~${shortHash(key)}`;
}

function restrictedNames(pkgs) {
	const unique = new Map();
	for (const entry of pkgs) {
		if (!isRestrictedPackage(entry)) continue;
		const key = sourceKey(entry);
		if (!unique.has(key)) unique.set(key, displayName(entry, key));
	}
	return [...unique.values()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function guardInstruction(names) {
	const shown = names.length > 4 ? `${names.slice(0, 4).join(", ")} +${names.length - 4} more` : names.join(", ");
	return `Some pi packages are restricted (${shown}). For clearly complex work that may need them (multi-step implementation, broad refactor, research, or parallel review), ask once before tools whether to enable all with /sw. For ordinary Q&A or small edits, proceed without asking. If yes, tell the user: run /sw until it reports "everything on" (use /sw save first if prompted), then say "continue"; never execute slash commands yourself.`;
}

function readGuardPackages() {
	try {
		const j = readJson(settingsPath());
		if (j === null || typeof j !== "object" || Array.isArray(j)) return null;
		if (j.packages !== undefined && !Array.isArray(j.packages)) return null;
		return Array.isArray(j.packages) ? j.packages : [];
	} catch {
		return null;
	}
}

export default function swExtension(pi) {
	pi.on("before_agent_start", async (event) => {
		const packages = readGuardPackages();
		if (packages === null) return;
		const names = restrictedNames(packages);
		if (names.length === 0) return;
		return { systemPrompt: `${event.systemPrompt ?? ""}\n\n${guardInstruction(names)}` };
	});

	pi.registerCommand("sw", {
		description: "Toggle between your default package set and everything-on (auto reload)",
		getArgumentCompletions: (prefix) => {
			const items = ["save"].filter((s) => s.startsWith(prefix.toLowerCase()));
			return items.length > 0 ? items.map((s) => ({ value: s, label: s })) : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();

			let j;
			try {
				j = readJson(settingsPath());
			} catch (e) {
				ctx.ui.notify(`Failed to read settings.json: ${e.message}`, "error");
				return;
			}
			if (j === null || typeof j !== "object" || Array.isArray(j)) {
				ctx.ui.notify("settings.json root is not a JSON object — aborting.", "error");
				return;
			}
			if (j.packages !== undefined && !Array.isArray(j.packages)) {
				ctx.ui.notify("settings.json has a `packages` field that is not an array — aborting.", "error");
				return;
			}
			const current = Array.isArray(j.packages) ? j.packages : [];

			if (arg === "save") {
				try {
					writeJsonAtomic(snapshotPath(), current);
				} catch (e) {
					ctx.ui.notify(`Failed to write the snapshot: ${e.message}`, "error");
					return;
				}
				ctx.ui.notify("Saved current configuration as the default snapshot (sw-default.json)", "info");
				return;
			}
			if (arg !== "") {
				ctx.ui.notify("Usage: /sw to switch | /sw save to store current as default", "warning");
				return;
			}

			let snapshot;
			try {
				snapshot = readJson(snapshotPath());
			} catch (e) {
				if (e.code === "ENOENT") {
					ctx.ui.notify("No default snapshot yet: set up your packages, then run /sw save once", "warning");
				} else {
					ctx.ui.notify(`Snapshot exists but could not be read (${e.message}) — fix or delete sw-default.json`, "error");
				}
				return;
			}
			if (!Array.isArray(snapshot)) {
				ctx.ui.notify("sw-default.json does not contain an array — fix or delete it, then /sw save again", "error");
				return;
			}

			const goAllOn = sig(current) === sig(snapshot);
			if (goAllOn) {
				j.packages = allOn(current);
			} else {
				const snapMap = new Map(snapshot.map((e) => [label(e), e]));
				j.packages = current.map((e) =>
					snapMap.has(label(e)) ? JSON.parse(JSON.stringify(snapMap.get(label(e)))) : e
				);
			}
			try {
				writeJsonAtomic(settingsPath(), j);
			} catch (e) {
				ctx.ui.notify(`Failed to write settings.json: ${e.message}`, "error");
				return;
			}
			ctx.ui.notify(goAllOn ? "Switched to: everything on (reloading…)" : "Switched to: default (reloading…)", "info");
			await ctx.reload();
			return;
		},
	});
}
