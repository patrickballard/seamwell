// Plants a known problem in each configured test account, for a seeded live check. Needs write
// credentials for test accounts only; see docs/live-checks.md. --dry-run prints without sending.
import { SEEDERS } from "../lib/board/seed";

const dry = process.argv.includes("--dry-run");
async function main() {
  let failed = 0;
  let ran = 0;
  for (const s of SEEDERS) {
    const raw = process.env[s.env];
    if (!raw) {
      console.log(`– ${s.id}: ${s.env} not set, skipped`);
      continue;
    }
    ran++;
    let reqs;
    try {
      reqs = s.requests(raw, Date.now());
    } catch (e) {
      failed++;
      console.log(`✖ ${s.id}: ${(e as Error).message}`);
      continue;
    }
    for (const r of reqs) {
      if (dry) {
        console.log(`· ${s.id}: ${r.what} → ${r.method} ${new URL(r.url).host}${new URL(r.url).pathname}`);
        continue;
      }
      try {
        const res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, signal: AbortSignal.timeout(20_000) });
        const ok = (r.okStatus ?? [200, 201, 202, 204]).includes(res.status);
        if (!ok) failed++;
        // Never print response bodies: some echo the request, which can hold a key.
        console.log(`${ok ? "✔" : "✖"} ${s.id}: ${r.what} (${res.status})`);
      } catch (e) {
        failed++;
        console.log(`✖ ${s.id}: ${r.what} (${(e as Error).message})`);
      }
    }
  }
  console.log(`\n${ran} seeded${failed ? `, ${failed} request(s) failed` : ""}.`);
  process.exit(failed ? 1 : 0);
}

main();
