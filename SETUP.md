# Movie League — Setup

Everything you need to create, in order. Each step says exactly which file and which
variable name a secret goes into.

**Never paste a key into a chat message.** Put it in the file named here. If a key is ever
exposed, rotate it in the provider's dashboard rather than trying to scrub it.

Steps 1–4 get the project running locally, but **sign-in needs step 6**: before custom SMTP,
Supabase's built-in sender only delivers to members of your own Supabase organisation, at 2
emails/hour. So you can sign in as *yourself* after step 3, and nobody else can sign in at all
until Resend is configured. If you want to build milestone M1 before buying a domain, use
Resend's test sender (step 6, "Resend now, domain later") — it reaches your own address only,
which is enough to develop against.

Steps 5–8 are needed before anyone else can use the app.

---

## Secrets live in two files

| File | Committed? | Purpose |
|---|---|---|
| `apps/web/.env.local` | **No** — gitignored | Your real keys |
| `apps/web/.env.example` | Yes | Variable names only, empty values |

`.gitignore` will contain `.env*.local` from M0 onward. Verify with `git check-ignore -v apps/web/.env.local` before your first commit.

---

## 1. Local tools

- **Node 22 LTS or newer** (24 LTS recommended). Check: `node --version`
- **pnpm**: `corepack enable && corepack prepare pnpm@latest --activate`. Check: `pnpm --version`
  - If that fails with `Cannot find module .../bin/pnpm.cjs`, your corepack is too old:
    the one bundled with Node 22 (0.34.0) looks for `bin/pnpm.cjs`, which pnpm 12 renamed
    to `bin/pnpm.mjs`. Fix with `npm install -g corepack@latest`, then
    `rm -rf ~/.cache/node/corepack/v1/pnpm` and run the activate again.
- **git**: `git --version`
- **`gh` CLI**: `brew install gh && gh auth login`
- **A browser for the end-to-end suite**, once: `pnpm e2e:install`. Downloads Chromium
  (~100 MB) into a cache outside the repo.

Nothing to configure, nothing secret.

**Nothing else is needed to run the tests — in particular, no Docker and no PostgreSQL.**
`pnpm test` runs the unit and API suites on PGlite, in process. `pnpm e2e` builds the app
and plays whole seasons against a real PostgreSQL 17 that `embedded-postgres` starts out of
`node_modules` and deletes afterwards, with fixtures standing in for Supabase auth, TMDB and
Resend. It needs no account, no key and no network.

If `pnpm e2e` refuses to start saying a port is in use, something is still holding 3300–3304
— usually a suite killed partway through. Stop it, or run with `E2E_PORT_BASE` set to a free
block of five.

---

## 2. GitHub

1. Create an account at <https://github.com> if you don't have one.
2. Create a **private** repository named `movie-league`. Don't initialise it with any files —
   the M0 milestone creates them.
3. Authenticate locally: install the `gh` CLI (`brew install gh`) and run `gh auth login`.

Nothing goes in an env file. GitHub Actions will need secrets later, but only for deploy
previews, which Vercel handles itself.

---

## 3. Supabase

Database, auth, and the scheduler.

1. Sign up at <https://supabase.com> and create an organisation.
2. Create a project named `movie-league`.
   - Pick the region closest to you.
   - **Save the database password it generates** — it's shown once and you need it for
     migrations. Put it straight into your password manager.
3. From **Project Settings → API Keys**, copy into `apps/web/.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
```

**The key names changed.** Supabase is retiring `anon` and `service_role` in favour of
`sb_publishable_…` and `sb_secret_…`. Most tutorials still say
`NEXT_PUBLIC_SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`; the dashboard now issues the
new pair. The variable names above are ours, so pick either key style the project offers and
put it in the matching variable — publishable keys are browser-safe, secret keys are not.

`SUPABASE_SECRET_KEY` is **not needed until a milestone actually uses the Supabase admin
API.** M1 doesn't: data access goes through Drizzle over Postgres, and the Supabase client is
used only for auth with the publishable key. Leave it empty if you don't have it yet.

4. From **Project Settings → Database → Connection string**, take **two** different strings.
   Replace `[YOUR-PASSWORD]` with the password from step 2 in each:

