// Stops a Vera Beta that would take work away again: Vera Beta always installs the highest build number, whatever branch it
// came from. So a beta has to hold everything on main, and everything the beta before it had (BetaLineageSpec.lean).
//
// Usage (.github/workflows/beta.yml, with the whole history checked out):
//   GH_TOKEN=... node vera/beta-lineage.mjs --repo Oldales/vera --run 56 --offset 300 --branch beta/foo [--drops "<sha> ..."]
//   node vera/beta-lineage.mjs --repo Oldales/vera --have <ref> --want <ref>     (what of <want> isn't in <have>)
//
// To leave something out on purpose: a line "Beta-drops: <sha> [<sha> ...] <why>" in a commit message of the new beta.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const MAX_LISTED = 25;
const SHA_RE = /^[0-9a-f]{7,40}$/i;
/** What "publish" in beta.yml waits for: with one of these failed, nothing comes out */
export const PUBLISH_NEEDS = ["check", "js-tests", "android-tests", "android-mobile", "android-tv"];

function git(args, cwd) {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`git ${args.join(" ")} (${r.status}): ${r.stderr.trim()}`);
    return r.stdout.trim();
}

const hasCommit = (ref, cwd) => spawnSync("git", ["cat-file", "-e", `${ref}^{commit}`], { cwd }).status === 0;

/** Whether `inner` is part of the history of `outer`. A commit this clone doesn't have is part of nothing. */
export function contains(outer, inner, cwd) {
    if (!hasCommit(inner, cwd)) return false;
    const r = spawnSync("git", ["merge-base", "--is-ancestor", inner, outer], { cwd, encoding: "utf8" });
    if (r.status === 0) return true;
    if (r.status === 1) return false;
    throw new Error(`git merge-base ${inner} ${outer} (${r.status}): ${r.stderr}`);
}

function commits(args, cwd) {
    const raw = git(["log", "--format=%H%x09%s", ...args], cwd);
    return raw ? raw.split(/\r?\n/).map((l) => ({ sha: l.slice(0, 40), subject: l.slice(41) })) : [];
}

/** The commits named in "Beta-drops:" lines of what `have` has over `want` */
export function namedDrops(have, want, cwd) {
    const raw = git(["log", "--format=%B", `${want}..${have}`], cwd);
    return [...raw.matchAll(/^Beta-drops:(.*)$/gim)].flatMap((m) => {
        const words = m[1].split(/[\s,]+/).filter(Boolean);
        const why = words.findIndex((w) => !SHA_RE.test(w));
        return why < 0 ? words : words.slice(0, why);
    });
}

/**
 * The commits of `want` whose work isn't in `have`. Work counts as there when the commit itself is, when the same change is
 * (a cherry-pick), or when a pull request it was part of is merged and that merge is in `have`: ours are squashed, so the
 * commits themselves never reach main. A pull request merged into another one's branch counts with that one (#196 in #198).
 * `pullsOf(sha)` answers with GitHub's pull requests of a commit, `pullsFrom(branch)` with those made from a branch, whose
 * last commits have to be in this clone.
 */
export async function missingWork({ have, want, cwd, pullsOf, pullsFrom = async () => [], drops = [] }) {
    if (contains(have, want, cwd)) return [];
    const dropped = [...drops, ...namedDrops(have, want, cwd)].filter((s) => SHA_RE.test(s)).map((s) => s.toLowerCase());
    const left = commits(["--no-merges", "--cherry-pick", "--right-only", `${have}...${want}`], cwd)
        .filter((c) => !dropped.some((s) => c.sha.startsWith(s)));
    const asked = new Map();
    const once = (key, ask) => {
        if (!asked.has(key)) asked.set(key, ask());
        return asked.get(key);
    };
    const landed = async (pulls, from = []) => {
        const merged = pulls.filter((p) => p.merged_at && p.merge_commit_sha);
        if (merged.some((p) => contains(have, p.merge_commit_sha, cwd))) return true;
        for (const p of merged) {
            const branch = p.base?.ref;
            if (!branch || branch === "main" || from.includes(branch)) continue;
            // (the branch may have been reset and used again since: only a pull request whose last commit has this one counts)
            const outer = (await once(`from ${branch}`, () => pullsFrom(branch)))
                .filter((o) => o.merged_at && contains(o.head.sha, p.merge_commit_sha, cwd));
            if (await landed(outer, [...from, branch])) return true;
        }
        return false;
    };
    const missing = [];
    for (let i = 0; i < left.length; i += 8) {
        const part = left.slice(i, i + 8);
        const there = await Promise.all(part.map(async (c) => landed(await pullsOf(c.sha))));
        missing.push(...part.filter((_, n) => !there[n]));
    }
    return missing;
}

