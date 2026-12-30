import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { PUBLISH_NEEDS, betasBefore, canStillPublish, contains, describe, missingWork, namedDrops } from '../../beta-lineage.mjs';

// vera/beta-lineage.mjs: a beta holds all of main and all of the beta before it (BetaLineageSpec.lean)

function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'vera-lineage-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q', '-b', 'main');
  const commit = (file, message = file) => {
    writeFileSync(join(cwd, file), `${file}\n`);
    git('add', file);
    git('commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  commit('start');
  return { cwd, git, commit };
}
const noPulls = async () => [];

test('a beta built on the last one is complete, without asking GitHub', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'beta/a');
  const old = commit('ring');
  commit('more');
  assert.deepEqual(await missingWork({ have: 'HEAD', want: old, cwd, pullsOf: () => assert.fail('asked') }), []);
});

test('a beta from another branch is stopped, and says what it would take away (betas 347 and 348)', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'beta/playback');
  const lost = commit('previews', 'Pictures over the seek bar');
  git('checkout', '-q', 'main');
  commit('faster');
  const missing = await missingWork({ have: 'main', want: 'beta/playback', cwd, pullsOf: noPulls });
  assert.deepEqual(missing, [{ sha: lost, subject: 'Pictures over the seek bar' }]);
  assert.match(describe('beta 347', missing), /^beta 347 has 1 change that this beta would take away again:\n {2}[0-9a-f]{8} Pictures over the seek bar$/);
});

test('work squashed into main counts as there, but only once that merge is in the new beta', async (t) => {
  const { cwd, git, commit } = repo(t);
  const before = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feature');
  commit('one');
  commit('two');
  git('checkout', '-q', 'main');
  writeFileSync(join(cwd, 'one'), 'one, after the review\n');
  const squash = commit('two', 'Feature (#5)');
  const pullsOf = async () => [{ number: 5, merged_at: '2026-12-29T00:00:00Z', merge_commit_sha: squash }];
  assert.deepEqual(await missingWork({ have: 'main', want: 'feature', cwd, pullsOf }), []);
  assert.equal((await missingWork({ have: before, want: 'feature', cwd, pullsOf })).length, 2, 'built from an older main');
});

test('a pull request merged into another one counts once that one is in (#196 in #198)', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'plan');
  git('checkout', '-q', '-b', 'part');
  const part = commit('part');
  git('checkout', '-q', 'plan');
  git('merge', '-q', '--no-ff', '-m', 'Merge #196', 'part');
  const inner = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'main');
  writeFileSync(join(cwd, 'part'), 'part, squashed with the rest\n');
  const squash = commit('rest', 'Plan (#198)');
  const pr = (merge_commit_sha, ref, merged_at, head = inner) => [{ merged_at, merge_commit_sha, base: { ref }, head: { sha: head } }];
  const pullsOf = async () => pr(inner, 'plan', '2026-12-29T13:00:00Z', part);
  const ask = (outer) => missingWork({ have: 'main', want: 'plan', cwd, pullsOf, pullsFrom: async (branch) => (branch === 'plan' ? outer : assert.fail(branch)) });
  assert.deepEqual(await ask(pr(squash, 'main', '2026-12-30T13:00:00Z')), []);
  assert.equal((await ask(pr(squash, 'main', null))).length, 1, 'the outer one is still open');
  assert.equal((await ask(pr(squash, 'main', '2026-12-31T13:00:00Z', squash))).length, 1, 'the branch was reset and used again for something else');
  assert.equal((await ask(pr(inner, 'plan', '2026-12-30T13:00:00Z'))).length, 1, 'answers in a circle end');
});

test('a pull request that is open or was closed unmerged brings nothing in', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'feature');
  commit('one');
  const pullsOf = async () => [{ number: 6, merged_at: null, merge_commit_sha: git('rev-parse', 'main') }];
  assert.equal((await missingWork({ have: 'main', want: 'feature', cwd, pullsOf })).length, 1);
});

test('the same change picked over is there', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'feature');
  const sha = commit('one');
  git('checkout', '-q', 'main');
  commit('other');
  git('cherry-pick', sha);
  assert.deepEqual(await missingWork({ have: 'main', want: 'feature', cwd, pullsOf: noPulls }), []);
});

test('something is left out only when it is named', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'feature');
  const one = commit('one');
  const two = commit('two');
  assert.deepEqual((await missingWork({ have: 'main', want: 'feature', cwd, pullsOf: noPulls, drops: [one.slice(0, 8)] })).map((c) => c.sha), [two]);
  git('checkout', '-q', '-b', 'beta/next', 'main');
  commit('next', `Next beta\n\nBeta-drops: ${two.slice(0, 10)} he didn't like it\nBeta-drops: all\nWe talked about Beta-drops: ${one} here`);
  assert.deepEqual(namedDrops('HEAD', 'feature', cwd), [two.slice(0, 10)], 'a word that is no commit drops nothing');
  assert.deepEqual((await missingWork({ have: 'HEAD', want: 'feature', cwd, pullsOf: noPulls })).map((c) => c.sha), [one]);
});

