# Feedback forms: Cloudflare setup

The site's `/uninstalled` and `/report` forms post to `functions/api/send.js`, a Cloudflare Pages
Function. It stores answers in Workers KV and checks Cloudflare Turnstile. Until the steps below
are done the endpoint answers `503 not_configured`, and the forms show their error message: no
answer is ever faked as sent.

Everything here is on the Free plan and needs no payment method. Past a Free-plan quota, requests or
writes fail; nothing is billed. Do not switch the account to Workers Paid.

## 1. Check the Pages build settings

Workers & Pages → **anime4nerd** → Settings → Build:

- Root directory: empty (the repository root). Pages only finds `functions/` in the root directory.
- Build command: `node site/build.mjs`
- Build output directory: `site/public`

## 2. Create the Turnstile widget

Dashboard home → **Turnstile** → **Add widget**:

1. Widget name: `anime4nerd forms`.
2. Hostnames: add `anime4nerd.com` (the site; it also covers `www.anime4nerd.com`) and
   `anime4nerd.pages.dev` (preview deploys, `<hash>.anime4nerd.pages.dev`, are its subdomains,
   so they pass too); if a preview answers `403 not_verified`, add its hostname here.
3. Widget mode: **Managed**. The pages render it with `appearance: interaction-only`, which needs
   Managed mode: most visitors see nothing, and only a suspicious one gets a checkbox.
4. Create. Keep the page open: it shows the **Site key** and the **Secret key**.

## 3. Create the KV namespace

Storage & Databases → **KV** → **Create a namespace** → name `anime4nerd-feedback` → Add.

## 4. Add variables, secrets and the binding

Workers & Pages → **anime4nerd** → Settings. Do each of these for **Production**, and again for
**Preview** if preview deploys should work too:

1. Variables and Secrets → **Add**:
   - Type *Text*, name `TURNSTILE_SITEKEY`, value: the site key. The build writes it into the pages,
     and a Pages build without it fails on purpose.
   - Type *Secret*, name `TURNSTILE_SECRET`, value: the secret key.
   - Type *Secret*, name `IP_SALT`, value: a long random string, for example the output of
     `node -e "console.log(crypto.randomBytes(32).toString('hex'))"`.
2. Bindings → **Add** → **KV namespace** → variable name `FEEDBACK`, namespace `anime4nerd-feedback` → Save.

Then Deployments → latest deployment → **Retry deployment** (bindings and variables apply only to
new deployments).

## 5. Check it

Open https://anime4nerd.com/uninstalled, tick a reason, press send. It should show
"Thanks, that helps." and a key `uninstall:…` should appear under KV → `anime4nerd-feedback` →
KV Pairs.

Then open https://anime4nerd.com/report, describe a test problem, add three large
screenshots and send. Check that:

- the browser console shows no Content-Security-Policy errors (the live Turnstile key is the only
  part local tests cannot cover). Per Cloudflare's Turnstile CSP reference the form pages allow
  `script-src` and `frame-src https://challenges.cloudflare.com`; `connect-src` stays `'self'`
  because pre-clearance is off. Inline scripts are allowed only by their SHA-256 hash, so if anything
  ever rewrote the HTML in transit (Cloudflare features such as Rocket Loader or email obfuscation
  on a custom domain), the scripts would be blocked rather than run: the forms fail closed;
- Workers & Pages → **anime4nerd** → Functions → metrics show no errors and CPU time under 10 ms.

Delete the test keys from KV afterwards.

## Admin dashboard (/admin)

https://anime4nerd.com/admin shows every answer, the screenshots and charts, after a
password sign-in. `functions/admin/[[path]].js` serves it; the logic is in `admin/server.js`.

How it is protected:

- Without a valid session every `/admin/…` path answers a plain `404`, except `/admin` itself,
  which shows only the sign-in form. The dashboard page, its script and all data come from the
  function after sign-in, so nothing of them is a public file or visible in dev tools before then.
- Sign-in needs Turnstile (the same widget as the forms, action `admin-login`), then the password.
  Five wrong passwords from one visitor lock that visitor for 15 minutes; thirty from anyone in
  one UTC day lock every sign-in until the day ends (a session you already have keeps working).
  Each failure writes two KV keys, so failures use at most 60 of the 1,000 daily writes.