```
DATABASE_URL=
MIGRATION_DATABASE_URL=
```

| Variable | Which string | Why |
|---|---|---|
| `DATABASE_URL` | **Transaction pooler**, `aws-N-<region>.pooler.supabase.com:6543` | What the app uses at runtime. Vercel is serverless, so connections are many and short-lived, which is exactly what transaction mode is for. It is also why the app talks to it through **node-postgres** rather than postgres-js — see below. |
| `MIGRATION_DATABASE_URL` | **Session pooler**, `aws-N-<region>.pooler.supabase.com:5432` | `drizzle-kit` needs a real session, which transaction mode can't give it. |

**Do not use the direct connection** (`db.<project-ref>.supabase.co:5432`), which the
dashboard still shows first. It is **IPv6-only** without the paid IPv4 add-on, so it works
from a home machine and fails from Vercel and GitHub Actions. Both pooler hostnames are IPv4
on every plan. Note the pooler username is `postgres.<project-ref>`, not `postgres`.

**The transaction pooler cannot take pipelined queries, and that dictates the driver.**
postgres-js — the obvious choice, and the one every Supabase example shows — writes
concurrent queries onto one connection before either has answered. Supavisor never answers
the second, nothing errors, and whatever was waiting waits forever. In production that was a
page that read the database from two `<Suspense>` boundaries: it hung until Vercel killed the
function at 300 seconds, with no error anywhere. The app uses **node-postgres**, which queues
per connection instead. DECISIONS.md § Things we got wrong has the measurements.

Nothing in `pnpm verify` or `pnpm e2e` can catch a regression here — they run on PGlite and
on a Postgres of their own, neither behind a pooler. **`pnpm check:pooler`** fires concurrent
queries at whatever `DATABASE_URL` names and reports what answers. Run it after changing the
driver, the pool size, or the connection string.

5. **Create the tables.** From the repo root, with `apps/web/.env.local` filled in:

```
pnpm db:migrate
```

It prints `Migrations applied.` The SQL it runs is `packages/db/migrations/`, generated
from `packages/db/src/schema.ts` by `pnpm db:generate` — never hand-edited. If the variable
is missing the command says which one by name rather than failing on a connection.

**Two things to know about the free plan:**

- The project **pauses after 7 days of inactivity.** A monthly-cadence app can easily go
  that quiet. The M9 scheduler tick runs every 5 minutes and keeps it awake — until M9 ships,
  just open the dashboard occasionally.
- `SUPABASE_SECRET_KEY` **bypasses all row-level security**, and so does the `postgres` role
  in both connection strings. Neither may ever appear in a `NEXT_PUBLIC_` variable, in client
  code, or in anything sent to the browser.

---

## 4. TMDB API key

You already have the account, so this is just the key.

1. Sign in at <https://www.themoviedb.org>.
2. **Settings → API → Create** (or **API Read Access Token** if you already have an app
   registered). For a personal project, choose **Developer** and describe the app honestly:
   a private film-ranking game for a small group of friends, non-commercial.
3. You'll be given both an **API Key (v3)** and an **API Read Access Token (v4)**. We use the
   v4 bearer token. Add to `apps/web/.env.local`:

```
TMDB_READ_ACCESS_TOKEN=
```

**Attribution is required.** Per TMDB's terms we must display *"This product uses the TMDB API
but is not endorsed or certified by TMDB."* with an approved TMDB logo, less prominent than
our own branding, in an About/Credits section — and refer to the service only as "TMDB" or
"The Movie Database". M5 and M11 cover this.

---

## 5. A domain

Needed because Resend can only send to arbitrary addresses from a verified domain, and
because the app wants a real URL.

1. Buy one from any registrar (Cloudflare and Namecheap are both fine, roughly $10–15/year).
2. Nothing goes in an env file yet.

If you want to defer this: Resend's test sender can only deliver to your own account email,
which is enough to build and test M1 but not enough to invite anyone.

**This project's domain is `movieleague.club`, registered at Cloudflare**, with DNS staying
at Cloudflare rather than moving to Vercel's nameservers — the mail records and the site
records then live in one place, and nothing has to be copied across during a migration.

Two Cloudflare settings decide whether any of the rest of this file works:

