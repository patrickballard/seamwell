import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { anchorOf, parsePatch, type PatchLine } from "./patch";
import { commentKey, composeReview, locationLabel } from "./review";

const nums = (lines: PatchLine[]) => lines.map((l) => [l.kind, l.oldLine ?? null, l.newLine ?? null]);

const MULTI = `diff --git a/src/app.ts b/src/app.ts
index 1111111..2222222 100644
--- a/src/app.ts
+++ b/src/app.ts
@@ -1,4 +1,5 @@
 import a from "a";
+import b from "b";

 const x = 1;
-const y = 2;
+const y = 3;
@@ -20,3 +21,2 @@ function later() {
   one();
-  two();
   three();
`;

test("multiple hunks: new-side numbers restart from each hunk header", () => {
  const [f] = parsePatch(MULTI);
  assert.equal(f.path, "src/app.ts");
  assert.equal(f.status, "modified");
  assert.deepEqual(nums(f.lines), [
    ["hunk", null, null],
    ["ctx", 1, 1],
    ["add", null, 2],
    ["ctx", 2, 3],
    ["ctx", 3, 4],
    ["del", 4, null],
    ["add", null, 5],
    ["hunk", null, null],
    ["ctx", 20, 21],
    ["del", 21, null],
    ["ctx", 22, 22],
  ]);
  // The blank context line keeps its single space.
  assert.equal(f.lines[3].raw, " ");
});

test("deleted lines anchor to the old file, others to the new file", () => {
  const [f] = parsePatch(MULTI);
  assert.deepEqual(anchorOf(f.lines[0]), null);
  assert.deepEqual(anchorOf(f.lines[2]), { side: "new", line: 2 });
  assert.deepEqual(anchorOf(f.lines[5]), { side: "old", line: 4 });
  assert.deepEqual(anchorOf(f.lines[9]), { side: "old", line: 21 });
  assert.deepEqual(anchorOf(f.lines[10]), { side: "new", line: 22 });
});

test("new file, deleted file and several files in one patch", () => {
  const patch = `diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3b18e51
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,3 @@
+one
+two
+three
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 3b18e51..0000000
--- a/gone.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-first
-second
diff --git a/img.png b/img.png
new file mode 100644
index 0000000..aaaaaaa
Binary files /dev/null and b/img.png differ
`;
  const [added, deleted, bin] = parsePatch(patch);
  assert.equal(added.path, "new.txt");
  assert.equal(added.status, "added");
  assert.deepEqual(nums(added.lines), [["hunk", null, null], ["add", null, 1], ["add", null, 2], ["add", null, 3]]);

  assert.equal(deleted.path, "gone.txt");
  assert.equal(deleted.status, "deleted");
  assert.deepEqual(nums(deleted.lines), [["hunk", null, null], ["del", 1, null], ["del", 2, null]]);
  assert.deepEqual(anchorOf(deleted.lines[2]), { side: "old", line: 2 });

  assert.equal(bin.path, "img.png");
  assert.equal(bin.status, "added");
  assert.deepEqual(bin.lines, [{ kind: "meta", raw: "Binary files /dev/null and b/img.png differ" }]);
});

test("single-line hunks without counts and 'no newline' markers", () => {
  const patch = `diff --git a/a b/a
--- a/a
+++ b/a
@@ -3 +3 @@
-old
\\ No newline at end of file
+new
\\ No newline at end of file
`;
  const [f] = parsePatch(patch);
  assert.deepEqual(nums(f.lines), [["hunk", null, null], ["del", 3, null], ["meta", null, null], ["add", null, 3], ["meta", null, null]]);
});

test("renames keep both paths", () => {
  const patch = `diff --git a/old name.ts b/new name.ts
similarity index 90%
rename from old name.ts
rename to new name.ts
index 1..2 100644
--- a/old name.ts
+++ b/new name.ts
@@ -1,1 +1,1 @@
-a
+b
`;
  const [f] = parsePatch(patch);
  assert.equal(f.path, "new name.ts");
  assert.equal(f.oldPath, "old name.ts");
  assert.equal(f.status, "renamed");
});

test("empty patch", () => {
  assert.deepEqual(parsePatch(""), []);
  assert.deepEqual(parsePatch("\n"), []);
});

test("numbers match the real files for output from git itself", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sw-patch-"));
  const git = (...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
  const before = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`);
  git("init", "-q");
  fs.writeFileSync(path.join(dir, "f.txt"), before.join("\n") + "\n");
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "init");
  const after = [...before];
  after.splice(2, 1); // delete line 3
  after.splice(10, 0, "inserted A", "inserted B");
  after[50] = "changed";
  after.push("tail");
  fs.writeFileSync(path.join(dir, "f.txt"), after.join("\n") + "\n");
  fs.writeFileSync(path.join(dir, "fresh.txt"), "x\ny\n");
  git("add", "--intent-to-add", ".");
  const files = parsePatch(git("diff", "HEAD", "--no-color", "--no-ext-diff"));
  assert.equal(files.length, 2);
  for (const f of files) {
    const text = f.path === "f.txt" ? after : ["x", "y"];
    for (const l of f.lines) {
      if (l.newLine !== undefined) assert.equal(text[l.newLine - 1], l.raw.slice(1), `new ${f.path}:${l.newLine}`);
      if (l.kind === "del") assert.equal(before[l.oldLine! - 1], l.raw.slice(1), `old ${f.path}:${l.oldLine}`);
    }
  }
  assert.equal(files[1].status, "added");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the follow-up quotes each line and labels deleted ones", () => {
  const msg = composeReview([
    { path: "src/b.ts", side: "new", line: 12, quote: "  return x;", body: "Handle null here." },
    { path: "src/a.ts", side: "old", line: 4, quote: "const y = 2;", body: "Why remove this?\n\nIt was used by tests." },
    { path: "src/a.ts", side: "new", line: 2, quote: "", body: "   " },
  ]);
  assert.equal(
    msg,
    `I reviewed your changes and left 2 comments. Please address each one:

1. src/a.ts:4 (deleted line; old-file line number)
   > const y = 2;
   Why remove this?

   It was used by tests.

2. src/b.ts:12
   >   return x;
   Handle null here.`,
  );
  assert.equal(composeReview([]), "");
  assert.equal(locationLabel({ path: "p", side: "new", line: 3 }), "p:3");
  assert.notEqual(commentKey({ path: "p", side: "new", line: 3 }), commentKey({ path: "p", side: "old", line: 3 }));
});
