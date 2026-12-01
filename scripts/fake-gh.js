#!/usr/bin/env node
// Stand-in for the GitHub CLI, used by `npm run dev:fake` so pull requests can be tested without GitHub.
// It's signed in to github.smoke.test only, a host that can't resolve: point a repo's origin there and
// rewrite it to a local bare repo with `git config url.<bare>.insteadOf <url>`, and every push stays local.
// PRs are kept in <repo>/.git/fake-gh.json. A PR whose title contains "ci-fail" has a failing "CI / test" check.
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const HOST = "github.smoke.test";
const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const fail = (msg, code = 1) => {
  process.stderr.write(`${msg}\n`);
  process.exit(code);
};
const git = (...a) => execFileSync("git", a, { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();

let stateFile;
const load = () => {
  stateFile = path.join(path.resolve(git("rev-parse", "--git-common-dir")), "fake-gh.json");
  return fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { prs: [] };
};
const save = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const repoOk = (r) => r && r.startsWith(`${HOST}/`) ? r : fail(`fake gh only knows ${HOST} repos, not ${r}`);

const [a0, a1] = args;
if (args.includes("--version")) {
  console.log("gh version 0.0.0 (fake)");
} else if (a0 === "auth" && a1 === "status") {
  if (arg("--hostname") !== HOST) fail(`You are not logged into any accounts on ${arg("--hostname")}`);
  console.log(`${HOST}\n  ✓ Logged in to ${HOST} account smoke`);
} else if (a0 === "pr" && a1 === "create") {
  const repo = repoOk(arg("--repo"));
  const head = arg("--head");
  const body = arg("--body-file") === "-" ? fs.readFileSync(0, "utf8") : arg("--body") ?? "";
  try {
    git("ls-remote", "--exit-code", "origin", `refs/heads/${head}`);
  } catch {
    fail(`pull request create failed: Head ref must be a branch (${head} isn't on origin)`);
  }
  const s = load();
  const open = s.prs.find((p) => p.head === head);
  if (open) fail(`a pull request for branch "${head}" into branch "${open.base}" already exists:\nhttps://${repo}/pull/${open.number}`);
  const pr = { number: s.prs.length + 1, repo, head, base: arg("--base") ?? "main", title: arg("--title"), body };
  s.prs.push(pr);
  save(s);
  console.log(`https://${repo}/pull/${pr.number}`);
} else if (a0 === "pr" && a1 === "view") {
  const repo = repoOk(arg("--repo"));
  const pr = load().prs.find((p) => p.number === Number(args[2]));
  if (!pr) fail(`GraphQL: Could not resolve to a PullRequest with the number of ${args[2]}.`);
  const failing = pr.title.includes("ci-fail");
  console.log(
    JSON.stringify({
      state: "OPEN",
      statusCheckRollup: [
        { __typename: "CheckRun", name: "lint", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: `https://${repo}/actions/runs/900/job/1` },
        {
          __typename: "CheckRun",
          name: "test",
          workflowName: "CI",
          status: "COMPLETED",
          conclusion: failing ? "FAILURE" : "SUCCESS",
          detailsUrl: `https://${repo}/actions/runs/900/job/2`,
        },
      ],
    }),
  );
} else if (a0 === "run" && a1 === "view") {
  repoOk(arg("--repo"));
  if (!args.includes("--log-failed")) fail("fake gh only supports run view --log-failed");
  console.log("test\tRun npm test\t2026-12-01T10:00:00.0000000Z > npm test");
  console.log("test\tRun npm test\t2026-12-01T10:00:02.0000000Z \u001b[31m✖ adds numbers\u001b[0m");
  console.log("test\tRun npm test\t2026-12-01T10:00:02.0000000Z AssertionError: expected 2 to equal 3");
  console.log("test\tRun npm test\t2026-12-01T10:00:02.0000000Z ##[error]Process completed with exit code 1.");
} else {
  fail(`fake gh doesn't know: ${args.join(" ")}`);
}