- **Every record pointing at Vercel stays "DNS only" (grey cloud).** Vercel issues and
  renews the certificate itself, which it does over `/.well-known/acme-challenge`; proxying
  the record puts Cloudflare's certificate in front of that. If you do want the orange
  cloud, SSL/TLS must be **Full (Strict)** — **never Flexible**, which loops against
  Vercel's own HTTPS redirect — and the ACME challenge path must be exempt from caching and
  WAF rules, or renewals fail silently and the site breaks months later.
- **The DKIM record must be "DNS only" too.** Cloudflare answers a proxied attempt with
  error 1004.

**Cloudflare Email Routing publishes its own MX records on the apex.** It is off unless you
turn it on; if you ever turn it on, it does not conflict with step 6 — Resend's MX record
goes on `send`, not the apex — but anything that adds an apex MX will.

---

## 6. Resend

Sends both the sign-in codes and the league notifications. Free tier is 3,000 emails/month
and 100/day — roughly a hundred times what a 5-person league uses.

1. Sign up at <https://resend.com>.
2. **Domains → Add Domain**, enter the domain from step 5, and add the DNS records it shows
   you (SPF, DKIM, and a DMARC record) at your registrar. Wait for it to verify.

   **We verified the apex, `movieleague.club`**, so the address matches the site exactly.
   Resend's own guidance prefers a subdomain, which segments sending reputation — worth
   taking for bulk mail, not for a handful of transactional emails a month to people who
   asked for them. Four records in Cloudflare, all **DNS only**, and note that the MX and
   SPF ones go on `send` even when the sender is the apex, because that subdomain is the
   bounce return path rather than the From address:

   | Type | Name | Value |
   |---|---|---|
   | `MX` | `send` | `feedback-smtp.<region>.amazonses.com`, priority 10 |
   | `TXT` | `send` | `v=spf1 include:amazonses.com ~all` |
   | `TXT` | `resend._domainkey` | the DKIM key Resend shows |
   | `TXT` | `_dmarc` | `v=DMARC1; p=none;` |

   Copy every value from the Resend dashboard rather than from this table — the region in
   the MX host and the whole DKIM key are specific to your account.

3. **API Keys → Create**, with send-only permission. Add to `apps/web/.env.local`:

```
RESEND_API_KEY=
EMAIL_FROM="Movie League <league@movieleague.club>"
```

**`EMAIL_FROM` must be on a domain verified in Resend, or `onboarding@resend.dev`.** Not your
own mailbox: a `@gmail.com` sender is refused with `403 The gmail.com domain is not verified`,
because nobody can verify gmail.com. The M9 live run hit exactly this. Until you have a
domain, use:

```
EMAIL_FROM="Movie League <onboarding@resend.dev>"
```

which Resend accepts from any account and delivers **only to your own account address** — fine
for proving the pipeline, useless for a real league.

**Give the sending key the `sending_access` permission only.** It is the one the server holds,
and sending is all it needs. Note the consequence for debugging: a restricted key answers
`401 restricted_api_key` to `GET /domains`, so check verification in the dashboard rather than
over the API.

4. **Point Supabase auth at Resend.** This is not optional. Supabase has **two different
   email limits**, and both matter:
   - *Before* custom SMTP: the built-in sender delivers **only to members of your Supabase
     organisation**, capped at **2 emails/hour**. Sign-in codes will not reach your friends
     at all.
   - *After* custom SMTP: Supabase applies its own rate limit on top of Resend, defaulting to
     **30 emails/hour**. That's a safety value for a new sending domain, not a Resend limit.

   So:
   - In Resend, go to **Domains → your domain → SMTP** and copy the credentials.
   - In Supabase, go to **Authentication → Emails → SMTP Settings**, enable custom SMTP, and
     enter them. This removes the 2/hour org-only restriction.
   - **That form has its own sender address, and it is not `EMAIL_FROM`.** Supabase sends
     the sign-in codes; the app sends everything else. Set it to the same verified sender
     (`league@movieleague.club`) or Resend refuses the auth mail alone, which reads as
     "sign-in is broken but notifications work".
   - Then **Authentication → Rate Limits** and raise the hourly email limit from its 30
     default to something comfortable (100 is plenty for a few leagues).
   - Finally **Authentication → Emails → Templates**, and change **both** the **Magic
     Link** and the **Confirm sign up** templates to show `{{ .Token }}` (the 6-digit
     code) rather than the link. Both, not just Magic Link: `signInWithOtp` on an address
     that has never signed in also *creates* the account, so a first-ever sign-in gets the
     **Confirm sign up** email. Edit only Magic Link and every member's first sign-in
     arrives as a link they cannot use.

