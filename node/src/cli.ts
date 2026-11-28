#!/usr/bin/env node
/**
 * The mailhuset command: send, inspect and look up email from a terminal,
 * a script or a coding agent. No dependencies beyond Node 18+.
 *
 *   npx mailhuset login
 *   npx mailhuset check --subject "Welcome" --html-file welcome.html
 *   npx mailhuset send --from "Acme <hi@acme.no>" --to kari@example.no --subject Hi --text "Hello"
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, chmodSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { Mailhuset, MailhusetError, type ContentCheckResult } from "./index.js";

const VERSION = "0.4.0";

const HELP = `mailhuset ${VERSION}: Mailhuset from the command line

Usage: mailhuset <command> [options]

Commands
  login                      Save an API key for this computer (or set MAILHUSET_API_KEY)
  logout                     Forget the saved key
  send                       Send one email
  check                      Inspect a draft: spam signals, links, images, accessibility
  messages list              Recent messages (--status, --search, --limit)
  messages get <id>          One message and its timeline
  domains list               Your sending domains
  domains get <domain>       A domain's DNS records and status
  domains verify <domain>    Check a domain's DNS again
  templates list             Your stored templates
  validate <email>...        Whether addresses can receive email
  event <name> --email <a>   Report an event (starts automations listening for it)

Send options
  --from <addr>              Sender on a verified domain, e.g. "Acme <hi@acme.no>"
  --to <addr>                Recipient; repeat for more
  --cc, --bcc, --reply-to    Repeat for more
  --subject <text>
  --html <html> | --html-file <path>
  --text <text> | --text-file <path>
  --template <alias>         Send a stored template instead of a body
  --model <json>             Values for the template's merge fields
  --stream <name>            "transactional" (default) or "broadcast"
  --send-at <iso>            Schedule up to 30 days ahead
  --check                    Run the pre-send check first and stop if it is poor

Check options
  --subject, --html, --html-file, --text, --text-file as above
  --bulk                     Newsletter or other bulk mail (needs an unsubscribe link)
  --no-links                 Skip visiting links and images (faster)

Event options
  --email <addr>             Who it is about
  --data <json>              Values the emails can use, for this run only
  --fields <json>            Contact fields to save on the person

Global options
  --json                     Print the raw API answer
  --api-key <key>            Use this key instead of the saved one
  --base-url <url>           API address (default https://api.mailhuset.com/v1)
  -h, --help                 This help
  -v, --version              The version

Exit codes: 0 done, 1 the API refused or the check found the draft poor, 2 wrong usage.
`;

class UsageError extends Error {}

function configPath(): string {
  const base = process.platform === "win32"
    ? process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")
    : process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  return join(base, "mailhuset", "config.json");
}

function savedKey(): string | undefined {
  try {
    const cfg = JSON.parse(readFileSync(configPath(), "utf8")) as { apiKey?: string };
    return cfg.apiKey;
  } catch {
    return undefined;
  }
}

/** Read a line from the terminal without echoing it, or the whole of a pipe. */
async function readSecret(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const c of stdin) chunks.push(c as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stderr.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding("utf8");
  return new Promise((resolve, reject) => {
    let value = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          done();
          resolve(value.trim());
          return;
        }
        if (c === "\u0003") {
          done();
          reject(new UsageError("Cancelled"));
          return;
        }
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    const done = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stderr.write("\n");
    };
    stdin.on("data", onData);
  });
}

function json(value: string | undefined, flag: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  try {
    const v = JSON.parse(value);
    if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new UsageError(`${flag} must be a JSON object, e.g. ${flag} '{"name":"Kari"}'`);
}

function body(inline: string | undefined, file: string | undefined, flag: string): string | undefined {
  if (inline !== undefined && file !== undefined) throw new UsageError(`Give --${flag} or --${flag}-file, not both`);
  if (file === undefined) return inline;
  try {
    return readFileSync(file, "utf8");
  } catch {
    throw new UsageError(`Could not read ${file}`);
  }
}

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code: string, s: string) => (tty ? `\u001b[${code}m${s}\u001b[0m` : s);
const green = (s: string) => paint("32", s);
const yellow = (s: string) => paint("33", s);
const red = (s: string) => paint("31", s);
const dim = (s: string) => paint("2", s);
const bold = (s: string) => paint("1", s);

