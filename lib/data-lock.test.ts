import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { alreadyRunningMessage, claimDataDir } from "./data-lock";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "sw-lock-"));
const listen = () =>
  new Promise<net.Server>((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => resolve(s));
  });
const portOf = (s: net.Server) => (s.address() as net.AddressInfo).port;
// A pid that has certainly exited.
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

test("the first server claims the data folder and releases it on exit", async () => {
  const dir = tmp();
  const c = await claimDataDir(dir, 3100);
  assert.ok(c.ok);
  const lock = JSON.parse(fs.readFileSync(path.join(dir, "server.lock"), "utf8"));
  assert.deepEqual(lock, { pid: process.pid, port: 3100 });
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "server.lock")).mode & 0o777, 0o600);
  c.release();
  assert.equal(fs.existsSync(path.join(dir, "server.lock")), false);
});

test("a second server is turned away while the first is alive and listening", async () => {
  const dir = tmp();
  const server = await listen();
  try {
    // The test process plays the running server: alive, and listening on the recorded port.
    fs.writeFileSync(path.join(dir, "server.lock"), JSON.stringify({ pid: process.pid, port: portOf(server) }));
    const c = await claimDataDir(dir, 3101, process.pid + 100000);
    assert.equal(c.ok, false);
    if (!c.ok) {
      assert.equal(c.holder.port, portOf(server));
      const msg = alreadyRunningMessage(dir, c);
      assert.match(msg, new RegExp(`127\\.0\\.0\\.1:${portOf(server)}`));
      assert.ok(msg.includes(c.lockFile));
    }
  } finally {
    server.close();
  }
});

test("a claim left by a server that died is taken over", async () => {
  const dir = tmp();
  const server = await listen();
  try {
    fs.writeFileSync(path.join(dir, "server.lock"), JSON.stringify({ pid: deadPid(), port: portOf(server) }));
    const c = await claimDataDir(dir, 3100);
    assert.ok(c.ok);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "server.lock"), "utf8")).pid, process.pid);
  } finally {
    server.close();
  }
});

test("a reused pid with nothing on its port, or a broken lock file, is taken over", async () => {
  const dir = tmp();
  const server = await listen();
  const port = portOf(server);
  await new Promise((r) => server.close(r));
  fs.writeFileSync(path.join(dir, "server.lock"), JSON.stringify({ pid: process.pid, port }));
  assert.ok((await claimDataDir(dir, 3100, process.pid + 100000)).ok);

  const dir2 = tmp();
  fs.writeFileSync(path.join(dir2, "server.lock"), "{not json");
  assert.ok((await claimDataDir(dir2, 3100)).ok);
});

test("release leaves another server's claim alone", async () => {
  const dir = tmp();
  const c = await claimDataDir(dir, 3100);
  assert.ok(c.ok);
  fs.writeFileSync(path.join(dir, "server.lock"), JSON.stringify({ pid: process.pid + 1, port: 3105 }));
  c.release();
  assert.ok(fs.existsSync(path.join(dir, "server.lock")));
});