**Check the sign-in code length.** **Authentication → Providers → Email → Email OTP
Length** is anywhere from 6 to 10 digits. SPEC.md says 6, so set it to 6 — but the app
accepts the whole range, because a dashboard value the code cannot see must not be able to
make sign-in impossible. An 8-digit project with a 6-digit input is unusable and looks
like a wrong code rather than a wrong setting.

**Check the SMTP host character by character.** A typo there fails as a generic
`500 Error sending confirmation email` from the API, with the real cause -- `dial tcp:
lookup stmp.resend.com: no such host` -- visible only in **Logs → Auth**. Not the API
Edge log, which shows the 500 and nothing else.

---

## 7. Vercel

1. Sign up at <https://vercel.com> with your GitHub account.
2. **Add New → Project**, import `movie-league`. Set the root directory to `apps/web`.
3. First add these last two variables to `apps/web/.env.local`, so local and deployed
   environments match:

```
NEXT_PUBLIC_SITE_URL=http://localhost:3000
CRON_SECRET=
```

Generate `CRON_SECRET` with `openssl rand -hex 32`. It's the bearer token protecting
`/api/internal/tick`.

4. Under **Settings → Environment Variables**, add all ten variables from
   `apps/web/.env.local` — with one change: set `NEXT_PUBLIC_SITE_URL` to your deployment URL
   (`https://<project>.vercel.app` until you have a domain) rather than the localhost value.
   Everything else is identical.

   **All ten, and check the environment each one is enabled for.** A variable added to
   Preview but not Production is the single most likely way for a feature to work on your
   machine and fail for everybody else. Beta lost an evening to exactly this with
   `TMDB_READ_ACCESS_TOKEN`: film search answered `503 Film search is unavailable right now.
   Try again in a minute.` for every query, which is the sentence this app says when **TMDB**
   is down, because the missing-variable error was being caught by the handler for a failed
   network call. That is fixed — a missing key is now a 500 and the real reason is written to
   the function logs — but the quickest check is still to open **Vercel → Logs**, search for
   `tmdb:`, and redeploy after adding anything: environment variables are read by the running
   function, and a variable added without a redeploy reaches nothing already deployed.

   **Once the domain in step 5 resolves, `NEXT_PUBLIC_SITE_URL` becomes
   `https://movieleague.club`** — no trailing slash. It is read at *build* time as well as
   run time, so changing it needs a redeploy before any email or OG card picks it up.
   Set it for Production only; leave Preview on the Vercel URL, or a preview build mails
   people links into production.

5. Under **Settings → Domains**, add `movieleague.club`. Vercel will offer to add `www`
   too; take it, and leave it redirecting to the apex. Then in Cloudflare, add exactly what
   the Vercel dashboard shows — an `A` record on the apex and a `CNAME` on `www`, both
   **DNS only** per step 5 of this file. Copy the values from the dashboard: the apex `A`
   has been `76.76.21.21` for years, but newer projects get a per-project CNAME host like
   `d1d4fc829fe7bc7c.vercel-dns-017.com`, and a stale value from a blog post fails as an
   "invalid configuration" with no further explanation.

   Delete any placeholder records Cloudflare created for a parked domain first; a leftover
   apex `A` or `AAAA` is the usual cause of that same error.

6. Under **Settings → Deployment Protection**, turn **Vercel Authentication off for
   production**. It is on by default, and what it protects is the whole site: every visitor
   is sent to Vercel's own SSO before a byte of the app is served. Nobody without a Vercel
   account on this project can sign in, join a league, or open an invite link while it is
   on — and an audit tool pointed at the URL is auditing Vercel's login page, not ours.
   Leave it **on for previews**, which is what it is actually for.

   The app's own guard is unaffected: every page redirects to `/sign-in`, every API route
   checks league membership, and `/api/internal/tick` has its own bearer token.

   Note that Vercel adds `x-robots-tag: noindex` to preview deployments at the edge. That
   overrides `/about`'s `index, follow`, so the SEO half of a Lighthouse run against a
   preview URL means nothing; run it against production.

