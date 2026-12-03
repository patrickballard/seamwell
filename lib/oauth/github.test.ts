import assert from "node:assert/strict";
import { test } from "node:test";

process.env.SEAMWELL_GITHUB_CLIENT_ID = "Iv1.test";
process.env.SEAMWELL_GITHUB_APP_SLUG = "seamwell-test";

/** A fake GitHub: the device flow answers in turn from `answers`, and the API knows one user. */
function fakeGitHub(answers: Record<string, unknown>[]) {
  const calls: { url: string; body: string }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = String(init?.body ?? "");
    calls.push({ url, body });
    const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (url.endsWith("/login/device/code")) return json({ device_code: "dev-123", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 5 });
    if (url.endsWith("/login/oauth/access_token")) return json(answers.shift() ?? { error: "authorization_pending" });
    if (url.endsWith("/user")) return json({ login: "octo" });
    if (url.includes("/user/installations?")) return json({ installations: [{ id: 7 }] });
    if (url.includes("/user/installations/7/repositories")) return json({ repositories: [{ full_name: "octo/web", private: true }, { full_name: "octo/api", private: false }] });
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  return { f, calls };
}

test("device flow: code, waiting, slowing down, then the repositories you installed it on", async () => {
  const gh = await import("./github");
  const { f, calls } = fakeGitHub([{ error: "authorization_pending" }, { error: "slow_down", interval: 10 }, { access_token: "ghu_ACCESS", refresh_token: "ghr_REFRESH", expires_in: 28800 }]);
  const v = await gh.startSignIn(f);
  assert.equal(v.status, "waiting");
  assert.equal(v.userCode, "ABCD-1234");
  assert.equal(new URLSearchParams(calls[0].body).get("client_id"), "Iv1.test");
  assert.ok(!JSON.stringify(v).includes("dev-123"), "the device code never goes to the browser");

  const now = Date.now();
  await gh.pollNowForTests(v.id, f, now);
  assert.equal(gh.signInView(v.id)!.status, "waiting");
  await gh.pollNowForTests(v.id, f, now);
  await gh.pollNowForTests(v.id, f, now);
  const poll = new URLSearchParams(calls.find((c) => c.url.endsWith("/access_token"))!.body);
  assert.equal(poll.get("grant_type"), "urn:ietf:params:oauth:grant-type:device_code");
  assert.equal(poll.get("client_secret"), null, "no client secret anywhere");

  const done = gh.signInView(v.id)!;
  assert.equal(done.status, "done");
  assert.equal(done.login, "octo");
  assert.deepEqual(done.repos, [{ fullName: "octo/api", private: false }, { fullName: "octo/web", private: true }]);
  assert.equal(done.installUrl, "https://github.com/apps/seamwell-test/installations/new");
  assert.ok(!JSON.stringify(done).includes("ghu_") && !JSON.stringify(done).includes("ghr_"), "tokens never go to the browser");

  const result = gh.signInResult(v.id)!;
  assert.equal(result.token, "ghu_ACCESS");
  assert.equal(result.refreshToken, "ghr_REFRESH");
  assert.equal(Number(result.tokenExpires), now + 28800 * 1000);
  gh.endSignIn(v.id);
  assert.equal(gh.signInResult(v.id), undefined);
});

test("device flow: cancelled on GitHub, or the code expired", async () => {
  const gh = await import("./github");
  const denied = fakeGitHub([{ error: "access_denied" }]);
  const a = await gh.startSignIn(denied.f);
  await gh.pollNowForTests(a.id, denied.f);
  assert.equal(gh.signInView(a.id)!.status, "denied");
  assert.equal(gh.signInResult(a.id), undefined);

  const slow = fakeGitHub([]);
  const b = await gh.startSignIn(slow.f);
  await gh.pollNowForTests(b.id, slow.f, Date.now() + 901_000);
  assert.equal(gh.signInView(b.id)!.status, "expired");
});

