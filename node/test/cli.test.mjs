// The command-line tool against a local fake API. Run with `npm test` (builds first).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const calls = [];
let base;
let server;

const answers = {
  "POST /v1/email": [201, { id: "msg_1", status: "queued" }],
  "POST /v1/content/check": [200, { score: 70, rating: "fair", findings: [
    { id: "no-text-part", severity: "warn", title: "No plain-text alternative", detail: "Add one." },
    { category: "accessibility", id: "a11y-vague-links", severity: "warn", title: "Vague link text", detail: "Say where it goes." },
  ] }],
  "GET /v1/email?limit=5&status=bounced": [200, { items: [{ id: "msg_9", status: "bounced", to: ["x@y.no"], subject: "Hi", createdAt: "2026-11-28" }], total: 1, limit: 5, offset: 0 }],
  "POST /v1/addresses/validate": [200, { email: "kari@gmial.com", verdict: "risky", reasons: ["typo"], suggestion: "kari@gmail.com" }],
  "POST /v1/events": [202, { accepted: true, started: 1, exited: 0 }],
};

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const key = `${req.method} ${req.url}`;
      calls.push({ key, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : undefined });
      const [status, body] = answers[key] ?? [404, { message: "Not found", error: "not_found" }];
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}/v1`;
});
after(() => server.close());

function run(args, env = {}) {
  const home = mkdtempSync(join(tmpdir(), "mh-cli-"));
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { env: { ...process.env, MAILHUSET_API_KEY: "mh_test_abc", MAILHUSET_BASE_URL: base, APPDATA: home, XDG_CONFIG_HOME: home, NO_COLOR: "1", ...env } },
      (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }),
    );
  });
}

test("send posts the message with the key and prints the id", async () => {
  const r = await run(["send", "--from", "Acme <hi@acme.no>", "--to", "a@x.no", "--to", "b@x.no", "--subject", "Hi", "--text", "Hello"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Queued msg_1/);
  const c = calls.find((x) => x.key === "POST /v1/email");
  assert.equal(c.auth, "Bearer mh_test_abc");
  assert.deepEqual(c.body.to, ["a@x.no", "b@x.no"]);
});

test("send reads the body from a file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "mh-html-"));
  const file = join(dir, "mail.html");
  writeFileSync(file, "<p>From a file</p>");
  calls.length = 0;
  const r = await run(["send", "--from", "hi@acme.no", "--to", "a@x.no", "--subject", "Hi", "--html-file", file]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(calls.find((x) => x.key === "POST /v1/email").body.html, "<p>From a file</p>");
});

test("check prints findings grouped by section and exits 0 when not poor", async () => {
  const r = await run(["check", "--subject", "Hi", "--html", "<a href='#'>here</a>"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /Fair: 70\/100/);
  assert.match(r.stdout, /Spam signals/);
  assert.match(r.stdout, /Accessibility/);
});

test("messages list passes filters", async () => {
  const r = await run(["messages", "list", "--status", "bounced", "--limit", "5"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /msg_9/);
});

test("validate shows the verdict and suggestion", async () => {
  const r = await run(["validate", "kari@gmial.com"]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /risky/);
  assert.match(r.stdout, /did you mean kari@gmail.com/);
});

test("event sends data as JSON", async () => {
  calls.length = 0;
  const r = await run(["event", "user.signed_up", "--email", "kari@x.no", "--data", '{"plan":"pro"}']);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(calls[0].body, { name: "user.signed_up", email: "kari@x.no", data: { plan: "pro" } });
});

test("usage errors exit 2, API errors exit 1", async () => {
  assert.equal((await run(["send", "--from", "a@b.no"])).code, 2);
  assert.equal((await run(["event", "x", "--email", "a@b.no", "--data", "not json"])).code, 2);
  assert.equal((await run(["messages", "list"], { MAILHUSET_API_KEY: "" })).code, 2);
  const r = await run(["domains", "get", "nope.no"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /404: Not found/);
});

test("login saves the key and the next command uses it", async () => {
  const home = mkdtempSync(join(tmpdir(), "mh-login-"));
  const env = { APPDATA: home, XDG_CONFIG_HOME: home, MAILHUSET_API_KEY: "" };
  assert.equal((await run(["login", "--api-key", "mh_test_saved"], env)).code, 0);
  calls.length = 0;
  assert.equal((await run(["event", "e.x", "--email", "a@b.no"], env)).code, 0);
  assert.equal(calls[0].auth, "Bearer mh_test_saved");
  assert.equal((await run(["login", "--api-key", "nope"], env)).code, 2);
});