- Only a slow salted hash of the password (PBKDF2-SHA256, 30,000 rounds: about 4 ms, inside the
  Free plan's 10 ms CPU per request) is stored, as a secret.
  The session is a signed cookie: HttpOnly, Secure, SameSite=Strict, 12 hours. Changing the
  password ends every session.
- Each page has a strict Content-Security-Policy with a fresh nonce, no framing and `no-store`.
  Answers are shown as text, never as HTML; screenshots are served as `image/jpeg` with a sandbox
  policy.
- Without `ADMIN_PASSWORD_HASH` every admin path is `404`: it fails closed.

Set it up (you do this yourself; the password never leaves your machine):

1. Make the hash: `npm run admin:password`. Type a long password twice (nothing shows while
   typing; 16 characters minimum). Use a long random one from a password manager: the length is
   what stops guessing. It prints one line starting
   `pbkdf2-sha256$`.
2. Workers & Pages → **anime4nerd** → Settings → Variables and Secrets → **Add**: type *Secret*,
   name `ADMIN_PASSWORD_HASH`, value: that line. Production only is enough.
3. Deployments → latest deployment → **Retry deployment**.

To change the password, repeat all three steps. To turn the dashboard off, delete the secret and
redeploy.

Optional, stronger: Zero Trust → Access → Applications → add a *Self-hosted* application for
`anime4nerd.com/admin*` with a policy allowing only your email (one-time code by email). Then
Cloudflare asks for that code before the sign-in page even loads. It is free for up to 50 users.

Limits, said plainly:

- The lock counters live in KV, which is eventually consistent: many parallel attempts, or attempts
  from far-apart Cloudflare locations, can get a few more tries than five before the lock shows.
  Each try still needs its own Turnstile pass, so the long password is the real protection.
- Someone who passes Turnstile thirty times can lock sign-in for the rest of the UTC day. Your open
  session keeps working; Cloudflare Access (above) removes this by stopping them before the form.
- Sign out clears the cookie in that browser. To end every session everywhere (for example after a
  lost laptop), set a new password; the old cookies stop working at once.
- Anyone who can read the `ADMIN_PASSWORD_HASH` secret could sign sessions, so treat it like the
  password itself.

KV use: opening the dashboard lists the answer keys (one list call per 1,000 answers) and reads three
counters; opening an answer reads its full note; Mark done writes one key; Delete removes up to five.
New answers carry a short summary as key metadata (kind, reasons, version, browser, screenshot
count and the first 100 characters of the note), so the list and charts need no per-answer reads.
Answers stored before that are read one by one, up to 300 per load.

## Reading answers

`npm run feedback` prints every answer in the terminal, newest first, with the screenshot keys
for each. It reads KV through Wrangler, so log Wrangler in once (`npx wrangler login`) with the
Cloudflare account that hosts the site; check which one with `npx wrangler whoami`. The script
strips escape sequences and invisible characters from every value before printing it, so a
note cannot recolour or rewrite the terminal.

- Answers: keys `uninstall:<time>-<id>` and `report:<time>-<id>`, each a JSON value with
  `kind`, `reasons`, `note`, `v`, `b` and `type` (report only: `bug` or `idea`), `at` (cut to the minute), `shots` (count) and,
  when the daily screenshot ceiling dropped some, `shotsDropped`. Treat every value as
  untrusted text: never paste it into HTML or run it.
- Screenshots: keys `shot:<same time-id>:1` to `:3`, raw JPEG bytes, deleted automatically after
  60 days (text answers stay until you delete them). The server accepts only the headers a browser
  canvas writes (JFIF, ICC profile, tables, frame); EXIF, XMP and comment segments are refused.
  The compressed image data itself is not decoded, so open screenshots in an up-to-date image
  viewer, never in a browser tab or tool that might treat them as anything else. The dashboard cannot show
  images; save one with
  `npx wrangler kv key get "shot:<time-id>:1" --namespace-id <namespace id> --remote > shot.jpg`.
- Counters: keys `rl:<day>:…` expire by themselves after two days.

## Limits

The tradeoff, said plainly: the daily totals protect the Free-plan quotas, so someone who gets
past Turnstile from many IP addresses can use up a day's total for one form, and genuine answers
are then refused (with a clear message) until the next UTC day. Nothing is billed and nothing
already stored is lost. KV counters are read, then written, so parallel requests can overshoot a
cap slightly; if that ever reaches a Free-plan KV quota, the function answers 503 "unavailable"
rather than failing. Every refused request logs one line with its code only (no body, IP or
headers), visible under Workers & Pages → anime4nerd → Functions → logs.


- 5 answers and 3 screenshots per visitor per UTC day, counted under a daily-rotating salted
  SHA-256 of the IP (IPv6: of its /64 network). A request without Cloudflare's CF-Connecting-IP
  header is refused. 60 uninstall answers, 60 reports and 30 screenshots per day in total, each
  form counted separately so a flood of one leaves the other working; past a screenshot
  ceiling the text is still stored. KV counters are eventually consistent, so a burst of parallel
  requests can exceed them slightly; every request still needs its own Turnstile token, and the
  daily totals bound the damage.
- Body at most 1.05 MB; up to 3 JPEG screenshots of at most 260 KB each (the page re-encodes to
  at most 250 KB). A maximum-size report takes about 5 ms in local tests, under the 10 ms CPU limit.
- Free-plan quotas that apply: Functions 100,000 requests/day and 10 ms CPU per request, KV 1,000
  writes/day and 1 GB stored. One answer uses 3 writes, plus 1 per screenshot and 2 more when it
  has screenshots, so the daily ceilings stay under about 450 writes; 30 screenshots a day kept 60
  days stay under about 470 MB. Screenshots are decoded only after Turnstile, so the CPU cost of a
  large report is paid only for verified visitors; check CPU time after deploy (step 5).
- A Cloudflare WAF rate-limiting rule needs a zone on the account: on the `anime4nerd.com` zone,
  add one rule on `/api/*` under Security → WAF → Rate limiting rules (`pages.dev` is
  Cloudflare's zone, but `functions/_middleware.js` sends its page visits to `anime4nerd.com`).

## Local testing

Build the site, then run Wrangler with Turnstile's always-pass test secret and a local KV:

```
node site/build.mjs
npx wrangler@4.155.0 pages dev site/public --port 8788 --kv FEEDBACK --binding TURNSTILE_SECRET=1x0000000000000000000000000000000AA --binding IP_SALT=local-test-salt --binding ALLOW_TEST_TURNSTILE=1
```

- `node --test test/send-api.mjs` and `npm run test:admin`: unit tests of the functions (no server
  needed).
- To try `/admin` locally, add `--binding ADMIN_PASSWORD_HASH=<hash of a test password>` (from
  `npm run admin:password`) and `--binding TURNSTILE_SITEKEY=1x00000000000000000000AA` to the
  command above, then open http://localhost:8788/admin.
- `node test/send-dev.mjs http://localhost:8788`: abuse checks against the running dev server
  (uses up the local daily cap).