test("without the app's client ID, sign-in says so instead of failing oddly", async () => {
  const gh = await import("./github");
  const saved = process.env.SEAMWELL_GITHUB_CLIENT_ID;
  process.env.SEAMWELL_GITHUB_CLIENT_ID = "";
  try {
    assert.equal(gh.githubSignInAvailable(), false);
    await assert.rejects(gh.startSignIn(fakeGitHub([]).f), /isn't set up in this copy of Seamwell/);
  } finally {
    process.env.SEAMWELL_GITHUB_CLIENT_ID = saved;
  }
});

test("refresh: a token close to expiring is renewed once, saved, and a pasted token is left alone", async () => {
  const { saveConfig, getConfig, view, resolveValues } = await import("../board/config");
  const { CONNECTORS } = await import("../board/service");
  const { freshConfig } = await import("./refresh");
  const github = CONNECTORS.find((c) => c.id === "github")!;
  const now = Date.now();

  // Pasted token: nothing to renew.
  const pasted = { repo: "o/r", token: "github_pat_X" };
  assert.deepEqual(await freshConfig(github, pasted, now), pasted);

  // Signed in, 2 hours left: unchanged.
  const signed = { repo: "o/r", token: "ghu_OLD", refreshToken: "ghr_OLD", tokenExpires: String(now + 2 * 3600_000), account: "octo" };
  saveConfig(github, signed);
  assert.equal((await freshConfig(github, signed, now)).token, "ghu_OLD");

  // Five minutes left: renewed, once, even when asked twice at the same time.
  const near = { ...signed, tokenExpires: String(now + 5 * 60_000) };
  saveConfig(github, near);
  let refreshes = 0;
  const real = globalThis.fetch;
  globalThis.fetch = (async (_u: string | URL | Request, init?: RequestInit) => {
    refreshes++;
    const b = new URLSearchParams(String(init?.body));
    assert.equal(b.get("grant_type"), "refresh_token");
    assert.equal(b.get("refresh_token"), "ghr_OLD");
    assert.equal(b.get("client_secret"), null);
    return new Response(JSON.stringify({ access_token: "ghu_NEW", refresh_token: "ghr_NEW", expires_in: 28800 }), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    const [a, b] = await Promise.all([freshConfig(github, near, now), freshConfig(github, near, now)]);
    assert.equal(refreshes, 1, "refresh tokens are single-use: one renewal at a time");
    assert.equal(a.token, "ghu_NEW");
    assert.equal(b.token, "ghu_NEW");
    assert.equal(getConfig("github")!.refreshToken, "ghr_NEW", "the new refresh token is saved");

    // A refresh GitHub refuses becomes a clear "sign in again".
    saveConfig(github, { ...near, refreshToken: "ghr_BAD" });
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "bad_refresh_token" }), { headers: { "content-type": "application/json" } })) as typeof fetch;
    await assert.rejects(freshConfig(github, { ...near, refreshToken: "ghr_BAD" }, now), /Sign in again/);
  } finally {
    globalThis.fetch = real;
  }

  // The form never sees the refresh token, and keeps it only while the token is unchanged.
  saveConfig(github, signed);
  const v = view(github);
  assert.equal(v.values.refreshToken, undefined);
  assert.equal(v.values.account, "octo");
  assert.equal(resolveValues(github, { ...v.values }).values!.refreshToken, "ghr_OLD", "re-saving keeps the sign-in");
  const typed = resolveValues(github, { ...v.values, token: "github_pat_NEW" }).values!;
  assert.equal(typed.refreshToken, undefined, "a pasted token replaces the sign-in");
  assert.equal(typed.account, undefined);
});

test("Seamwell's own app is used on github.com, and another host needs its own", async () => {
  const gh = await import("./github");
  const keys = ["SEAMWELL_GITHUB_CLIENT_ID", "SEAMWELL_GITHUB_APP_SLUG", "SEAMWELL_GITHUB_URL"] as const;
  const saved = keys.map((k) => process.env[k]);
  try {
    for (const k of keys) delete process.env[k];
    assert.deepEqual([gh.githubApp().clientId, gh.githubApp().slug, gh.githubApp().web], ["Iv23lie6G2S7OF6llGJ1", "seamwell", "https://github.com"]);
    assert.equal(gh.githubSignInAvailable(), true);
    process.env.SEAMWELL_GITHUB_URL = "https://github.example.com/";
    assert.deepEqual([gh.githubApp().clientId, gh.githubApp().slug, gh.githubApp().web], ["", "", "https://github.example.com"]);
    assert.equal(gh.githubSignInAvailable(), false);
  } finally {
    keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
  }
});
