"""Work that was built but isn't on main: look here before building something, it may be there already.

    python tools/unlanded.py                 every branch and folder with work main doesn't have
    python tools/unlanded.py borrow audio    only those with one of these words in their name, commits or files

Goes by the lines a branch added that are nowhere on main today, since pull requests are squashed and `git branch --merged`
can't tell. A branch that main has moved on from can show up with a small share. Reads only; run `git fetch` first.
"""
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

TEXT = re.compile(r"\.(kt|kts|js|mjs|ts|swift|css|lean|md|xml|yml|json|sql|py|html|sh|svg)$")
MADE = re.compile(r"^dxbi\.plugin\.js$|assets/dxbi-|profile-sync/worker\.js$|package-lock|SearchIconArtwork|^app/version$|^vera/REV$|cpp/ffmpeg|\.pem$")
SKIP = re.compile(r"^origin$|^(origin/)?screens$|origin/(HEAD$|dependabot/)")
LINES, SHARE = 15, 0.35


def git(*args, cwd=None, data=None):
    p = subprocess.run(["git", "-c", "core.quotePath=false", *args], cwd=cwd, input=data, capture_output=True, check=True)
    return p.stdout.decode("utf-8", "replace")


def main_lines():
    files = [f for f in git("ls-tree", "-r", "--name-only", "--full-tree", "origin/main").splitlines() if TEXT.search(f)]
    asked = "\n".join("origin/main:" + f for f in files).encode()
    return {line.strip() for line in git("cat-file", "--batch=%(objectsize)", data=asked).splitlines()}


def missing(diff, seen):
    """(lines added, {file: how many of them main doesn't have}) of a diff"""
    file, added, gone = None, 0, {}
    for line in diff.splitlines():
        if line.startswith("+++ "):
            file = line[6:] if line.startswith("+++ b/") else None
        elif line.startswith("+") and file and TEXT.search(file) and not MADE.search(file) and len(line.strip()) > 14:
            added += 1
            if line[1:].strip() not in seen:
                gone[file] = gone.get(file, 0) + 1
    return added, gone


def main():
    words = [w.lower() for w in sys.argv[1:]]
    seen = main_lines()
    tips, places = {}, {}
    for line in git("for-each-ref", "--no-merged", "origin/main", "--format=%(objectname) %(refname:short)", "refs/heads", "refs/remotes/origin").splitlines():
        sha, name = line.split(" ", 1)
        if not SKIP.search(name):
            tips.setdefault(sha, []).append(name)
    for block in git("worktree", "list", "--porcelain").split("\n\n"):
        m = re.search(r"worktree (.+)\nHEAD (\w+)", block)
        if m and "prunable" not in block:
            places[m[1]] = m[2]
            if "\ndetached" in block:
                tips.setdefault(m[2], []).append(m[1])

    def branch(sha):
        if subprocess.run(["git", "merge-base", "origin/main", sha], capture_output=True).returncode:
            return None  # (a branch with a history of its own)
        added, gone = missing(git("diff", "-U0", "--no-renames", "--no-ext-diff", f"origin/main...{sha}"), seen)
        count = sum(gone.values())
        if count < LINES or count < SHARE * added:
            return None
        # (its own newest commit, not one main brought in)
        own = git("log", "-1", "--no-merges", "--format=%cs%x09%s", f"origin/main..{sha}") or git("log", "-1", "--format=%cs%x09%s", sha)
        when, subject = own.strip().split("\t", 1)
        names = tips[sha]
        where = "" if any(n.startswith("origin/") for n in names) else "  (only on this PC)"
        found = " ".join([*names, git("log", "--format=%s", f"origin/main..{sha}"), *gone]).lower()
        return when, f"{when}  {', '.join(names)}{where}\n    {subject}\n    {count} of {added} lines not on main: " + ", ".join(sorted(gone, key=gone.get, reverse=True)[:3]), found

    def folder(path):
        added, gone = missing(git("diff", "HEAD", "-U0", "--no-renames", "--no-ext-diff", cwd=path), seen)
        new = [f for f in git("ls-files", "--others", "--exclude-standard", cwd=path).splitlines() if TEXT.search(f)]
        count = sum(gone.values())
        if count < LINES and not new:
            return None
        files = [*sorted(gone, key=gone.get, reverse=True)[:3], *new[:3]]
        return "", f"{path}\n    {count} changed lines not on main, {len(new)} new files: " + ", ".join(files), " ".join([path, *gone, *new]).lower()

    with ThreadPoolExecutor(6) as pool:
        branches, folders = list(pool.map(branch, tips)), list(pool.map(folder, places))
    for title, rows in (("Branches", branches), ("Not committed", folders)):
        rows = [r for r in rows if r and (not words or any(w in r[2] for w in words))]
        print(f"## {title}: {len(rows)}\n")
        for row in sorted(rows, key=lambda r: r[0], reverse=True):
            print(row[1] + "\n")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
