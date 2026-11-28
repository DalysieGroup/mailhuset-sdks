# mailhuset

Official Node client and command-line tool for the [Mailhuset](https://mailhuset.com) email API.

## Install

```bash
npm install mailhuset
```

## Send an email

```js
import { Mailhuset } from "mailhuset";

const mh = new Mailhuset(process.env.MAILHUSET_API_KEY);

await mh.emails.send({
  from: "you@yourdomain.com",
  to: "user@example.com",
  subject: "Verify your email",
  html: "<p>Welcome 👋</p>",
});
```

`send` returns `{ id, status }`. You can also:

```js
const message = await mh.emails.get(id);
const { items } = await mh.emails.list({ limit: 20 });
```

Turn on open and click tracking for one message with
`tracking: { opens: true, clicks: true }`. Broadcasts track opens and clicks by default; transactional mail is not tracked
unless you ask. Opens are a rough guide (Apple Mail preloads images), and click
tracking rewrites links, so leave it off for password resets and one-time links.

Inspect a draft before sending it (spam signals, links, images, accessibility),
check addresses, and report events that start automations:

```js
const { score, rating, findings } = await mh.content.check({ subject, html, text });
const { verdict, suggestion } = await mh.addresses.validate("kari@gmial.com");
await mh.events.send({ name: "user.signed_up", email: "kari@example.no" });
```

Any non-2xx response throws a `MailhusetError` with `.status` and `.code`.

Requires Node 18 or newer (for the global `fetch`). Point it at another host with
`new Mailhuset(key, { baseUrl: "https://api.mailhuset.com/v1" })`.

## Command line

The package includes a `mailhuset` command, for scripts, CI and coding agents.

```bash
npx mailhuset login                      # paste a key once; or set MAILHUSET_API_KEY
npx mailhuset check --subject "Welcome" --html-file welcome.html --text-file welcome.txt
npx mailhuset send --from "Acme <hi@acme.no>" --to kari@example.no --subject "Welcome" --html-file welcome.html --check
npx mailhuset messages list --status bounced
npx mailhuset messages get <id>
npx mailhuset domains get acme.no
npx mailhuset validate kari@gmial.com
npx mailhuset event user.signed_up --email kari@example.no --data '{"plan":"pro"}'
```

`--json` prints the raw API answer. `send --check` runs the pre-send check
first and stops when it finds the draft poor. Exit codes: 0 done, 1 the API
refused (or the check found the draft poor), 2 wrong usage. `mailhuset --help`
lists everything.

`login` saves the key in your user profile (`~/.config/mailhuset/config.json`,
or `%APPDATA%\mailhuset\config.json` on Windows). In CI, use the
`MAILHUSET_API_KEY` variable instead, ideally with a send-only or test key.