function printCheck(r: ContentCheckResult): void {
  const tone = r.rating === "good" ? green : r.rating === "fair" ? yellow : red;
  console.log(tone(bold(`${r.rating[0].toUpperCase()}${r.rating.slice(1)}: ${r.score}/100`)));
  const labels: Record<string, string> = {
    content: "Spam signals",
    links: "Links",
    images: "Images",
    accessibility: "Accessibility (does not change the score)",
  };
  for (const cat of ["content", "links", "images", "accessibility"]) {
    const items = r.findings.filter((f) => (f.category ?? "content") === cat);
    if (!items.length) continue;
    console.log(`\n${bold(labels[cat])}`);
    for (const f of items) {
      const mark = f.severity === "good" ? green("ok") : f.severity === "warn" ? yellow("!!") : red("xx");
      console.log(`  ${mark} ${f.title}`);
      console.log(dim(`     ${f.detail}`));
    }
  }
}

function table(rows: Record<string, unknown>[], cols: string[]): void {
  if (!rows.length) {
    console.log(dim("Nothing yet."));
    return;
  }
  const cell = (v: unknown) => (v === null || v === undefined ? "" : String(v)).replace(/\s+/g, " ");
  const widths = cols.map((c) => Math.min(48, Math.max(c.length, ...rows.map((r) => cell(r[c]).length))));
  const line = (vals: string[]) => vals.map((v, i) => (v.length > widths[i] ? `${v.slice(0, widths[i] - 1)}…` : v.padEnd(widths[i]))).join("  ");
  console.log(bold(line(cols)));
  for (const r of rows) console.log(line(cols.map((c) => cell(r[c]))));
}

