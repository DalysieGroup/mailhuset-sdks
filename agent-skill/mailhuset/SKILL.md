---
name: mailhuset
description: Send transactional email, newsletters and automation events with Mailhuset (EU email API). Use when adding email sending to an app (sign-up confirmations, password resets, receipts, notifications), handling Mailhuset webhooks, writing or checking an email template, or debugging why a Mailhuset email bounced or never arrived.
---

# Sending email with Mailhuset

Mailhuset is an EU email API (data stays in the EU). It sends transactional
email, broadcasts to lists, and automations started by events. Docs:
https://mailhuset.com/docs. API base: `https://api.mailhuset.com/v1`, Bearer
API key.

## Before writing code

1. **Key.** Read it from the environment as `MAILHUSET_API_KEY`. Never write a
   key into source, tests, fixtures or logs. Keys start with `mh_live_` or
   `mh_test_`. A **test key** accepts requests but delivers nothing: use one in
   tests and CI. Ask the user for a key with only the scope the code needs
   (`email:send` for an app that only sends).
2. **Sender.** The `from` address must be on a domain verified in the
   account. Ask the user which address to use; do not invent one. Check with
   `npx mailhuset domains list`.
3. **SDK.** Use the official package for the project's language rather than raw
   HTTP:

   | Language | Install | Client |
   | --- | --- | --- |
   | Node / TypeScript | `npm install mailhuset` | `new Mailhuset(process.env.MAILHUSET_API_KEY)` |
   | Python | `pip install mailhuset` | `Mailhuset(os.environ["MAILHUSET_API_KEY"])` |
   | PHP | `composer require dalysie/mailhuset` | `new \Mailhuset\Mailhuset(getenv('MAILHUSET_API_KEY'))` |
   | Go | `go get github.com/DalysieGroup/mailhuset-sdks/go@latest` | `mailhuset.New(os.Getenv("MAILHUSET_API_KEY"))` |

   Anything with SMTP settings (WordPress, Laravel mail, Django, Rails) can use
   the relay instead: host `smtp.mailhuset.com`, port 587 (STARTTLS) or 465
   (TLS). The user gets the username and password by connecting the app under
   Sending setup > SMTP relay in the dashboard (paid plans).

## Sending

```ts
import { Mailhuset } from "mailhuset";
const mh = new Mailhuset(process.env.MAILHUSET_API_KEY!);

const { id } = await mh.emails.send({
  from: "Acme <hello@acme.no>",
  to: user.email,
  subject: "Confirm your email",
  html,                 // always send html AND text
  text,
  idempotencyKey: `confirm-${user.id}`, // retries never double-send
});
```

Rules that matter:

- **Always include a plain-text part** alongside HTML.
- **Pass an `idempotencyKey`** for anything sent from a job, webhook handler or
  retry loop. The same key returns the original message instead of sending again.
- **Stored templates** keep copy out of code: `templateAlias: "welcome"` with
  `templateModel: { name }`. Merge fields are `{{name}}`. List them with
  `npx mailhuset templates list`.
- **Do not turn on click tracking** (`tracking: { clicks: true }`) for password
  resets, magic links or one-time codes: link rewriting and corporate link
  scanners can break or use up the link.
- **Many recipients:** `mh.emails.batch([...])` takes up to 500 messages and
  returns a result per message. Newsletters to a list belong in a broadcast
  (dashboard or API), not a loop of sends: broadcasts handle unsubscribe links,
  topics and suppression for you.
- **Schedule** with `sendAt` (ISO time, up to 30 days ahead).
- Sending to an address on the suppression list (hard bounce, complaint,
  unsubscribe) is skipped, not an error. Do not try to work around it.

## Check every email you write

Before calling an email done, run the pre-send check on it. It flags spam
signals, broken or http links, images that fail to load or are too large, a
message Gmail would clip, and accessibility problems (alt text, "click here"
links, tiny text, low contrast):

```bash
npx mailhuset check --subject "Confirm your email" --html-file emails/confirm.html --text-file emails/confirm.txt
```

Exit code 1 means the draft scored poor. Fix every `xx` and `!!` finding you
can; mention to the user any you leave. In code: `await mh.content.check({ subject, html, text })`.

When writing email HTML: tables with `role="presentation"` for layout, inline
styles, `lang` on `<html>`, `alt` on every image (`alt=""` for decoration),
images hosted on https (never `data:` URIs), body text 14px or larger, link text
that says where it goes, and the whole HTML under 100 KB.

## Webhooks

Events (`email.sent`, `email.delivered`, `email.bounced`, `email.complained`,
`email.opened`, `email.clicked`, `email.rejected`) are POSTed as JSON. Verify every request before
trusting it. The `X-Mailhuset-Signature` header is `t=<timestamp>,v1=<hex>`,
where `<hex>` is HMAC-SHA256 of `` `${timestamp}.${rawBody}` `` with the
endpoint's signing secret (env `MAILHUSET_WEBHOOK_SECRET`):

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyMailhuset(rawBody: string, header: string, secret: string): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2)));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300) return false; // reject stale requests
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const given = String(parts.v1 ?? "");
  return given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}
```

Use the **raw** request body (before JSON parsing). Answer 2xx quickly and do
the work in a job. Events can arrive more than once: make handlers idempotent
(key on `messageId` plus `type`).

## Automations

Report what users do and let automations in the dashboard decide what to send:

```ts
await mh.events.send({ name: "user.signed_up", email: user.email, data: { plan: "pro" } });
```

Event names use letters, digits, dots, dashes, underscores and colons (up to 100 characters). `data` (up to 16 KB)
is available to that run's emails as merge fields.

## Debugging delivery

```bash
npx mailhuset messages list --search kari@example.no   # find the message
npx mailhuset messages get <id>                         # its timeline and bounce reason
npx mailhuset domains get acme.no                       # DNS records still missing?
npx mailhuset validate kari@gmial.com                   # typo, throwaway or dead domain?
```

A hard bounce suppresses the address; the timeline says why. If a whole domain
fails, its DNS records (DKIM, return path) are usually not published yet.

## AI assistants

The account can also be used directly from an assistant through the MCP server
at `https://api.mailhuset.com/mcp` (see https://mailhuset.com/docs/mcp). Its
`check_content` tool runs the same pre-send check.

## Never

- Commit an API key or webhook secret, or print one in logs or test output.
- Send real email from tests: use a test key, or the SES simulator address the
  user gives you.
- Send to people who did not ask for mail, or loop over a list instead of using
  a broadcast.