**Stay on the Hobby plan.** Note that Hobby caps cron jobs at once per day with
hour-granularity timing, which is why the scheduler lives in Supabase instead — see step 8.

---

## 8. Supabase Cron

1. In Supabase, **Integrations → Cron → Enable**.
2. Create a job named `movie-league-tick`, schedule `*/5 * * * *`, making an HTTP POST to
   `https://movieleague.club/api/internal/tick` with header
   `Authorization: Bearer <your CRON_SECRET>`.
3. Confirm runs appear in the job's history.

This also generates enough database activity to stop the free project pausing.

**Check a run's response body, not just that it ran.** The tick answers with a JSON report —
`{"leagues":1,"sent":3,"skipped":0,"deferred":0,"failed":0,"errors":[]}`. `skipped` is the
normal answer once the first run has been and gone: it counts notifications somebody already
claimed. The two worth watching are `failed` and `errors`. `failed` is usually an address
Resend refused or a member with no address at all, neither of which is retried — but it also
counts an email whose copy could not be rendered, which *is* retried every tick until the bug
behind it is fixed, so a `failed` that never goes away is a bug rather than a bad address.
`errors` names any league whose resolution threw.

**The tick is safe to call by hand**, from a terminal, as often as you like:

```
curl -X POST https://movieleague.club/api/internal/tick \
  -H "Authorization: Bearer $CRON_SECRET"
```

Nothing it does happens twice. A notification is claimed by a unique constraint before it is
sent, finalising a finalised round is a no-op, and the deadline write only fires when the
derived deadline is later than the stored one.

**If mail is not arriving**, check in this order: the job's run history for a non-200; the
response body's `failed` and `errors`; the **Vercel function logs**, where the notifier writes
`resend: <status> <Resend's own message>` for every refusal — that line is what names an
unverified sender or a bad address; then **Resend → Logs**, which shows every message the API
accepted and what happened to it afterwards. A message that reached Resend and bounced is
a DNS or reputation problem, not an application one.

**Why the deadlines still work if this job never runs at all.** Phase, deadlines and scores
are derived from timestamps, and finalisation happens on the first request that needs
results. An outage here delays email and nothing else — see DECISIONS.md. The one thing it
does cost is the keep-alive, so a long outage plus a quiet week can still let the free project
pause.

---

## Final checklist

`apps/web/.env.local` should contain exactly these ten variables — the same list as the
committed `apps/web/.env.example`:

```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=
SUPABASE_SECRET_KEY=
DATABASE_URL=
MIGRATION_DATABASE_URL=
TMDB_READ_ACCESS_TOKEN=
RESEND_API_KEY=
EMAIL_FROM=
NEXT_PUBLIC_SITE_URL=
CRON_SECRET=
```

Only the three `NEXT_PUBLIC_` ones are safe to expose to a browser. If you ever find one of
the other seven in client code, treat it as a leaked credential and rotate it.

**M9 needs all ten.** `RESEND_API_KEY` and `EMAIL_FROM` are read by the notifier,
`CRON_SECRET` by the tick route, and `NEXT_PUBLIC_SITE_URL` by every link in every email —
set it to the deployed URL on Vercel, or members get links to `localhost`.

**M1 needs only four of them**: `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `DATABASE_URL`, `MIGRATION_DATABASE_URL`, plus
`NEXT_PUBLIC_SITE_URL` for the deployed build. The rest arrive with the milestones that use
them.

Run `git check-ignore -v apps/web/.env.local` and confirm it reports a match before your
first commit.

**The end-to-end suite needs none of them.** It supplies its own values for all ten and
Next prefers an already-set variable over `.env.local`, so `pnpm e2e` neither reads your
real credentials nor touches your Supabase project. Two further variables exist only for it
and are never set in a deployment: `TMDB_API_BASE` and `RESEND_API_BASE` default to the real
hosts, and `E2E_CLOCK_FILE` tells the server to read the time from a file.