async function main(argv: string[]): Promise<number> {
  const { values: o, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      from: { type: "string" },
      to: { type: "string", multiple: true },
      cc: { type: "string", multiple: true },
      bcc: { type: "string", multiple: true },
      "reply-to": { type: "string", multiple: true },
      subject: { type: "string" },
      html: { type: "string" },
      "html-file": { type: "string" },
      text: { type: "string" },
      "text-file": { type: "string" },
      template: { type: "string" },
      model: { type: "string" },
      stream: { type: "string" },
      "send-at": { type: "string" },
      check: { type: "boolean" },
      bulk: { type: "boolean" },
      "no-links": { type: "boolean" },
      email: { type: "string" },
      data: { type: "string" },
      fields: { type: "string" },
      status: { type: "string" },
      search: { type: "string" },
      limit: { type: "string" },
      json: { type: "boolean" },
      "api-key": { type: "string" },
      "base-url": { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  if (o.version) {
    console.log(VERSION);
    return 0;
  }
  const [cmd, sub, ...rest] = positionals;
  if (o.help || !cmd || cmd === "help") {
    console.log(HELP);
    return cmd || o.help ? 0 : 2;
  }

  if (cmd === "login") {
    const key = o["api-key"] ?? (await readSecret("Paste an API key from the dashboard (Developers > API keys): "));
    if (!/^mh_(live|test)_/.test(key)) throw new UsageError("That does not look like a Mailhuset API key (they start with mh_live_ or mh_test_)");
    const p = configPath();
    mkdirSync(join(p, ".."), { recursive: true });
    writeFileSync(p, JSON.stringify({ apiKey: key }, null, 2), { mode: 0o600 });
    try {
      chmodSync(p, 0o600);
    } catch {
      /* Windows keeps the file in the user's own profile */
    }
    console.log(green(`Saved to ${p}`));
    return 0;
  }
  if (cmd === "logout") {
    const p = configPath();
    if (existsSync(p)) writeFileSync(p, "{}", { mode: 0o600 });
    console.log("The saved key is gone.");
    return 0;
  }

  const apiKey = o["api-key"] || process.env.MAILHUSET_API_KEY || savedKey();
  if (!apiKey) throw new UsageError("No API key. Run `mailhuset login`, or set MAILHUSET_API_KEY.");
  const mh = new Mailhuset(apiKey, { baseUrl: o["base-url"] || process.env.MAILHUSET_BASE_URL || undefined });
  const out = (v: unknown) => console.log(JSON.stringify(v, null, 2));

  switch (cmd) {
    case "check": {
      const r = await mh.content.check({
        subject: o.subject,
        html: body(o.html, o["html-file"], "html"),
        text: body(o.text, o["text-file"], "text"),
        bulk: o.bulk,
        checkLinks: !o["no-links"],
      });
      if (o.json) out(r);
      else printCheck(r);
      return r.rating === "poor" ? 1 : 0;
    }
    case "send": {
      if (!o.from || !o.to?.length) throw new UsageError("send needs --from and at least one --to");
      const html = body(o.html, o["html-file"], "html");
      const text = body(o.text, o["text-file"], "text");
      if (!o.template && html === undefined && text === undefined) {
        throw new UsageError("send needs --html, --text or --template");
      }
      if (o.check && !o.template) {
        const r = await mh.content.check({ subject: o.subject, html, text, bulk: o.stream === "broadcast" });
        if (r.rating === "poor") {
          printCheck(r);
          console.error(red("\nNot sent: the check found the draft poor. Fix it, or send without --check."));
          return 1;
        }
      }
      const res = await mh.emails.send({
        from: o.from,
        to: o.to,
        cc: o.cc,
        bcc: o.bcc,
        replyTo: o["reply-to"],
        subject: o.subject,
        html,
        text,
        templateAlias: o.template,
        templateModel: json(o.model, "--model"),
        stream: o.stream,
        sendAt: o["send-at"],
      });
      if (o.json) out(res);
      else console.log(green(`Queued ${res.id}`));
      return 0;
    }
    case "messages": {
      if (sub === "get") {
        if (!rest[0]) throw new UsageError("messages get needs a message id");
        out(await mh.emails.get(rest[0]));
        return 0;
      }
      if (sub && sub !== "list") throw new UsageError(`Unknown: messages ${sub}`);
      const limit = o.limit ? Number(o.limit) : 20;
      const res = await mh.emails.list({ limit, status: o.status, search: o.search });
      if (o.json) out(res);
      else table(res.items as unknown as Record<string, unknown>[], ["id", "status", "to", "subject", "createdAt"]);
      return 0;
    }
    case "domains": {
      if (sub === "get" || sub === "verify") {
        if (!rest[0]) throw new UsageError(`domains ${sub} needs a domain`);
        out(sub === "get" ? await mh.domains.get(rest[0]) : await mh.domains.verify(rest[0]));
        return 0;
      }
      if (sub && sub !== "list") throw new UsageError(`Unknown: domains ${sub}`);
      const res = (await mh.domains.list()) as Record<string, unknown>[] | { data?: Record<string, unknown>[] };
      const rows = Array.isArray(res) ? res : res.data ?? [];
      if (o.json) out(res);
      else table(rows, ["domain", "status", "createdAt"]);
      return 0;
    }
    case "templates": {
      if (sub && sub !== "list") throw new UsageError(`Unknown: templates ${sub}`);
      const res = (await mh.templates.list()) as Record<string, unknown>[] | { data?: Record<string, unknown>[] };
      const rows = Array.isArray(res) ? res : res.data ?? [];
      if (o.json) out(res);
      else table(rows, ["alias", "name", "subject", "updatedAt"]);
      return 0;
    }
    case "validate": {
      const emails = [sub, ...rest].filter(Boolean) as string[];
      if (!emails.length) throw new UsageError("validate needs at least one address");
      const results = emails.length === 1 ? [await mh.addresses.validate(emails[0])] : (await mh.addresses.validateBatch(emails)).results;
      if (o.json) out(results);
      else
        for (const r of results) {
          const tone = r.verdict === "deliverable" ? green : r.verdict === "undeliverable" ? red : yellow;
          const extra = [r.reasons.length ? r.reasons.join(", ") : "", r.suggestion ? `did you mean ${r.suggestion}?` : ""].filter(Boolean).join("; ");
          console.log(`${r.email}  ${tone(r.verdict)}${extra ? dim(`  ${extra}`) : ""}`);
        }
      return results.some((r) => r.verdict === "undeliverable") ? 1 : 0;
    }
    case "event": {
      if (!sub) throw new UsageError('event needs a name, e.g. mailhuset event user.signed_up --email kari@example.no');
      if (!o.email) throw new UsageError("event needs --email");
      const res = await mh.events.send({ name: sub, email: o.email, data: json(o.data, "--data"), fields: json(o.fields, "--fields") });
      if (o.json) out(res);
      else console.log(green(`Accepted: ${res.started} started, ${res.exited} ended`));
      return 0;
    }
    default:
      throw new UsageError(`Unknown command: ${cmd}. Run mailhuset --help.`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    if (err instanceof UsageError || (err instanceof TypeError && "code" in err && String((err as { code: unknown }).code).startsWith("ERR_PARSE_ARGS"))) {
      console.error(red(err.message));
      process.exit(2);
    }
    if (err instanceof MailhusetError) {
      console.error(red(`${err.status}: ${err.message}`));
      process.exit(1);
    }
    console.error(red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  },
);