test('one line can name several, with commas or spaces, before the reason', (t) => {
  const { cwd, git, commit } = repo(t);
  const from = git('rev-parse', 'HEAD');
  commit('next', 'Next\n\nBeta-drops: abc1234, def5678 0123abcd too slow on his TV, see 7654321\nbeta-drops: fedcba9');
  assert.deepEqual(namedDrops('HEAD', from, cwd), ['abc1234', 'def5678', '0123abcd', 'fedcba9']);
});

test('a run with a failed test is not waited for, one that is only slow is', () => {
  const job = (name, status = 'completed', conclusion = 'success') => ({ name, status, conclusion });
  assert.equal(canStillPublish([]), true);
  assert.equal(canStillPublish([job('check'), job('android-tests', 'in_progress', null), job('ios', 'in_progress', null)]), true);
  assert.equal(canStillPublish([job('check'), job('android-tests', 'completed', 'failure'), job('ios', 'in_progress', null)]), false);
  assert.equal(canStillPublish([job('js-tests', 'completed', 'cancelled')]), false);
  assert.equal(canStillPublish([job('ios', 'completed', 'failure'), job('publish', 'in_progress', null)]), true, 'the iPhone never holds up the others');
});

test('a GitHub that does not answer fails the check instead of passing it', async (t) => {
  const { cwd, git, commit } = repo(t);
  git('checkout', '-q', '-b', 'feature');
  commit('one');
  await assert.rejects(missingWork({ have: 'main', want: 'feature', cwd, pullsOf: async () => { throw new Error('502'); } }), /502/);
  assert.equal(contains('main', '0123456789abcdef0123456789abcdef01234567', cwd), false, 'a commit nobody has is in nothing');
});

test('held against the newest beta out and those still being built from other branches', () => {
  const run = (run_number, head_branch, status = 'completed') => ({ run_number, head_branch, status, head_sha: `sha${run_number}` });
  const tags = ['beta-2.38.634.346', 'beta-2.38.633.347', 'beta-2.38.634.99', 'beta-2.38.634.350', 'vera-beta-ios'];
  const runs = [run(48, 'main', 'in_progress'), run(47, 'beta/a', 'in_progress'), run(46, 'beta/b', 'queued'), run(45, 'beta/c'), run(49, 'beta/d', 'in_progress')];
  assert.deepEqual(betasBefore({ tags, runs, run: 48, offset: 300, branch: 'main' }).map((b) => b.ref), ['beta-2.38.633.347', 'sha47', 'sha46']);
  assert.deepEqual(betasBefore({ tags, runs, run: 48, offset: 300, branch: 'beta/a' }).map((b) => b.ref), ['beta-2.38.633.347', 'sha46'], 'its own branch replaces the older build');
  assert.deepEqual(betasBefore({ tags: [], runs: [], run: 1, offset: 300, branch: 'main' }), []);
});

test('the runs are read before the tags, so a beta that comes out in between is seen', () => {
  const js = readFileSync(new URL('../../beta-lineage.mjs', import.meta.url), 'utf8');
  const order = ['actions/workflows/beta.yml/runs', 'refs/tags/beta-*:refs/tags/beta-*', '"tag", "--list"'].map((s) => js.indexOf(s));
  assert.ok(order.every((at, i) => at > (order[i - 1] ?? 0)), `${order}`);
});

test('beta.yml checks it before anything is built, with the whole history', () => {
  const yml = readFileSync(new URL('../../../.github/workflows/beta.yml', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const check = yml.slice(yml.indexOf('\n  check:\n'), yml.indexOf('\n  js-tests:\n'));
  assert.match(check, /fetch-depth: 0\n/);
  assert.match(check, /permissions:\n {6}contents: read\n {6}actions: read\n {6}pull-requests: read\n/);
  assert.match(check, /node vera\/beta-lineage\.mjs --repo "\$GITHUB_REPOSITORY" --run "\$GITHUB_RUN_NUMBER" --offset "\$VERA_BETA_RUN_OFFSET" --branch "\$GITHUB_REF_NAME" --drops "\$DROPS"/);
  assert.ok(yml.includes(`\n    needs: [${PUBLISH_NEEDS.join(', ')}]\n`), 'what publish waits for');
  assert.match(check, /DROPS: \$\{\{ inputs\.drops \}\}/);
  for (const job of ['js-tests', 'android-tests', 'android-mobile', 'android-tv', 'ios']) {
    assert.match(yml, new RegExp(`\\n  ${job}:\\n    needs: \\[check\\]`), `${job} waits for the check`);
  }
});
