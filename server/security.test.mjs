import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { request } from "node:http";
import { once } from "node:events";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { gzipSync } from "node:zlib";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  blockedIpAddress,
  validatePublicHttpUrl,
  fetchPublicHttp,
  readResponseBytes,
} from "./public-http.mjs";

function fakeTransport(responses) {
  const calls = [];
  const transport = {
    lookup: async () => [{ address: "8.8.8.8", family: 4 }],
    httpRequest(url, options, callback) {
      const req = new EventEmitter();
      req.end = (body) => {
        calls.push({ url, options, body });
        queueMicrotask(() => {
          const fixture = responses.shift();
          const incoming = Readable.from([
            fixture.body || Buffer.from("fixture"),
          ]);
          incoming.statusCode = fixture.status || 200;
          incoming.headers = fixture.headers || {};
          callback(incoming);
        });
      };
      return req;
    },
  };
  transport.httpsRequest = transport.httpRequest;
  return { transport, calls };
}

let child, base, dir;
before(async () => {
  dir = mkdtempSync(join(tmpdir(), "tepub-security-"));
  mkdirSync(join(dir, "build/_app"), { recursive: true });
  writeFileSync(join(dir, "build/index.html"), "<html>fixture</html>");
  writeFileSync(join(dir, "build/_app/normal.js"), "fixture()");
  child = spawn(
    process.execPath,
    [fileURLToPath(new URL("./web-server.mjs", import.meta.url))],
    {
      env: {
        ...process.env,
        PORT: "0",
        TEPUB_WEB_ROOT: join(dir, "build"),
        TEPUB_DATA_DIR: join(dir, "data"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const [chunk] = await once(child.stdout, "data");
  base = `http://127.0.0.1:${String(chunk).match(/listening on (\d+)/)[1]}`;
});
after(async () => {
  if (child?.exitCode === null) {
    child.kill();
    await once(child, "exit");
  }
  // Only the unique test-created directory is ever removed.
  if (dir?.startsWith(join(tmpdir(), "tepub-security-")))
    rmSync(dir, { recursive: true, force: true });
});

async function api(path, method = "GET", body, token) {
  const response = await fetch(base + path, {
    method,
    signal: AbortSignal.timeout(5000),
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}

function delayed(path, method, body, token) {
  const text = JSON.stringify(body);
  let complete;
  const response = new Promise((resolve) => {
    complete = resolve;
  });
  const req = request(
    base + path,
    {
      method,
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(text),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    },
    (res) => {
      let text = "";
      res.on("data", (chunk) => {
        text += chunk;
      });
      res.on("end", () =>
        complete({ status: res.statusCode, data: JSON.parse(text) }),
      );
    },
  );
  req.write(text.slice(0, -1));
  return { finish: () => req.end(text.slice(-1)), response };
}

test("normal static assets, SPA routes, directories and HEAD leave the server alive", async () => {
  for (const path of ["/", "/_app", "/_app/", "/library", "/_app/normal.js"]) {
    assert.equal((await fetch(base + path)).status, 200);
  }
  const head = await fetch(base + "/_app/normal.js", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  assert.equal(await (await fetch(base + "/healthz")).text(), "ok\n");
  assert.equal(child.exitCode, null);
});

test("concurrent registration keeps both accounts; normal login and settings still work", async () => {
  const slow = delayed("/api/auth/register", "POST", {
    username: "slow_user",
    password: "Fixture-123",
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  const fast = await api("/api/auth/register", "POST", {
    username: "fast_user",
    password: "Fixture-123",
  });
  slow.finish();
  assert.equal((await slow.response).status, 200);
  assert.equal(fast.status, 200);
  const db = JSON.parse(readFileSync(join(dir, "data/users.json"), "utf8"));
  assert.ok(db.users.slow_user && db.users.fast_user);
  const login = await api("/api/auth/login", "POST", {
    username: "FAST_USER",
    password: "Fixture-123",
  });
  assert.equal(login.status, 200);
  const settings = { theme: "dark", apiKey: "fixture-only" };
  assert.equal(
    (await api("/api/settings", "PUT", { settings }, login.data.token)).status,
    200,
  );
  assert.deepEqual(
    (await api("/api/settings", "GET", undefined, login.data.token)).data
      .settings,
    settings,
  );
});

test("a settings request cannot revive a logged-out token", async () => {
  const login = await api("/api/auth/login", "POST", {
    username: "slow_user",
    password: "Fixture-123",
  });
  const token = login.data.token;
  const pending = delayed(
    "/api/settings",
    "PUT",
    { settings: { stale: true } },
    token,
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await api("/api/auth/logout", "POST", {}, token)).status, 200);
  pending.finish();
  assert.equal((await pending.response).status, 401);
  assert.equal(
    (await api("/api/settings", "GET", undefined, token)).status,
    401,
  );
});

test("private, loopback and mapped IPv6 URLs never reach the outbound transport", async () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "0:0:0:0:0:ffff:7f00:1",
    "fc00::1",
    "fe80::1",
    "2002:7f00:1::",
  ]) {
    assert.equal(blockedIpAddress(address), true, address);
  }
  assert.equal(blockedIpAddress("8.8.8.8"), false);
  assert.equal(blockedIpAddress("2606:4700:4700::1111"), false);
  await assert.rejects(fetchPublicHttp("http://[::ffff:127.0.0.1]:1/"));
  await assert.rejects(
    validatePublicHttpUrl("https://fixture.invalid/", "test", async () => [
      { address: "8.8.8.8", family: 4 },
      { address: "10.0.0.1", family: 4 },
    ]),
  );
  const login = await api("/api/auth/login", "POST", {
    username: "fast_user",
    password: "Fixture-123",
  });
  assert.equal(
    (
      await api(
        "/api/commands/download_remote_image",
        "POST",
        { url: "http://[::ffff:127.0.0.1]:1/" },
        login.data.token,
      )
    ).status,
    400,
  );
});

test("response limits stop streaming bodies rather than buffering the whole response", async () => {
  assert.deepEqual(
    await readResponseBytes(new Response("okay"), 4),
    Buffer.from("okay"),
  );
  await assert.rejects(
    readResponseBytes(
      new Response("too large", { headers: { "content-length": "9" } }),
      4,
    ),
  );
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(3));
      controller.enqueue(new Uint8Array(3));
    },
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(readResponseBytes(new Response(stream), 4));
  assert.equal(cancelled, true);
});

test("outbound connections pin validated DNS without changing Host, TLS URL or request bodies", async () => {
  const { transport, calls } = fakeTransport([{ body: Buffer.from("result") }]);
  const result = await fetchPublicHttp(
    "https://api.fixture.invalid/v1",
    {
      method: "POST",
      headers: {
        authorization: "Bearer fixture",
        "content-type": "application/json",
      },
      body: '{"model":"fixture"}',
    },
    transport,
  );
  assert.equal((await readResponseBytes(result, 100)).toString(), "result");
  assert.equal(calls[0].url.hostname, "api.fixture.invalid");
  assert.equal(calls[0].options.headers.authorization, "Bearer fixture");
  assert.equal(calls[0].body.toString(), '{"model":"fixture"}');
  calls[0].options.lookup(
    "api.fixture.invalid",
    { all: true },
    (error, addresses) => {
      assert.equal(error, null);
      assert.deepEqual(addresses, [{ address: "8.8.8.8", family: 4 }]);
    },
  );
});

test("redirects validate every hop and strip credentials only when the origin changes", async () => {
  const blocked = fakeTransport([
    { status: 307, headers: { location: "http://127.0.0.1/private" } },
  ]);
  await assert.rejects(
    fetchPublicHttp("https://api.fixture.invalid/", {}, blocked.transport),
  );
  assert.equal(blocked.calls.length, 1);
  const allowed = fakeTransport([
    { status: 307, headers: { location: "/same" } },
    {
      status: 302,
      headers: { location: "https://other.fixture.invalid/different" },
    },
    { body: Buffer.from("done") },
  ]);
  const result = await fetchPublicHttp(
    "https://api.fixture.invalid/",
    {
      method: "POST",
      headers: { authorization: "Bearer fixture" },
      body: "body",
    },
    allowed.transport,
  );
  await result.arrayBuffer();
  assert.equal(
    allowed.calls[1].options.headers.authorization,
    "Bearer fixture",
  );
  assert.equal(allowed.calls[1].options.method, "POST");
  assert.equal(allowed.calls[2].options.headers.authorization, undefined);
  assert.equal(allowed.calls[2].options.method, "GET");
});

test("multipart uploads and compressed responses keep their existing behavior", async () => {
  const { transport, calls } = fakeTransport([
    {
      body: gzipSync(Buffer.from("compressed response")),
      headers: { "content-encoding": "gzip" },
    },
  ]);
  const form = new FormData();
  form.set(
    "image",
    new Blob(["fixture image"], { type: "image/png" }),
    "fixture.png",
  );
  const result = await fetchPublicHttp(
    "https://api.fixture.invalid/images",
    {
      method: "POST",
      body: form,
    },
    transport,
  );
  assert.match(
    calls[0].options.headers["content-type"],
    /^multipart\/form-data; boundary=/,
  );
  assert.match(calls[0].body.toString(), /fixture\.png/);
  assert.equal(
    (await readResponseBytes(result, 100)).toString(),
    "compressed response",
  );
});

test("an invalid upstream status cannot crash the proxy process", async () => {
  const { transport } = fakeTransport([{ status: 999 }]);
  await assert.rejects(
    fetchPublicHttp("https://api.fixture.invalid/", {}, transport),
  );
});

test("a corrupt account database is not silently replaced by an empty database", async () => {
  const path = join(dir, "data/users.json");
  const original = readFileSync(path);
  writeFileSync(path, "{broken");
  try {
    const result = await api("/api/auth/register", "POST", {
      username: "new_user",
      password: "Fixture-123",
    });
    assert.equal(result.status, 500);
    assert.equal(readFileSync(path, "utf8"), "{broken");
  } finally {
    writeFileSync(path, original);
  }
});