/** The betas a new one has to follow: the newest one out, and those still being built from other branches (they started first) */
export function betasBefore({ tags, runs, run, offset, branch }) {
    const out = tags
        .map((tag) => ({ tag, number: Number(/^beta-\d+\.\d+\.\d+\.(\d+)$/.exec(tag)?.[1]) }))
        .filter((t) => t.number < run + offset)
        .sort((a, b) => b.number - a.number)
        .slice(0, 1)
        .map((t) => ({ name: `beta ${t.number}`, ref: t.tag }));
    // (a newer push to the same branch stops the older build)
    const building = runs
        .filter((r) => r.status !== "completed" && r.run_number < run && r.head_branch !== branch)
        .map((r) => ({ name: `beta ${r.run_number + offset} (still being built from ${r.head_branch})`, ref: r.head_sha }));
    return [...out, ...building];
}

/** Whether a run that isn't over can still bring out a beta: the iPhone's build goes on for long after a test has failed */
export function canStillPublish(jobs) {
    return !jobs.some((j) => PUBLISH_NEEDS.includes(j.name) && j.status === "completed" && j.conclusion !== "success");
}

export function describe(name, missing) {
    const lines = missing.slice(0, MAX_LISTED).map((c) => `  ${c.sha.slice(0, 8)} ${c.subject}`);
    if (missing.length > MAX_LISTED) lines.push(`  ... and ${missing.length - MAX_LISTED} more`);
    return `${name} has ${missing.length} change${missing.length === 1 ? "" : "s"} that this beta would take away again:\n${lines.join("\n")}`;
}

function github(repo, token) {
    return async (path) => {
        const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
            headers: { accept: "application/vnd.github+json", "user-agent": "beta-lineage", ...(token ? { authorization: `Bearer ${token}` } : {}) },
            signal: AbortSignal.timeout(20000),
        });
        if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
        return res.json();
    };
}

async function main() {
    const names = ["repo", "run", "offset", "branch", "drops", "have", "want"];
    const { values } = parseArgs({ options: Object.fromEntries(names.map((n) => [n, { type: "string", default: "" }])) });
    const arg = (name) => values[name];
    const cwd = process.cwd();
    const repo = arg("repo");
    if (!repo) throw new Error("--repo owner/name is needed");
    const api = github(repo, process.env.GH_TOKEN);
    const pullsOf = (sha) => api(`commits/${sha}/pulls?per_page=100`);
    const pullsFrom = async (branch) => {
        const pulls = await api(`pulls?state=closed&per_page=100&head=${encodeURIComponent(`${repo.split("/")[0]}:${branch}`)}`);
        // (their branches are often gone: GitHub keeps the last commit under the pull request's number)
        const gone = pulls.filter((p) => p.merged_at && !hasCommit(p.head.sha, cwd)).map((p) => `refs/pull/${p.number}/head`);
        if (gone.length) git(["fetch", "--quiet", "origin", ...gone], cwd);
        return pulls;
    };
    const drops = arg("drops").split(/[\s,]+/).filter(Boolean);

    if (arg("have")) {
        const missing = await missingWork({ have: arg("have"), want: arg("want"), cwd, pullsOf, pullsFrom, drops });
        console.log(missing.length ? describe(arg("want"), missing) : `${arg("have")} has everything of ${arg("want")}`);
        return missing.length ? 1 : 0;
    }

    const run = Number(arg("run")), offset = Number(arg("offset"));
    if (!Number.isInteger(run) || run < 1 || !Number.isInteger(offset)) throw new Error("--run and --offset have to be numbers");
    const problems = [];
    if (!contains("HEAD", "origin/main", cwd)) problems.push(describe("main", commits(["HEAD..origin/main"], cwd)));
    // The runs first, the tags after: a beta that comes out in between is seen as one or the other (`every_beta_seen`)
    const { workflow_runs: all } = await api("actions/workflows/beta.yml/runs?per_page=50");
    git(["fetch", "--quiet", "--force", "origin", "refs/tags/beta-*:refs/tags/beta-*"], cwd);
    const runs = [];
    for (const r of all.filter((r) => r.status !== "completed" && r.run_number < run)) {
        if (canStillPublish((await api(`actions/runs/${r.id}/jobs?per_page=100`)).jobs)) runs.push(r);
    }
    const tags = git(["tag", "--list", "beta-*"], cwd).split(/\r?\n/).filter(Boolean);
    for (const before of betasBefore({ tags, runs, run, offset, branch: arg("branch") })) {
        if (!hasCommit(before.ref, cwd)) git(["fetch", "--quiet", "origin", before.ref], cwd);
        const missing = await missingWork({ have: "HEAD", want: before.ref, cwd, pullsOf, pullsFrom, drops });
        if (missing.length) problems.push(describe(before.name, missing));
        else console.log(`Everything of ${before.name} is in.`);
    }
    if (!problems.length) return 0;
    console.log(`::error::This beta would take work away again. ${problems.map((p) => p.split("\n")[0].replace(/:$/, "")).join("; ")}`);
    console.log(problems.join("\n\n"));
    console.log("\nMerge main and the beta's commit named above into this branch (git merge, not cherry-pick) and push again.");
    console.log('To leave a change out on purpose, or when it is in under another commit (rebased since), put "Beta-drops: <sha> <why>" in a');
    console.log("commit message, or its SHA in the drops field when starting the beta by hand.");
    return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main().then((code) => { process.exitCode = code; }, (e) => { console.error(e); process.exitCode = 2; });
}
