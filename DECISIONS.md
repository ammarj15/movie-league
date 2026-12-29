# Movie League — Decisions

Every significant choice, what else was on the table, and what it costs. Append as we go;
don't rewrite history. Mistakes get their own section at the bottom — they're the most
useful part of this file.

---

## Product

### Invite links, not a friend graph
**Chosen:** A league has an invite link and a short code. No friendship concept exists.
**Alternatives:** Email invites; both; a full friend graph with requests and acceptance.
**Why:** A 3–5 person league is people who already know each other. A friend graph needs
request states, a discovery mechanism, privacy rules and UI — all to solve a problem a
shared link solves. Links also become mobile deep links for free.
**Cost:** Anyone holding the link can join until the league is full. Mitigated by code
rotation and the member cap.

### Commissioner model, not rotating prompts
**Chosen:** The creator is commissioner and owns prompts, deadlines, and season shape.
**Alternatives:** Narrow owner powers with everything rule-driven; members taking turns to
pick prompts, with the league voting on extra rounds; a fully flat league.
**Why:** The user asked for Music League's model, which people already understand. Rotating
prompts would need a rotation order, a "your turn" notification path, and a handling rule for
the person who doesn't pick in time.
**Cost:** A competitor holds the whistle. Bounded by the restrictions below.

### What the commissioner cannot do
**Chosen:** No changing a prompt for a round that has opened; no changing scoring; no voting
for others; no seeing votes or submitters before voting closes.
**Why:** These are the powers that would let a competitor alter a contest already in progress.
Keeping scoring a pure function of locked config and recorded results also keeps it testable.
**What they CAN still do, acknowledged as a trust assumption:** extend a *live* voting
deadline while competing in that round. If they know a friend hasn't voted yet, extending buys
that vote. This is the same good-faith assumption as season length below, and it is deliberate
— a hard rule would also block the legitimate "two people are travelling, give it a weekend"
case. Extensions are visible to the whole league, which is the only check on it.

### The commissioner is trusted on season length
**Chosen:** The commissioner may add rounds mid-season and end a season early. The only
mechanical limit is the hard cap of 8 counting rounds; the *timing* of either decision is
unguarded.
**Why:** The simulation found that a commissioner who ends the season when they're ahead and
extends it when they're behind wins **33.1%** of seasons versus **25.8%** playing straight —
worth about 7 percentage points. (That 25.8% baseline is a 4-player, *4*-round season with
imperfect participation; the 29.4% quoted elsewhere is a 4-player, *6*-round season with full
participation. Different simulations, not a contradiction.) The user's call was that this is a real friend group, the
power is needed for real-life scheduling, and good faith can be assumed.
**Cost:** Accepted and documented rather than defended against. If a league ever abuses it,
the fix is to lock season length at round 1.

### Only the commissioner ends a membership
**Chosen:** The commissioner may kick any other member. Ordinary members have **no** way to
leave of their own accord. The commissioner may leave, but only by naming a successor first.
**Alternatives:** SPEC.md as originally written — a `DELETE /members/me` any member could
call, alongside commissioner removal.
**Why:** The user's call, and it suits the shape of the thing. A 3–5 person league is a group
chat with scoring; somebody quietly deleting themselves at 2am is a social event, not a
settings change, and the person who should action it is the one who organised the league.
It also removes a whole class of state: with one actor able to shrink the roster, "who can
make this league drop below 3 members" has a one-word answer.
**Cost:** A member who wants out of a league whose commissioner has gone quiet is stuck until
the commissioner returns. Acceptable at this size — they can simply not submit, which the
scoring already handles — but it would not be at ten times the scale.

### A commissioner leaving must name their successor
**Chosen:** `DELETE /api/leagues/:id/members/me` requires a `successorId` whenever anyone else
remains, and the UI prompts for one. A commissioner alone in their league takes it with them
and the league is deleted.
**Alternatives:** SPEC.md's original rule — ownership auto-transfers to the earliest-joined
remaining member. Or a nomination the successor has to accept.
**Why:** Automatic transfer hands a job to someone who never agreed to it, and picks them by
an implementation detail (`joined_at`) that no member can see. Requiring a choice makes the
hand-over a deliberate act by the only person who knows who should take it on. Acceptance
flows were considered and rejected: they need a pending state, an expiry, and a rule for a
nominee who never answers — a lot of machinery for five people who are already talking to
each other.
**Consequence worth stating:** `canCommissionerLeave` can never return a state where members
remain and nobody owns the league, and there is a test asserting exactly that rather than
leaving it implied by the branches.
**Cost:** A commissioner can nominate someone who does not want the role. In a group this
size that is a conversation, not a bug.

### Departure is not permanent
**Chosen:** A departed member who is given a current invite code rejoins like anyone else,
subject to the cap and the roster lock. Their row is reactivated, with `role` reset to
`member` and `joined_at` reset to the moment they returned.
**Alternatives:** SPEC.md as originally written — "cannot appear in any future season", i.e.
being kicked is a permanent ban from that league.
**Why:** The user's call, and the gate is already in the right place: you need a *current*
code, which the commissioner controls and can rotate, and a free seat. A permanent ban adds
nothing on top of those two and turns a misclick on Remove into something only a database
edit can undo.
**Why the two resets:** `role` because a returning member must not be handed back a
commissioner role they held before they left. `joined_at` because it orders the roster, and
someone who left months ago should not reappear at the top of it — nothing historical is
attributed by it, since `round_results` is keyed on `user_id`.
**Cost:** SPEC.md's data model had to be amended rather than implemented. The row is reused
rather than replaced, so there is exactly one membership row per (league, person) ever, and
"when did they join" means "when did they most recently join".

### Capacity is a database trigger, not a check in the route
**Chosen:** Migration 0002 adds an `AFTER INSERT OR UPDATE OF status` trigger that takes
`FOR UPDATE` on the league row and rejects a roster above `max_members`.
**Alternatives:** Count members in the join route and refuse. A CHECK constraint.
**Why:** The route version is a time-of-check-to-time-of-use race: two people redeeming the
last seat both read "4 of 5" and both insert. The count and the write have to be one
serialised operation, which means a lock, which means the database. A CHECK cannot express
it — a CHECK sees one row, and capacity is a property of the set.
**Why AFTER, and why `UPDATE OF status`:** AFTER means the row being judged is already in the
count, so the condition reads "more than max_members active members exist" with no
off-by-one. `UPDATE OF status` matters as much as INSERT, because a returning member is
reactivated with an UPDATE — a trigger on INSERT alone could be walked around by anyone who
had once left, which is the case the test pins.
**Measured:** proven on PGlite and again against the live Supabase project, where a sixth
member got `league_members_capacity: league fab432e1… is full at 5 of 5 members`.
**Cost:** A second hand-written migration drizzle-kit cannot regenerate, same caveat as 0001.
The route still checks the count first, so the usual refusal is a clean 409 rather than a
caught constraint violation — but it catches the violation too, and answers identically.

### A member who is not the commissioner gets 403, not 404
**Chosen:** Non-members get 404 everywhere, as SPEC rule 1 requires. A member who is not the
commissioner gets 403 for a commissioner-only action.
**Alternatives:** 404 for both, on the grounds that it leaks strictly less.
**Why:** SPEC rule 1 exists to stop a league's *existence* being confirmed to outsiders. A
member is not an outsider — they are looking at the roster as the response is written. A 404
there would be a fiction that protects nothing and makes the UI unable to tell "you may not"
from "it is gone".
**Cost:** Two refusal shapes to keep straight. Mitigated by `resolveRoster`, which resolves
membership once and hands every route the same answer, so the 404 case cannot be forgotten.

### A wrong-shaped invite code gets 404, not 400
**Chosen:** `POST /api/leagues/join` answers 404 both for a code that fails validation and
for a well-formed code no league holds. `/join/<code>` renders the same page for both.
**Why:** The pair is an oracle. Answering 400 for `ABC!34` and 404 for `ABC234` tells someone
working through guesses which of them were worth making, which is most of the value of
guessing at a 32^6 space.
**Cost:** Someone who genuinely fat-fingers a code is told "that invite did not work" rather
than "codes are six characters". The entry form mitigates it by disabling Continue until the
normalised code is the right length, so the common mistake is caught before it is sent.

### Roster locks at round 1
**Chosen:** No joins, no leaves, no removals mid-season.
**Alternatives:** Mid-season joins with zeroes behind them; joins that play but sit outside
the season standings; average-points-per-round scoring to make latecomers comparable.
**Why:** Simplest to reason about and strongest season integrity. Every alternative
introduces a second class of member or breaks "highest total wins".
**Cost:** A league that loses someone mid-season plays short. Mitigated by the commissioner's
power to end a season early.

### Submissions: hard blocks and a soft warning
**Chosen:** Exact duplicates blocked in-round (naming the film). Films used in any earlier
round of the league blocked. Click-through warning on shared director, top-billed actor, or
TMDB collection.
**Alternatives:** Allowing duplicates and merging them into one ballot entry; allowing them
outright; a generic "unavailable" message; a wider or narrower overlap net.
**Why:** Instant feedback at the only moment the user can act. Merging duplicates would add
shared-entry scoring, split round wins, and an ambiguous skip penalty for a rare case.
**Cost:** Blocking leaks which films are in the round — you can probe titles and learn what,
never who. The overlap warning leaks more, by confirming a whole director or actor at once.
Phrasing can't soften this: you already know your own pick's director, so any warning
identifies them. Naming them costs nothing extra, so the copy names them.

### Reactions are required, but collected during the watch window
**Chosen:** Marking a film watched requires one line. Collected any time across the three
weeks; prompted inline at voting for anything unmarked.
**Alternatives:** Optional reactions; one reaction per round rather than per film; a rating
or emoji instead of text.
**Why:** The scoring punishes non-voting with a 0, so friction in front of a ballot is a
direct scoring risk. Moving collection into the watch window means ballot night is pure
ranking, and people write when they have something to say.
**Cost:** Still a gate. Mitigated by autosave, a low minimum, and placeholder copy offering
an escape hatch: *"One line is plenty — even just 'watched'. If you haven't seen it, leave
this blank."* That copy also protects the integrity of the watched signal.

### Chained rounds, never overlapping
**Chosen:** Round N+1 opens when round N's voting closes.
**Alternatives:** Fixed calendar dates with overlap allowed (Music League's model); fixed
dates without overlap.
**Why:** Exactly one active round per league, always. One state machine, one "what do I do
next", no need to say which round a notification means.
**Cost:** Extensions drift the season off the calendar. Acceptable for a friend group.

---

## Scoring

### Rounds wait for 3 submissions rather than running thin
**Chosen:** Auto-extend repeatedly until 3 films exist. Commissioner may cancel; a 30-day
backstop expires the round (derived from the clock, not a stored cancellation).
**Alternatives:** Extend once then cancel; extend once then run with 2; let non-submitters
vote in a 2-film round.
**Why:** A 2-film round is mathematically degenerate. With submissions from A and B only,
non-submitters can't vote and neither A nor B may rank their own film, so each has exactly
one film to rank: first place is worth 1. The result is **always 1–1**, every time — no
winner, while consuming a month of the season.
**Cost:** Unbounded extension could freeze a chained season. Hence both escape hatches.

### Skip penalty is 2, not 1
**Chosen:** Skipping a film costs you 2 points from your own film's score.
**Why (corrected — the original reasoning was wrong, see "Things we got wrong"):** No penalty
value eliminates the margin anomaly. Penalty 2 *minimises* it. With the floor at 0 and
forfeiture cases excluded, penalty 1 fails **98.5%** (361,095 of 366,699) of 5-film decisions
*taken by a voter who had already ranked exactly one film* — the realistic "only got through
one of them" month at the maximum league size. Penalty 2 brings that to **4.1%** (14,940 of the
same 366,699) and leaves no non-forfeiture case at all in 3- and 4-film rounds.
**Cost:** Someone who honestly only got through two of four films loses 4 points instead of 2.

### The margin anomaly is accepted, not fixed
**What it is:** Measured as a margin against one specific rival, skipping sometimes beats
ranking — the rival loses more than you do. It occurs when the skipper is pinned at 0, where
ranking costs them nothing they haven't already lost.
**Why it can't be fixed:** The floor causes it, and the floor exists so a participant can't
finish below a no-show. Removing the penalty instead would make skipping free. Raising the
penalty trades one failure mode for another rather than helping uniformly: going 1 → 2 cuts
5-film violations (365,951 → 54,957) but multiplies 4-film ones (882 → 5,325), because a larger
penalty pins more voters to the floor, and a voter at the floor has nothing left to lose.
Penalty 3 is worse than 2 on both (measured at floor 1: 11,415 and 210,976).
**Why it doesn't matter:** every surviving violation has the skipper scoring **0**. They
cannot gain a point, only deny one, while losing ground to everyone else simultaneously. In a
4-player, 6-round season, always skipping the leader's film wins **13.3%** against **29.4%**
for honest ranking.

### The property search states its PRNG and seed, and lives in two tiers
**Chosen:** xoshiro128\*\* seeded through splitmix32, seed `0x5eed1eaf`, 2,000,000
configurations for 5-film rounds, with each ballot drawn by **rejection sampling** rather than
`% 65`. Exhaustive for 3- and 4-film rounds, where the whole space is 125 and 65,536.
**Alternatives:** `Math.random()`; an LCG; sampling without replacement; no sampled tier at all.
**Why:** SPEC.md demanded the sampled figures be regenerated "with a stated PRNG and seed" and
then stated neither, so its 5-film numbers could not be reproduced at all — the whole point of
the requirement was lost. `Math.random()` cannot be seeded in JavaScript and so can never be
pinned. An LCG is what produced the wrong numbers last time. xoshiro128\*\* passes BigCrush,
needs only 32-bit integer operations (so it is bit-exact in JavaScript, where a float-based
generator is not), and runs 2,000,000 configurations inside `pnpm verify`. Rejection sampling
matters because 2³² is not a multiple of 65: `% 65` would make the first 56 ballots very
slightly likelier, which is the exact class of bias being corrected.
**On the two tiers:** `pnpm verify` pins the *shipped* config — penalty 2, floor 0 — because
that is the only one a regression can break. `pnpm figures` regenerates the full table across
penalties 1–3 and floors 0–1, which justifies the choice rather than describing the system and
costs ~60s. Neither tier samples more thinly than the other.
**Cost:** `pnpm verify` goes from under a second to **~13s**, almost all of it the 2,000,000
5-film configurations. Measured and accepted rather than traded away: shrinking the sample to
keep the suite fast would make the figures in SPEC.md stop meaning anything.

### An all-zero season still crowns everyone, and SPEC.md does not cover it
**Chosen:** `seasonStandings` applies "champion is the highest season total" literally. If
every member finishes a season on 0, they all tie at rank 1 and all share the title.
**Alternatives:** no champion, mirroring the all-zero *round* rule; `abandoned` status.
**Why:** SPEC.md states the no-winner rule for a round and says nothing about a season, and
the season rule it does state carries no exception. Inventing one in `packages/core` would put
behaviour in the code that the specification does not describe, which is the thing this repo
is organised to prevent. The case needs a season in which *every* round was all-zero — six
consecutive repetitions of worked example F.
**Cost:** a technically absurd champion in a situation nobody will reach. Pinned by a test so
it is a decision on the record rather than an accident, and flagged for the user: if the
answer should be "no champion", SPEC.md needs the sentence first.

### 1-based scale kept (3,2,1 with skipped = 1)
**Chosen:** First place scores E (films you could rank), down to 1; a skipped film gets 1.
**Alternatives:** 0-based (2,1,0 with skipped = 0); 1-based awards with skipped = 0.
**Why:** The two scales are the **same system**: every film is evaluated by the same set of
voters, so 0-based subtracts an identical constant from everyone. Verified — **0 ordering
differences across 177,863 rounds** with the floor disabled. The only real difference is
where the floor bites, and 0-based bites far harder: **35.0% of player-rounds clamp to the
floor versus 4.7%** of participating player-rounds (the same denominator used throughout —
non-participants are forced to 0 by rule and are excluded), and a 3-film round tops out at 2
points where a single skip wipes you out.
Clamping a third of all scores to the same value destroys information.
**Cost:** "A skipped film gets 1 point" reads like a reward. It isn't — **1 is also what last
place gets**. The fix is wording, not maths: the UI frames it as "every film you could rank
gets at least 1 point from you; ranking lifts it above that minimum."

### Hidden submitters is a security property
**Chosen:** Submitter identity and reactions stay hidden until the round finalises, for
everyone including the commissioner.
**Why:** This started as a reveal-moment flourish and turned out to be load-bearing. A player
who can identify the leader's film and rank it last lifts their title chances from **29.4% to
36.1%**. Strategic down-ranking is unpreventable in any ranked-choice system *when voters know
whose entry is whose* — so not knowing is the entire defence.
**Cost:** In a 5-person league people may still guess from taste. Nothing can fix that.

### Minimum season is 4 rounds; drop-lowest is a setting, on by default
**Chosen:** Seasons are 4–8 rounds, default 6. Dropping each player's lowest round is a league
setting, on by default and labelled "(recommended)", applying at any planned season length
(the one exception is a season ended early below 3 counting rounds). **The
drop-lowest setting locks at round 1; the round count does not** — the commissioner may extend
up to the hard maximum of 8. Because exactly one round is ever dropped regardless of length,
extending can never retroactively change how earlier rounds were scored.
**Alternatives:** The original 3–8 with drop only at 5+; a 5-round minimum; always-on drop.
**Why:** Three-round seasons were savage. One zeroed round left a player with **4–9% of their
baseline title chance** — effectively eliminated by a single busy month. At 4+ rounds with the
drop applied that becomes **51–72%**.
**Cost:** A league can't commit to a three-month trial run.

### Floor is 0, not 1 — skipping can take you to zero
**Chosen:** Round score is `max(0, points − 2 × skips)`.
**Alternatives:** A floor of 1, as originally specified ("anyone who ranks at least one movie
finishes with at least 1 point"); no floor at all, allowing negative scores.
**Why:** The user's judgement was that if you scored poorly *and* skipped films, reaching 0 is
a fair outcome. It also measurably improves the scoring system: with the floor at 1, penalty 2
produced 1,620 margin anomalies in 4-film rounds and 36,094 in 5-film rounds — both figures
excluding forfeiture, the same population as the pair that follows; moving the floor
to 0 takes those to **0 and 14,940**. Fewer players pinned at the floor means fewer players with
nothing to lose.
**Cost:** A member who participated can now tie a no-show at 0, and a round where everyone
scores 0 has **no winner** at all. Both are accepted. Roughly 1 in 21 participating
player-rounds lands at 0.
**Rejected negatives:** allowing scores below 0 would let a participant finish *below* someone
who never showed up, which inverts the incentive to take part.

---

## Technical

### Email 6-digit code, not magic links or OAuth
**Chosen:** Supabase one-time numeric codes.
**Alternatives:** Magic links; Google OAuth; email and password.
**Why:** Identical on web and mobile — a typed code needs no deep links or universal-link
configuration, which is the main thing that breaks when a web auth flow moves to Expo. Magic
links also get silently consumed by corporate mail scanners that prefetch URLs. Google OAuth
would add a Cloud project and consent screen before anyone could log in at all.
**Cost:** One extra step at sign-in, for an action people take rarely.

### Resend, and Supabase custom SMTP is mandatory
**Chosen:** Resend free tier (3,000/month, 100/day), serving both auth and notifications.
**Why:** Supabase's built-in sender delivers **only to members of your Supabase organisation**
and is capped at 2 emails/hour, so sign-in codes wouldn't reach anyone. An email provider was
never optional.
**On self-hosting:** we do build our own `Notifier` — templates, scheduling, dedup, and the
"only email people who haven't submitted" logic are all ours. What can't be self-hosted is the
final SMTP hop: deliverability is an IP-reputation game, and Vercel is serverless so there's
nowhere to run a mail daemon anyway.

### Supabase Cron, not Vercel Cron
**Chosen:** `pg_cron` in Supabase calling `/api/internal/tick` every 5 minutes.
**Why:** **Vercel's Hobby plan caps cron at once per day** and only guarantees the job fires
somewhere within the scheduled hour — useless for deadline transitions. Supabase Cron runs at
any interval on the free plan and can make HTTP calls. It also generates enough database
activity to stop the free project pausing after 7 quiet days.
**Cost:** Scheduling lives in a different provider from the app. Mitigated by the next decision.

### Round phase is derived, not stored
**Chosen:** Phase is a pure function of `(prompt presence, deadlines, submissions ordered by
created_at, now)`. The scheduler only persists what is already derivable — it never decides.
**Why:** A missed or delayed scheduler run can then never corrupt state; it only delays an
email. It also makes the whole lifecycle testable with a fake clock and no infrastructure.
**Cost:** Phase is computed per request rather than read from a column. Negligible at this scale.

### `packages/core` is framework-free
**Chosen:** All league rules live in `packages/core` with no React, Next, or database imports,
and no direct clock access.
**Why:** It's the part that must be correct, so it's the part that must be trivially testable.
It's also what the Expo app will share.

### Repo is public, so `main` can actually be protected
**Chosen:** Public GitHub repo with a ruleset on `main`: PR required, no force-push, no
deletion, `verify` must pass. Owner cannot bypass.
**Alternatives:** Private repo with no enforcement; GitHub Pro at $4/month.
**Why:** Branch protection and rulesets are unavailable on free **private** repos — the API
returns `403 Upgrade to GitHub Pro or make this repository public`. Actions still *run* on a
free private repo, so CI would have been green or red as normal; what's missing is the
enforcement, and a protection rule nobody enforces is worse than none because it reads as a
guarantee. Going public also makes the project legible as interview material.
**Cost:** SPEC.md, DECISIONS.md and all code are world-readable. Checked before flipping: one
commit, five markdown files, zero credential patterns in history. The real guard is unchanged
— secrets live only in `apps/web/.env.local`, which `.gitignore` covers from M0 onward.

### Tailwind v4 for styling
**Chosen:** Tailwind v4 via `@tailwindcss/postcss`.
**Alternatives:** CSS Modules; plain CSS.
**Why:** Mobile-first at 375px is a hard requirement on every page, and M11 checks three
breakpoints across the whole app. Tailwind makes responsive variants cheap and keeps the
breakpoint set consistent, where hand-written media queries drift per component.
**Cost:** Class-heavy markup, and a build-step dependency in the styling path.

### TypeScript 6.0.3, not 7
**Chosen:** TypeScript 6.0.3, pinned exactly.
**Why:** TS 7 — the Go-native compiler — is `latest` on npm and much faster, but **both**
`typescript-eslint` and `eslint-config-next` declare `typescript: ">=4.8.4 <6.1.0"`. Linting
is part of `pnpm verify`, so running the type checker outside its linter's supported range
would mean either dropping type-aware lint or living on an unsupported combination.
**Cost:** Slower typechecks than TS 7 would give, on a codebase small enough not to notice.
**Revisit:** when typescript-eslint ships TS 7 support. The pin is exact so the bump is
deliberate rather than silent.

### ESLint 10, wired up without `eslint-config-next`
**Chosen:** ESLint 10 + `typescript-eslint` + `@next/eslint-plugin-next` +
`eslint-plugin-react-hooks`, composed by hand in `eslint.config.mjs`.
**Alternatives:** ESLint 9 with the full `eslint-config-next`.
**Why:** `eslint-config-next` transitively requires `eslint-plugin-react`, `jsx-a11y` and
`import`, none of which support ESLint 10 yet. Staying on ESLint 9 would have kept them — but
npm marks **eslint@9 deprecated and no longer supported**, and running an unsupported linter
to get convenience rules is the wrong trade. The two plugins that carry real bug-catching
value (`@next/next` for Next correctness, `react-hooks` for rules-of-hooks) both work on
ESLint 10 and are wired directly.
**Cost:** No `jsx-a11y` rules until that plugin supports ESLint 10. Accessibility is M11's
remit; revisit it there.

### CI installs pnpm with `pnpm/action-setup`, not corepack
**Chosen:** `pnpm/action-setup@v6`, reading the version from `packageManager` in package.json.
**Why:** The corepack bundled with Node 22 (0.34.0) **cannot launch pnpm 12 at all** — it
resolves `bin/pnpm.cjs`, which pnpm 12 renamed to `bin/pnpm.mjs`, and dies with
MODULE_NOT_FOUND. It bit us on the first command of this milestone. Pinning the installer
rather than depending on whichever corepack a runner image happens to ship removes a class of
failure that has nothing to do with our code.
**Cost:** One more third-party action in the CI path.

### Database tests run on PGlite, not Docker or a shared database
**Chosen:** PGlite — real Postgres compiled to WASM, in-process in Vitest, fresh per test
file. Two Supabase projects alongside it: one production, one staging.
**Alternatives:** Docker + Supabase CLI; a hand-written in-memory fake; pointing tests at the
production database and truncating.
**Why:** SPEC.md's data model leans on database constraints as correctness guarantees, not as
belt-and-braces — `UNIQUE (round_id, user_id)`, `UNIQUE (round_id, voter_id, rank)`, the
`voter_id <> submission.user_id` check, and the notification dedup key. A fake tests our
reimplementation of those rules, which always passes, and has no opinion about the races they
exist to stop. PGlite gets real Postgres semantics with no container, no daemon, nothing to
install in CI, and a fresh database in milliseconds — which is also what keeps the full-season
test of M8 honest about running in seconds. Truncating the production database from a test
suite is one `.env` mix-up away from deleting real data.
**Caveat:** PGlite's handling of RLS *policies* is reported to differ from server Postgres.
It matters little here because our design has **zero policies** — RLS is a blanket deny and all
access is service-role — so the automated assertion is a catalog query (`relrowsecurity`,
`pg_policies` count). The live anon-key proof runs once against staging with `psql`, which
M1 already requires.
**Cost:** Two Supabase projects, which is exactly the free plan's limit of 2 active.

### Drizzle over Postgres for data; Supabase only for auth
**Chosen:** All reads and writes go through Drizzle on a direct Postgres connection. The
Supabase client is used for sign-in codes and the session cookie, and nothing else.
**Alternatives:** `supabase-js` with the service-role key for data too.
**Why:** The access model is already "RLS on, zero policies, everything server-side", so
PostgREST adds a second query language, a second authorisation story and a second place for
a policy to appear, in exchange for nothing we need. It also means `SUPABASE_SECRET_KEY` is
not read anywhere in M1 — the key that bypasses all RLS is simply not in play — and the
queries under test on PGlite are the same queries that run in production.
**Cost:** No realtime subscriptions without adding the client back. Nothing in SPEC.md wants
them.

### Two connection strings: transaction pooler at runtime, session pooler for migrations
**Chosen:** `DATABASE_URL` on `…pooler.supabase.com:6543` with `prepare: false` and `max: 1`;
`MIGRATION_DATABASE_URL` on `…pooler.supabase.com:5432` for drizzle-kit.
**Alternatives:** One URL for both; the direct `db.<ref>.supabase.co:5432` connection.
**Why:** Vercel is serverless, so connections are many, short-lived and concurrent — which is
what transaction mode exists for. Transaction mode does not support prepared statements, so
`prepare: false` is required, not cautious; leaving it on fails under concurrency rather than
on the first query, which reads as a flake. drizzle-kit needs a real session and cannot run
there. The direct connection, which the dashboard offers first, is **IPv6-only** without the
paid add-on: it works from a laptop and fails from Vercel and GitHub Actions.
**Cost:** Two variables to keep in step, and a password rotation changes both.

### Profiles are created by our API, not by a trigger on `auth.users`
**Chosen:** `POST /api/auth/verify` creates the profile row after a successful code exchange.
**Alternatives:** The usual Supabase pattern — a Postgres trigger on `auth.users` inserting
into `public.profiles`.
**Why:** SPEC.md's sign-in flow says first sign-in creates a profile **with a display name**,
and the display name is the member's to choose. A trigger would have to invent one in SQL,
and the choice of fallback is product behaviour. Keeping it in the API also keeps `auth` a
schema we read and never write, which is what lets Drizzle own the whole migration story.
**Cost:** A user could exist in `auth.users` with no profile if the verify route failed
between the two. Harmless: the next sign-in creates it, because `ensureProfile` is idempotent.

### Pages read through the query layer; writes go through the API
**Chosen:** Server Components call `packages/db` directly. Mutations go over `/api/*`.
**Alternatives:** Pages `fetch()` our own API with the session cookie forwarded.
**Why:** CLAUDE.md's rule is that league logic lives in `core` and `db` and never in a
component or a route handler — which this obeys: a page renders rows and decides nothing. The
API exists so a mobile client has the same capabilities, not so the web app has to make an
HTTP round trip to its own server to read a list. Fetching ourselves would also mean an
absolute URL and manual cookie forwarding on every page, which is two more things to get
wrong than the rule is worth.
**Cost:** Two call paths to the same data. Mitigated today by both going through the same
query functions and by the 404 rule living inside `getLeagueForMember` rather than in either
caller — but this has a sharp edge at **M6**. `serialiseLeague` is where "a column must not
be returned until the round finalises" is enforced, and the pages do not pass through it, so
a redaction added there would silently not apply to a server-rendered page. **M6 must put
submitter redaction in the query layer, not the serialiser** — or render pages from the
serialised shape. Noted here because the choice is cheap now and expensive to retrofit.

### The invite alphabet is 32 characters, not 36 or 31
**Chosen:** `A-Z0-9` minus `O`, `I`, `0` and `1` — exactly 32 — folded from one random byte
per character.
**Alternatives:** All 36; 31 after also dropping `L`.
**Why:** 256 is a whole number of 32s, so every character is reachable from exactly 8 byte
values and the mapping is unbiased. At 31 or 36 the early characters are measurably more
likely — the same modulo-bias mistake the first version of the M2 property search made, and a
cheap one to avoid by choosing the alphabet size rather than by resampling. With `0` and `1`
gone, `L` is no longer confusable and stays.
**Cost:** 32^6 ≈ 1.07 billion codes instead of 36^6 ≈ 2.2 billion. Irrelevant at a few dozen
leagues.

### Serialising responses field by field
**Chosen:** Every API response names its fields explicitly; no `...row`.
**Why:** SPEC.md § Visibility has columns that must not be returned until a round finalises —
`submissions.user_id` above all. With a spread, a column added by a later milestone appears in
every response the moment it exists, and the test that would have caught it is the one nobody
wrote. Naming fields makes the default "not returned".
**Cost:** A line per column, and a new field is invisible until it is added here.


### League creation collects a name and a time zone, not season settings
**Chosen:** `POST /api/leagues` takes `name` and `timeZone`. Season length and drop-lowest
are collected by `POST /api/leagues/:id/seasons` at M4.
**Why:** SPEC.md's "Create a league" flow puts them at step 3, but SPEC.md's data model puts
`planned_rounds` and `drop_lowest` on **`seasons`**, and a league has no season row at all
until one is started. The two halves of the spec disagree; the data model wins, because the
flow's placement would mean either a second home for the same two values or a seasons row
that exists before a season does. A league also survives many seasons, each of which may
choose differently — SPEC.md § Season lifecycle says what locks at round 1 is the roster and
drop-lowest *for that season*.
**Cost:** The create screen is thinner than the flow describes, and the commissioner meets
those two settings later than SPEC.md implies.
**Also deferred from that flow:** step 4 (a prompt for round 1) needs `rounds`, so it is M4;
step 5's invite **link** is M3's, which owns joining — M1 renders the bare code.

### `leagues.commissioner_id` is not constrained to match a `league_members` row
**Chosen:** Two places record who the commissioner is, kept in step by `createLeague`'s
single transaction.
**Why:** The roles answer different questions — `commissioner_id` is the league's owner,
`league_members.role` is how a member appears on a roster — and SPEC.md § Data model states
both columns without a constraint tying them.
**Cost:** `POST /api/leagues/:id/transfer` (M3) has to update both, and nothing would catch
it updating one. **M3 owes this a test**, since M1 cannot produce the mismatch and therefore
cannot test against it.
**Paid, M3.** `transferCommissioner` moves both inside one transaction, and both updates
check they matched a row so a successor who is not a member rolls the whole thing back. The
test asserts `leagueColumn === roleHolders[0]` with exactly one role holder — a version
updating only one of the two fails it. Confirmed against the live project after a hand-over
through the UI: both records named Alan Turing.
**Still unconstrained.** The invariant is upheld by one function, not by the schema. If a
later milestone grows a second way to change ownership, it has to go through
`transferCommissioner` or re-derive this.

### `GET /api/leagues/:id` is knowingly partial until M4
**Chosen:** Return league detail only, and say so in the route.
**Why:** SPEC.md § API outline specifies "league detail + current round + standings", and
neither of the last two can exist before `seasons` and `rounds` do. The alternative — a
second endpoint for rounds later — would leave two routes where SPEC describes one.
**Cost:** A documented divergence from the API outline for three milestones. Mitigated by
stating it at the route, so M4 finds it rather than rediscovering it.


### Supabase's default client grants are revoked, not left to RLS alone
**Chosen:** A migration that revokes every privilege `anon` and `authenticated` hold on
`public`, and the default privileges that would re-grant them to every future table.
**Alternatives:** Rely on RLS-with-no-policies, which already blocks them.
**Why:** Found while capturing M1's live RLS proof. A fresh Supabase project grants both
client roles SELECT, INSERT, UPDATE, DELETE **and TRUNCATE** on every table in `public`,
so RLS was the single control standing between a published anon key and the data. One
future table that ships without `.enableRLS()` would not merely be world-readable through
PostgREST — it would be world-truncatable. Revoking makes the two protections independent:
a table would have to lose RLS *and* be re-granted. Nothing we run needs the grants, since
all access is server-side as the table owner and the browser never talks to PostgREST.
**Measured:** before, the anon key got `200 []` — empty because RLS filtered every row.
After, it gets `401` with `42501 permission denied`. The second is the better failure: it
stops at the privilege layer, before RLS is consulted at all.
**Cost:** A hand-written migration that `drizzle-kit generate` cannot reproduce, because it
models tables and not privileges. Said so in the migration itself, so a future schema
regeneration does not quietly drop it.


---

### Any member can hand out the invite code
**Chosen:** `GET /api/leagues/:id` returns `inviteCode` to every active member (M1), and
M3's invite panel puts a Copy button next to it for all of them. Only the commissioner can
*rotate* it, and only they can kick.
**Alternatives:** Show the code to the commissioner alone, so admission and removal are both
theirs.
**Why:** Admission is already bounded by the two things that matter — the cap of 5, and the
roster lock at round 1. The worst a member can do is fill a seat the commissioner would have
filled, in a group of people who all know each other, and the commissioner can rotate the
code and kick the arrival. Making invitation exclusive would mean the commissioner has to be
present for every join, which is the friction the invite link exists to remove.
**Worth stating plainly** because it is a real asymmetry with "only the commissioner ends a
membership": getting *in* is anyone's to offer, getting *out* is the commissioner's alone.
That is deliberate, and it is the shape most group chats already have.
**Cost:** A member who forwards a link to the wrong person can seat them. Recoverable — the
commissioner kicks and rotates — but recovery is manual.

### League-local calendar arithmetic is hand-rolled on `Intl`
**Chosen:** ~90 lines in `packages/core/src/time.ts` using `Intl.DateTimeFormat.formatToParts`
to read an instant's league-local fields, and a guess-and-correct pass to convert wall-clock
fields back to an instant.
**Alternatives:** `Temporal`; the `@js-temporal/polyfill`; luxon or date-fns-tz.
**Why:** `Temporal` is the right answer and Node 22 does not have it — `globalThis.Temporal`
is `undefined`, checked rather than recalled. Every alternative is a runtime dependency, and
`packages/core` has none; the polyfill is also ~200KB that any client component importing core
would pull into the browser. The libraries wrap the same `Intl` primitives this uses directly.
**Cost:** We own the DST edge cases. Mitigated by testing them directly rather than only
through round phases, and by using Lord Howe — a **thirty**-minute shift — alongside New York,
because an implementation that assumes an hour passes every New York test.
**Replace it** when Node ships `Temporal`: the five exported functions are the whole surface.

### A deadline is "the deadline hour, N local days on", not "at least N × 24 hours"
**Chosen:** `deadlineAfter` adds `days` to the anchor's local *date* and sets the hour to 20:00.
**Alternatives:** push to the next day whenever the result is less than N × 24 hours away.
**Why:** it is the rule a member can compute in their head — "the 18th at 8pm" — and it is what
SPEC.md § Durations already said. The alternative turns a season started at 23:00 into a window
of nearly *four* days, a larger distortion than the one it fixes.
**Cost:** a window can be up to four hours short of its nominal length. Bounded exactly: the
shortfall is `anchor's local time − 20:00`, non-zero only between the deadline hour and
midnight, and every round but the first chains from a 20:00 instant and is exact. So it reaches
one submission window, in a season started late in the evening, which auto-extends anyway if it
does not fill. A test sweeps all 24 start hours to pin the bound.

### A nonexistent wall time shifts forward; an ambiguous one takes the earlier instant
**Chosen:** on a spring-forward gap, read the wall time with the pre-transition offset, which
lands past the gap by exactly its width. On a fall-back repeat, take the earlier of the two.
**Why:** a deadline must never move *earlier* — that is the one direction SPEC.md forbids
everywhere else — so a gap shifts forward. An ambiguity resolves to the earlier instant for the
mirror-image reason: the later one would hand out a free extra hour by accident of the calendar.
**Cost:** none, and the reason has changed. Through M4 this read "neither can currently
happen, because no zone transitions at 20:00" — true while every deadline was generated at the
deadline hour. **M5 made both branches reachable.** A round that closes early anchors its
cascade on the instant the last member submitted, which is an arbitrary wall-clock time, so
`addLocalDays` can now land on a gap or a repeat for real. The branches were implemented and
tested before anything could reach them, which is the only reason that change was free.

### Extension increments are stepped, not divided
**Chosen:** find `k` by stepping `original + k × increment` until it passes `t`.
**Alternatives:** SPEC.md's original `floor((t − original) / increment) + 1`.
**Why:** that formula is arithmetic on absolute milliseconds, and the increments are
league-local calendar days. The two disagree by an hour either side of a DST boundary. SPEC.md
is amended rather than the code.
**Cost:** a loop instead of a division. Bounded by the backstop at ten iterations.

### Expiry compares with `>=`
**Chosen:** a round expires when `now >= max(backstop, submission_closes_at)` and it never
reached three films.
**Why:** SPEC.md said `>`. At the single instant where they are equal, the strict version falls
through every remaining check and derives the round as `watching` — a round of fewer than three
films, the exact degenerate case the minimum exists to prevent. SPEC.md is amended.

### No CHECK that a round's stored timestamps are in order
**Chosen:** `rounds` constrains its status and its indexes, and says nothing about the order of
its four timestamps.
**Why:** they are **floors, not a schedule**. Every effective deadline is `max(stored, derived)`,
so a commissioner extending submissions by ten days legally pushes `submission_closes_at` past
the stored `voting_opens_at` while the cascade moves the rest. A CHECK would reject a state
SPEC.md requires to be reachable.
**Cost:** the ordering invariant that *does* hold is on the derived values, where no constraint
can see it. A schema test asserts the out-of-order insert succeeds, so the absence is deliberate
and documented rather than an oversight waiting to be "fixed".

### At most one running season per league, as a partial unique index
**Chosen:** `CREATE UNIQUE INDEX ... ON seasons (league_id) WHERE status IS NULL`.
**Alternatives:** check it in `startSeason` only.
**Why:** SPEC.md lists multiple concurrent seasons as out of scope for v1. An index makes that
unrepresentable rather than merely unbuilt, and it is the backstop for the race the function's
own check cannot win alone. The same reasoning as the capacity trigger.
**Cost:** the friendly error and the constraint both exist. `startSeason` keeps its check so the
common case is a sentence rather than a constraint name.

### `isSeasonInProgress` takes `now`
**Chosen:** the seam M3 left behind gained a third parameter rather than reading a clock.
**Why:** the roster lock is a *time* question — has round 1 opened — and every other time
question in the codebase takes its instant from the caller. Reading a clock inside the query
would make the one rule M3 deferred the only one a test could not drive.
**Cost:** three call sites to thread it through. Typecheck found all of them.

### `POST /api/seasons/:id/end` is deferred to M8
**Chosen:** the predicate `canEndSeasonEarly` ships in core with every phase tested; the route
waits for M8.
**Why:** SPEC.md allows ending early while `awaiting finalisation` **provided the round is
finalised first and counts normally** — and finalisation, with `round_results` behind it, is M8.
A route that shipped now would either contradict SPEC for that phase or drag half of M8 forward.
**Cost:** a commissioner cannot end a season early for one more milestone. The same shape as M3
leaving the roster rule in core with the seam elsewhere.

### A phase ends when its work is done, and a ballot is final when submitted
**Chosen:** `submitting` ends the moment every active member has submitted; `voting` ends the
moment every eligible voter has balloted. A ballot cannot be edited after it is submitted.
**Alternatives:** waiting out every clock (the original design); a per-member "I'm done"
button; a commissioner button to advance the round by hand.
**Why:** for a group of three to five friends, the deadline is a backstop against one person
going quiet, not a schedule anyone wants to obey when the work is already finished. Waiting
three days to reveal a lineup everybody has already picked for is pure dead time.

The two halves depend on each other, which is the part worth keeping. "Everyone has voted" is
only answerable if a ballot has a final state — while ballots stay editable, a half-finished
ranking saved by autosave is indistinguishable from a considered one, and ending the round on
that would publish results somebody was still working on. **Making ballots final is what makes
automatic advancement safe**, and it is why the alternative of a separate "I'm done" button was
dropped: with final ballots, submitting *is* the signal.
**Cost, and it is real:** you cannot change your mind. A ballot submitted early cannot be
revised after watching one more film, and a pick cannot be changed once the last member
submits — the lineup is out. Both are accepted deliberately. SPEC.md § Vote step 3 (showing the
exact skip cost before submitting) stops being a courtesy and becomes load-bearing, because it
is the last thing a member sees before a decision they cannot take back.
**The architectural note:** this introduces the only `min()` into a document otherwise built on
`max()`. A *deadline* still only ever moves later. What ends early is the *phase*, because its
condition is met — and because the condition is unanimous, nobody loses a window they still
wanted. Keeping "the deadline passed" and "the work is done" as separate ideas is what stops
this undermining the monotonicity the extension rules depend on.
**It also changes the phase function's inputs**, which SPEC.md had enumerated as
`(prompt presence, deadlines, submissions, now)`. Ballots and the active roster size join them.
Both are rows the database already holds, so the phase stays pure and derived, and a missed
scheduler run still changes nothing.

### The stored voting deadlines are a floor, not a prediction
**Chosen:** `planRound` writes `voting_opens_at` and `voting_closes_at` at the **earliest
instant each could ever fall** — 21 and 25 local days past `opens_at` — rather than at the
duration template's prediction of `submission_closes_at + 21`.
**Alternatives:** keep the prediction and detect a manual extension by comparing against a
recomputed template; make the two columns nullable, with NULL meaning "no human has touched
this"; drop the early close's effect on the downstream chain and let it only move the phase.
**Why:** the two columns are a floor — `effectiveDeadlines` takes `max(stored, derived)` at
every link — and a floor written at the prediction sits **above** the chain of any round that
closes early. A league of five who all submit on the first evening would start watching that
evening, as SPEC.md promises, and then wait out the original voting date anyway. The max()
would quietly cancel "A phase ends when its work is done" for exactly the leagues it exists to
reward. Written at the true minimum, the only thing that can ever push one of these columns
above the cascade is a commissioner extending it by hand, which is precisely what a floor is
for. No detection, no heuristic, no special case in the derivation.

The template-comparison alternative was tried first and discarded: a commissioner extending a
stuck `watching` round to a date *below* the old template would have been silently ignored —
the exact "appearing to accept it" SPEC.md forbids — and the test for "is this value a human's
decision" would have had no stable answer.
**Cost:** `rounds.voting_opens_at` read straight out of the database is no longer the date
voting will open, and is at whatever hour the round opened rather than at 20:00. That is what a
floor is, and SPEC.md already described these columns that way; the UI has always rendered the
*effective* chain, so nobody sees the stored value.
**The constraint this puts on M9:** nothing may ever persist a value into `voting_opens_at` or
`voting_closes_at`. A tick writing the deadline chain into either would be indistinguishable
from a commissioner's extension and would defeat the early close on that round. The tick
persists the submission deadline and nothing else, which is what PLAN.md already says it does.

### Search says "already played", never "already picked"
**Chosen:** a search result carries an `alreadyPlayed` flag for a film the league has used in
an earlier counting round, and carries nothing at all about the round being submitted to.
**Alternatives:** flag both, so a member never clicks a film they cannot have; flag neither.
**Why:** the two facts are not alike. What the league has played is in finished rounds every
member can already read. What is in *this* round is the hidden lineup, and SPEC.md § Visibility
rule 2 makes hiding it a security property, not a nicety — the simulation put a player who can
identify the leader's film and rank it last at 36.1% title odds against 29.4%. A flag on a
search result turns that into a typing exercise: search, read the flags, repeat. The duplicate
is refused at submit time instead, one film at a time, which SPEC.md requires anyway and which
costs an attacker a round trip per guess.
**Cost:** a member can click a film that is already in the round and be told no. One wasted
click, against an attack the whole visibility design exists to prevent.

### The overlap warning is a refusal the client clicks through
**Chosen:** `PUT /api/rounds/:id/submission` refuses an unacknowledged overlap with 409
`overlap_warning`, carrying the overlaps and writing nothing. The same call with
`acknowledgeOverlap: true` goes through and returns the overlaps alongside the submission.
**Alternatives:** write the pick and return the warnings with a 200, as SPEC.md's API outline
("returns overlap warnings") could be read to mean; a separate preview endpoint.
**Why:** SPEC.md § Submit calls it "click-through, not blocking", and a click-through that has
already happened is not one. A 200 with warnings attached is a warning nobody reads, and
backing out would mean a second request to undo a write. Refusing first means the member sees
the overlap *before* anything changes, and declining leaves the round untouched.
**Why the rule lives in core:** `decideSubmission` returns `overlap_unacknowledged` as a
refusal alongside the two real blocks, so the acknowledgement is tested against them —
including the test that acknowledging never buys past a duplicate or a replay. As an `if` in a
route handler it is one `&&` away from becoming a fourth block, and a route is not where that
would be noticed.

### Two independent checks that the TMDB key cannot reach a browser
**Chosen:** a vitest test that walks the source and fails if any `'use client'` module imports
a server-only module, plus a CI step that runs a real production build and greps `.next/static`
for every secret's **value**.
**Alternatives:** the build grep alone; the source test alone; trusting the `NEXT_PUBLIC_`
convention.
**Why:** they fail at different times and catch different mistakes. The source test fails the
moment somebody writes the import, which is when it is cheap to fix, and it pins the token to
exactly one reader. The build grep is the only thing that can catch a leak the source test
cannot imagine — a `NEXT_PUBLIC_` variable holding a secret, or a bundler inlining something
nobody expected. The build cannot live in `pnpm verify`, because the suite does not build, and
a test that skipped itself when `.next` was absent would be green in CI for the one reason that
matters.
**Cost:** one extra CI step and a production build on every PR.


### The lineup is ordered by title, because arrival order is public
**Chosen:** `orderLineup` in core sorts the revealed lineup by film title, locale pinned to
`en`, with the tmdb id breaking a tie. The lineup entries carry no `created_at`.
**Alternatives:** `submissions.created_at`, which is what every other query in `packages/db`
sorts by and what the rows arrive in; a per-round deterministic shuffle seeded on the round id.
**Why:** SPEC.md § Visibility rule 2 forbids "an ordering that leaks it", and arrival order is
the leak in plain sight. The league page has been printing "2 of 3 films in" since M4, so any
member who looked at it during the submission window knows who submitted first, second and
third — serve the lineup in that order and they have the whole mapping, without guessing
anything. A shuffle would also work and is harder to reason about: a member cannot tell a
shuffle from an order, so they cannot tell whether they are looking at a leak. Alphabetical is
visibly meaningless, which is the property worth having.
**Why the locale is pinned:** `localeCompare` with no locale reads the host's, so two
serverless instances could order the same round differently, and a member who saw both would
learn that the order carries information after all.
**Cost:** the member who picked a film starting with A knows their film is first, which is a
fact about their own pick and tells them nothing about anyone else's.

### A member cannot mark their own film watched
**Chosen:** `PUT /api/rounds/:id/watches/:sid` answers 403 when the submission is the caller's
own, and the card says "This one is yours" instead of offering the control.
**Alternatives:** allow it, since SPEC.md does not forbid it; silently ignore it.
**Why:** SPEC.md does not say, but `votes` already carries `CHECK voter_id <> submission.user_id`
for the same underlying reason — you do not rank your own film either. A reaction exists to say
"I have seen this", which cannot be in doubt for a film you chose, and on results night it would
render as a member talking to themselves beneath their own pick. Nothing in scoring reads
`watches`, so this is about what results night says, not about points.
**Cost:** a member who genuinely wants to annotate their own pick cannot. Round chat is the
v2 answer to that.

### There is no un-watch, and a blank reaction is a 400
**Chosen:** `PUT` only, as SPEC.md § API outline lists. A blank or whitespace-only reaction is
rejected with the sentence core writes; it does not delete the row.
**Alternatives:** a `DELETE` beside the `PUT`; treat a blank reaction as "remove my watch".
**Why:** SPEC.md § Watch makes the *absence* of a row the way to say you have not seen a film —
"leaving it blank simply means no watch is recorded" — which is what not pressing the button
already does. Making a blank reaction mean "undo" gives one input two meanings, and the
destructive one would fire on an accidental clear with no confirmation. Marking a film watched
also costs a sentence of typing, so it is not a tap anybody makes by accident.
**Cost:** a member who marked the wrong film watched is stuck with the row until the round
finalises. `watches` feeds nothing but display, so the damage is one wrong line on results
night.

### Watch providers are fetched live, and never cached in `films`
**Chosen:** `GET /api/rounds/:id/films/:tmdbId/providers?region=XX` calls TMDB on demand, with
the region read from the browser's locale and defaulting to `US`. No column, no `films` field.
**Alternatives:** cache a providers blob on `films` alongside the rest of the TMDB data; fetch
them with the lineup, server-side, for every film at once.
**Why:** everything else cached on `films` is a property of the film — its director does not
change. This is a property of the film *and* a country *and* a week: titles move between
services constantly, and five members of one league can be in five countries, so one cached
answer is stale for everyone but whoever filled it. Fetching on demand also means we only
spend a TMDB call on a card somebody actually opened.
**Why there is no region column:** SPEC.md has no member region and asks for none. The browser
knows, and sending it per request costs nothing.
**What TMDB requires:** their terms for this endpoint are stricter than for the rest of the
API — "In order to use this data you must attribute the source of the data as JustWatch" —
so the card carries that line and their deep link. Checked against their current documentation
rather than remembered.
**Cost:** one request per card opened, and a card that cannot answer when TMDB is down. It
answers 503 there, like search.

### `films.top_cast`, with a CHECK tying it to `lead_actor`
**Chosen:** a `text[]` of TMDB's first four billed names, and
`CHECK (lead_actor IS NOT DISTINCT FROM top_cast[1])`.
**Alternatives:** render only `lead_actor`, which is all SPEC.md § Data model lists; fetch the
full credits live for each card; store the whole cast.
**Why:** SPEC.md § Watch puts "cast" on the film card and one name is not a cast, so something
had to give — and a column is cheaper than a live call for data that never changes. The CHECK
is there because the two columns are one fact seen twice: `lead_actor` is what the overlap
warning compares, `top_cast` is what the card prints, and without the constraint a refreshed
cache could warn a member that a film "also stars" somebody the card beside it does not list.
It is the same discipline as `collection_id`/`collection_name` and `departed_at`/`status`.
**Cost:** migration 0005 has to backfill before adding the CHECK, which is why that file is
not exactly what drizzle-kit generated.

### `awaiting_finalisation` shows the films and hides the people
**Chosen:** `lineupIsVisible` is true from `watching` through `finalised`;
`submittersAreVisible` is true for `finalised` alone.
**Alternatives:** reveal everything once the voting deadline has passed, which is the plain
reading of "voting closes, the round finalises".
**Why:** those are two instants, not one. Finalisation is lazy — SPEC.md § "Phase is derived"
makes it the first request that needs results, or the tick — so `awaiting_finalisation` lasts
as long as it takes somebody to load a page, which could be days, and a reveal keyed on the
clock rather than on the completed write would be open for all of it.
**M7 corrects one sentence of this.** It said "a ballot can still be cast in that window",
which is not true and was never meant to be: `canSubmitBallot` admits `voting` and nothing
else, because a ballot arriving after the deadline would be scored or not depending on who
happened to load a page first. The window is still real and still long; what is in it is
*nothing*, which is a better argument for keying the reveal on the write rather than a worse
one. Keying on `status = 'finalised'` means the reveal and the frozen scores
happen in the same transaction, which is the only pairing that cannot be raced.
**Cost:** none visible to a member: the request that would show them the reveal is the request
that triggers finalisation, from M8 on.

### A ballot carries explicit ranks, not array order
**Chosen:** `PUT /api/rounds/:id/ballot` takes `{ranking: [{submissionId, rank}]}`, and the
ranks are what the ballot means. The array order is not read.
**Alternatives:** a bare list of submission ids, best first, with the position as the rank --
which is what `scoreRound` takes internally and is the obvious shape for a drag-and-drop list
to produce.
**Why:** SPEC.md § Edge cases requires "a ballot submitted with non-contiguous ranks" to be
**rejected at the API**. A bare list cannot express one. The rule would have been unreachable,
untestable, and quietly deleted by the shape of the endpoint -- and the reason it exists is
real: scoring awards `E - rank + 1`, so {1, 3} could mean "second place left empty" or "two
films ranked", and the two readings give different scores. The API that can be sent a bad
ballot is the API that can refuse one.
**And it is refused rather than repaired.** Renumbering {1,3} to {1,2} is choosing one of two
readings on a member's behalf, for a decision they cannot take back.
**Cost:** the client sends `index + 1` for every row, which is a map it would not otherwise
need, and `validateBallot` sorts by rank rather than trusting the array. Both are three lines.

### An empty ballot is refused
**Chosen:** a ballot must rank at least one film. `validateBallot` refuses `ranked_nothing`,
the route answers 400, and `castBallot` refuses it again before the transaction opens.
**Alternatives:** accept it and store nothing; accept it and store a marker row; add a
`ballots` table whose rows exist independently of the ranks.
**Why:** an empty ballot writes no `votes` rows, so nothing can tell it from never having
voted -- and "every eligible voter has balloted" is the condition `voting` ends on. A member
pressing submit on an empty ranking would believe they were finished and the round would go on
waiting for them, possibly to the deadline. It also buys them nothing: SPEC.md § Scoring puts
"submitted but ranked nothing" at 0, which is what never voting already scores, with the same
`films_skipped = E` and the same point to every other film.
**The alternatives are worse.** A marker row needs a nullable `submission_id` and a rank that
means nothing, and every query that reads a ballot has to remember to exclude it. A `ballots`
table is a second source of truth for "has this member voted" that can disagree with the rows
it is meant to summarise.
**Cost:** a member who genuinely wants to rank nothing has to not vote, which looks identical
and scores identically. The refusal says so in as many words.

### `voting`'s early close is derived in M7, and materialised in M8
**Chosen:** `roundPhase` takes `ballotsCast` and returns `awaiting_finalisation` the moment
every eligible voter has balloted. Writing `round_results` and opening the next round stays in
M8.
**Alternatives:** PLAN.md put the whole thing in M8, on the grounds that the early close *is*
a finalisation and the last ballot and the scheduler tick are the same lazy path.
**Why:** those are two different things and only one of them is a write. The phase is a pure
function of rows the database already holds, and if it is not true the instant the last ballot
lands, the round sits in `voting` with nothing left to wait for -- which is not merely untidy:
`canRecordWatch` is true in `voting`, so reactions would stay editable against ballots that
can never change. `watch.ts` already carried a comment promising they would not. M8 is still
the milestone that materialises; it just no longer has to decide.
**Cost:** one extra `countBallotedVoters` per round read, on an index that exists for it.

### `votes` has no `created_at`
**Chosen:** five columns, none of them a timestamp.
**Alternatives:** stamp each row, as `submissions` and `watches` are.
**Why:** `submissions.created_at` is load-bearing -- the auto-extension keys on when the THIRD
film arrived and the watching window is measured from the LAST -- and `watches.created_at` is
when a member actually saw a film, which results night reads. Nothing is measured from when a
ballot arrived. The early close needs a count, not an instant, and finalisation records its own
`finalised_at` on `round_results`. A column nothing reads is a column a later milestone will
read for the wrong reason: the obvious wrong reason here is chaining round N+1's `opens_at`
from "when the last ballot landed" rather than from the finalisation that actually opened it.
**Cost:** no audit trail of when a ballot was cast. Accepted: the ballot's content is already
immutable, so there is nothing to audit against.

### The ranking UI is a pointer drag AND a pair of arrows
**Chosen:** every row in the ballot can be dragged by its handle or moved by its up/down
buttons. The drag is built on **pointer** events; the buttons are always visible.
**Alternatives:** HTML5 drag-and-drop, which is what "drags" in SPEC.md § Vote suggests; a
drag-only UI with the buttons as a fallback behind a preference; buttons alone.
**Why:** HTML5 drag-and-drop does not fire on touch at all, and this is a phone-first app --
SPEC.md's wording was a mouse idiom rather than a requirement, and is amended. Pointer events
cover touch, pen and mouse in one code path. The buttons are not a fallback for a broken drag:
they are what a keyboard and a screen reader have, and a ranking that can only be made by
dragging cannot be made by either. `touch-action: none` on the handle is what stops the
browser taking the first vertical pixel as a scroll.
**Cost:** two controls doing one job, and a row that is taller than a drag-only row would be.
**This entry first said the title truncates and that this was the right thing to give up.** It
was not, and the live run proved it within the hour: a handle, a number and three 40px controls
leave about 115px at 375px, which renders *Dr. Strangelove or: How I Learned to Stop Worrying
and Love the Bomb* as "Dr. Stran…". A ballot whose rows cannot be told apart is not a ballot,
and the thing actually being traded was never the title -- it was vertical space. The controls
take their own line and the title takes the width.

### The skip cost is read from config, and repeated in the confirmation
**Chosen:** the ballot renders `skipped x skipPenalty` from `@movie-league/core`, and the
confirmation step says the number again before the final button.
**Alternatives:** a static "2 points per skip" sentence; no confirmation.
**Why:** SPEC.md § Vote step 3 is the only place in this app where a warning is load-bearing
rather than polite -- the ballot cannot be revised, so the cost is the last thing a member sees
before a decision they cannot take back. A sentence with a literal 2 in it is a sentence that
survives a config change and starts lying; `ballot.test.ts` pins the shown cost against what
`scoreRound` actually subtracts, because a warning that under-states the cost is worse than no
warning.
**Cost:** one extra tap to submit.

### M8 must take the same row lock `castBallot` takes
**Chosen:** recorded here rather than built, because M8 owns the other half.
**The hazard:** the ballot route checks `canSubmitBallot(phase)` and `castBallot` does not
re-check the phase inside its transaction, so a ballot can commit microseconds after
`votingCloses` -- or after the last ballot has already closed the round. Today nothing reads
the votes, so the window is harmless. The moment M8 writes `round_results`, a ballot landing
inside that window is a score computed from rows that changed under it.
**What closes it:** `castBallot` already takes `FOR UPDATE` on the **round** row, which is the
right row to have taken. If M8's finalisation locks the same row before it reads any vote, the
two serialise and the race cannot happen: either the ballot commits first and is scored, or
finalisation commits first and the ballot's own re-read sees `finalised` and refuses. If M8
locks anything else -- or nothing -- the lock here buys only the one-ballot-per-voter rule it
was added for.
**Why not now:** adding a phase check inside the transaction would need the clock and the whole
derivation inside a database call, which is exactly the layering `packages/core` exists to
prevent. The lock is the right mechanism; it needs its other end. Found by M7's pre-review.

### Finalisation is a read, so `awaiting_finalisation` is unobservable over HTTP
**Chosen:** every read of a round that derives as `awaiting finalisation` finalises it before
answering. `resolveCurrentRound` and `readRoundForMember` both do it, which covers the round
page, the league page, `GET /api/rounds/:id`, the results route and the re-read at the end of
the ballot route.
**Alternatives:** finalise only on the results route, so the phase stays visible elsewhere;
finalise only in M9's tick, and show `awaiting finalisation` until it runs.
**Why:** SPEC.md § "Finalisation is lazy and idempotent" says *the first request that needs
results*, and on a league page that is every request — the standings need the round. The
alternative leaves a league looking at "results are being counted" with nothing counting them,
which is precisely the scheduler dependency the derived-phase design exists to remove. It also
makes the last ballot do what SPEC.md § Results says it does: "Voting closes. The round
finalises. The next round opens immediately", in that one request.
**The consequence is worth stating plainly:** no member can ever see `awaiting_finalisation`.
It is still a real state — it is what the database holds between a ballot committing and the
next request, and it can last days — and `roundPhase` still derives it. What changed is that
observing it ends it.
**So the redaction for that phase is tested against the builder, not the route.** M7's API
test asserted it over `GET /api/rounds/:id` and can no longer reach it; it now calls
`buildLineup` with the phase handed in, which is strictly more, because a rule that no route
can exercise is exactly the rule that rots.
**Cost:** one extra round-trip on the request that happens to be first, and a test that is a
unit test where it used to be an integration test.

### The next round opens at the finalisation instant, not at the voting deadline
**Chosen:** `openNextRound` plans round N+1 from `now` — the moment round N finalised — and
**rebases** a round the commissioner had already appended rather than leaving its placeholder
timestamps in place.
**Alternatives:** chain from round N's `voting_closes_at`, which is what SPEC.md § Data model
said; leave an appended round's own timestamps alone, on the grounds that the commissioner
chose them.
**Why:** the two differ by up to four days whenever round N closed early, and SPEC.md § Results
is "the next round opens **immediately**". Chaining from the column would have a league that
all voted on Tuesday waiting until Saturday for a round that has nothing left to wait for —
the same mistake M5 corrected in the stored voting deadlines, where a template masquerading as
a floor silently cancelled the early close. An appended round's timestamps are not a decision
either: `appendRound` plans them from the end of the chain precisely because it does not know
when the round before it will finish, and says so in its own comment.
**SPEC.md is amended** rather than the code bent to it.
**Cost:** a commissioner cannot schedule a specific opening date for a future round. Nothing
offers that, and the prompt rebases the chain again anyway.

### `castBallot` re-reads `rounds.status`, not the phase
**Chosen:** inside its existing `FOR UPDATE` on the round row, `castBallot` refuses any round
whose `status` is no longer `active`.
**Alternatives:** derive the phase inside the transaction; leave the check to the route, as
M7 did; rely on `round_results`' primary key to make a late ballot harmless.
**Why:** this is the other end of the lock M7's pre-review asked for by name, and it closes
the window that entry described. `status` rather than the phase is the whole point: a phase
check here needs the clock, the league's time zone and the full derivation inside a database
call, which is the layering `packages/core` exists to prevent. What a late ballot has to
discover is not "what time is it" but "has this round already been decided", and that is a
stored fact about a completed write.
**The guarantee is now total:** the two transactions take the same row, so there are two
orderings and no third. Either the ballot commits first and finalisation — which reads the
votes inside the same lock — scores it, or finalisation commits first and the ballot is
refused rather than written where nothing will ever count it.
**Cost:** one more column on a query that was already running.

### The score is stored; the arithmetic beside it is derived
**Chosen:** `round_results` is the authority for every number a standing depends on, and the
per-voter itemisation on the results page is computed from `votes` at read time.
**Alternatives:** store the awards too, as a second table; recompute the score as well, since
the inputs are immutable anyway.
**Why:** SPEC.md § Data model is flat about it — "recomputing a finalised round is a bug" —
and that is about the *score*, because the score is what a season total is built from and
what a config change would silently rewrite. The itemisation is display: nobody's standing
moves if it is rendered differently. Deriving it costs one query over rows that cannot change
— a ballot is final when cast, and `castBallot` now refuses a closed round — so the two
cannot drift.
**It is still asserted rather than argued:** the results API test checks, for every member,
that their awards sum to the `points_received` the frozen row holds. An argument in a comment
is not a test.
**Cost:** a results page does slightly more work than reading one table. A second table would
have been a second thing to keep immutable.

### `round_results` is immutable in the database, and only against UPDATE
**Chosen:** a `round_results_is_immutable` trigger on `BEFORE UPDATE`, hand-added to migration
0008 the way `votes_not_your_own_film` was to 0006.
**Alternatives:** leave it to the application, since `finaliseRound` is the only writer;
block DELETE as well, for symmetry.
**Why:** "the only writer" is a fact about today. The hazard SPEC.md names is a *later*
milestone rewriting a score — a scoring fix, a backfill, a "just this once" correction — and
a comment is not what stops that. DELETE has to stay open because `round_id` cascades from
`rounds`: blocking it would make a round undeletable and take league teardown and every test
fixture with it. The write worth refusing is the one that changes a published score while
leaving the row in place.
**Cost:** a genuine correction would need a migration that drops the trigger, which is the
right amount of friction.

### One predicate for the reveal, not three
**Chosen:** `submittersAreVisible` gates the lineup's names, the reactions **and** the results
route. There is no `resultsArePublished`.
**Alternatives:** a predicate per rule, which is the style the rest of `packages/core` uses.
**Why:** they are not three rules, they are one instant — the completed write — and SPEC.md
§ Results reveals all three in the same sentence. Three predicates are three places for them
to disagree, and the disagreement would be a leak rather than a cosmetic bug: a results route
that published a score while the lineup still hid who submitted the film hands over most of
the mapping anyway.
**Cost:** the name reads oddly at the results route's call site. A comment there says why.

### `round-chain.ts`, extracted to break a cycle
**Chosen:** which round is live, where the chain runs out to, and the insert that extends it
moved out of `rounds.ts` into a module both it and `results.ts` import.
**Alternatives:** put `finaliseRound` in `rounds.ts`; duplicate the live-round predicate in
`results.ts`; inject finalisation into `resolveCurrentRound` as a callback.
**Why:** the lazy trigger points from `rounds.ts` to `results.ts` and the next round points
back, which is a cycle. ESM would probably tolerate it — both references are inside function
bodies — but "probably tolerates" is not a property to build a package on. The pieces that
moved are genuinely one subject rather than a bag of leftovers, and the live-round predicate
in particular is the one M4 got wrong by taking the highest index; a second copy of it is a
second chance to get it wrong.
**Cost:** a reviewer following `resolveCurrentRound` now opens two files.

### The league page reports the latest season, not the running one
**Chosen:** `GET /api/leagues/:id` and the league page both read the league's most recent
season, whether or not it is still running, and carry its `status` so a client can tell.
**Alternatives:** report the running season, and null once it ends.
**Why:** finalising the last round of a season *ends* that season in the same transaction, so
"the running season" is null at exactly the moment somebody loads the page to see who won.
A league between seasons would also show nothing of the one it just played, which is the
opposite of what a leaderboard is for.
**Cost:** a client that assumed `season` meant "running" has to read `status`. Nothing does;
the setup panel keys off `currentRound`, which is still null between seasons.

### The past-seasons archive is a route SPEC.md did not list
**Chosen:** `GET /api/leagues/:id/seasons`, and a page at `/leagues/:id/seasons`.
**Alternatives:** a `pastSeasons` field on `GET /api/leagues/:id`; no archive at all until
there is a second season to look at.
**Why:** PLAN.md M8 asks for the archive and an archive needs a read. On the league detail it
would be a payload that grows by one table every few months, on the page every member loads
most often, for something they look at twice a year. SPEC.md § API outline is **amended** —
the alternative is a route that exists and is documented nowhere, which is how an API stops
being the thing a mobile client can be written against.
**Cost:** one more route to hold to the 404-not-403 rule, which it is, through the same
`resolveRoster` everything else uses.

### A finished round is read with the roster that played it, not the one that is active
**Chosen:** `readScoringInput` lists **every** `league_members` row, departed included, and
`buildResults` takes its display names from `profiles` over the ids that were actually
scored.
**Alternatives:** the active roster, which is what finalisation itself uses.
**Why:** finalisation and reading are different questions. *Who played this round* is the
active roster at the moment it closed, and that is what `round_results` records. *Who is in
this round* when somebody reads it back months later includes anybody since kicked --
`roundBreakdown` refuses a submission from a member it was not given, so the active roster
turns every results page of every round that person played into a 500 the moment they are
kicked. Their `league_members` row is kept for exactly this reason; the read is what needed
to use it.
**Cost:** one more row in a list that is never longer than five.

### Ending a season reads the season before and after resolving the league
**Chosen:** `POST /api/seasons/:id/end` reads the season row, resolves the league, reads it
again, and treats "it ended in between" as success.
**Alternatives:** read it once, afterwards, and infer from the current round.
**Why:** resolving the league finalises a round whose voting has closed, and if that was the
season's last planned round the season ends *inside that call*. The route then finds no
running season — and answering "this season is not running" to the request that just ended
it is a 409 for a success. SPEC.md § Edge cases puts this row under **allowed**.
**Cost:** one extra read of one row. The alternative was a lie.

### `endSeasonEarly` re-derives every live round's phase under its own lock
**Chosen:** the transaction locks each `active` round, rebuilds its state and asks
`canEndSeasonEarly` again before cancelling anything.
**Alternatives:** trust the route's check, which is what shipped first.
**Why:** the route's check ran in a different transaction. A third film arriving in between
walks a round from `submitting` to `watching`, and SPEC.md § Short rounds is absolute that a
round which has reached `watching` can never be cancelled — but a blanket
`UPDATE ... WHERE status = 'active'` cancels it anyway. This is the same check-then-write
hazard the milestone's whole lock contract was written for, so it gets the same answer: take
the row, then decide.
**Cost:** one query per live round inside the transaction, on a set that is almost always one.

### The leaderboard shows the newest season that *has* a table
**Chosen:** `latestStandings` walks seasons newest-first and returns the first with a
finalised round.
**Alternatives:** the latest season full stop, which is what shipped first.
**Why:** a new season has no table until its first round finalises, three weeks in. Keying on
the latest season blanks the leaderboard for all of it, so starting season 2 *hides* season
1's final standings — the exact outcome the earlier decision to read the latest season rather
than the running one was written to prevent. It only fixed the between-seasons gap.
**And the archive link moved out from under it.** It lived inside `Leaderboard`, so the one
case with no table was also the one case with no way to reach the archive.
**Cost:** up to one query per season on a league page, for leagues with several. Bounded and
tiny; a single query returning the newest season with results would be the fix if it ever is
not.

### A round cancelled by a season ending gets no notice of its own
**Chosen:** `round_cancelled` is due for the league's latest **replaced** round. A round that
`endSeasonEarly` swept up has no replacement, and is not announced.
**Alternatives:** widening the query to every `status = 'cancelled'` round.
**Why:** `cancelRound` writes a replacement in the same transaction, so a round that ends
while the league plays on always has one — that is the case members need to know about,
because something follows it. A round cancelled *because the season is over* is a round
nobody was playing, and `season_ended` is that league's notice. Widening the query also picks
up the replacement itself, which `endSeasonEarly` cancels too: the league would be told
"Round 2 is over" about a round that never opened.
**Cost:** a commissioner who ends a season mid-`submitting` leaves a cancelled round nobody
is emailed about individually. They are emailed that the season ended, which is the larger
fact.

### The tick emails about state, never about transitions
**Chosen:** every notification is due as a function of what the database holds right now --
the current round's phase, the season's latest finalised round, the round the current one
replaces -- and the tick sends whatever is due and not yet claimed.
**Alternatives:** a transition log the tick appends to and drains; a `notified_at` column per
round per kind.
**Why:** it is the only design in which a scheduler outage is still "only email is delayed".
A log is a second source of truth about what happened, written by the very component the
whole architecture refuses to trust. And finalisation is **lazy** — a page load finalises
most rounds — so a log written by the tick would be missing the one event members care most
about.
**Cost:** a phase shorter than the tick interval sends no mail for that phase. Five minutes,
bounded, and it cannot touch `results_published`, `round_cancelled` or `season_ended`, none
of which is a phase window. The alternative — emailing for every phase a finalised round ever
passed through — backfills a league's whole history on the first tick.

### A manual extension is detected, not recorded
**Chosen:** `deadline_extended` fires when a stored deadline is strictly later than the value
the rules alone derive. `effectiveDeadlines` returns both, as `autoSubmissionCloses`,
`autoVotingOpens` and `autoVotingCloses`.
**Alternatives:** an `extended_by` or `extended_at` column written by `PATCH /api/rounds/:id`;
sending the email from that route.
**Why:** SPEC.md already forbids anything but a commissioner from persisting into the two
voting deadlines, and the tick persists into `submission_closes_at` only the value the
automatic rule produced. Those two prohibitions make the comparison exact — a stored deadline
above its automatic value has exactly one possible author — so a column would record a fact
the data already proves, and a column can disagree with the data.
**It also survives a missed tick**, which a route-side send does not: the derived index never
moves for a manual extension, so without this kind a commissioner extending a stuck
`watching` round would be silent, and league-wide visibility is the only check on that power.
**Cost:** the three `auto*` fields are on a type every caller sees, for one caller.

### `releaseNotification`, which softens "written before sending"
**Chosen:** the claim is written first, as SPEC.md says, and given back only for a send the
provider demonstrably did not accept — the request never completed, or came back 5xx.
**Alternatives:** never release, which is SPEC.md read literally; release on any failure.
**Why:** read literally, a tick that dies between the insert and the send loses that email
forever, with no retry and no trace. "The results are in" is the wrong email to lose. A 4xx
keeps the row deliberately: a malformed address will be malformed in five minutes too, and
releasing there retries the same refusal every five minutes until somebody notices.
**Cost:** a provider that accepted a message and then failed to say so sends one duplicate.
That is strictly better than the same failure losing the message, and it is why `SendOutcome`
has three values rather than being a boolean.

### Email addresses are read from `auth.users`, never copied
**Chosen:** `packages/db/src/auth.ts` declares Supabase's `auth.users` with the two columns we
read, outside `schema.ts` so drizzle-kit can never generate DDL for it. The PGlite harness
creates a two-column stand-in.
**Alternatives:** an `email` column on `profiles`, written at sign-in.
**Why:** it keeps `auth` what the M1 decision already made it — "a schema we read and never
write". A copy is a second place for one fact to live, and it goes stale silently: a member
who changes their address in Supabase would keep getting league mail at the old one, which is
a bug nobody can see from inside the app.
**Cost:** the test harness has to supply a table production gets for free. That is the honest
shape of the dependency rather than a workaround for it.

### Email dates are in the league's zone, with the zone named in full
**Chosen:** `Thu 7 Jan, 8:00 pm Eastern Standard Time`, fixed `en-GB`, `timeZoneName: 'long'`.
**Alternatives:** each member's own zone, as every page uses; a short zone name; UTC.
**Why:** a page can use the reader's zone because a browser knows where it is. A server
rendering an email once, hours before anybody opens it, cannot — and the league's zone is the
one every deadline was generated in, so it is the honest answer. Naming it is not decoration:
the same message reaches five members, and "8:00 pm" unqualified reads as the reader's own.
**`timeZoneName: 'short'` is a trap.** It is rendered in the *locale's* terms, so `en-GB`
calls New York "GMT-5" while `en-US` calls London "GMT+1" — each knows the abbreviations of
its own region and falls back to an offset everywhere else. The long name is spelt out for
every zone.

### Notification kinds are a Postgres enum generated from core's list
**Chosen:** `notification_kind`, built from `notificationKinds` in `packages/core`.
**Alternatives:** a `text` column, as SPEC.md's sketch had it.
**Why:** the same discipline as every other closed set in this schema. The failure a free-text
kind allows is specific and silent: a typo produces a dedup key that collides with nothing, so
the "once only" notification is sent on every tick, forever, to everyone.
**Cost:** adding a kind needs a migration — the right amount of friction for a new email that
five people cannot unsubscribe from.

### The tick scans every league, every five minutes
**Chosen:** `listLeaguesForTick` returns all of them, with no "changed since" filter.
**Why:** at this scale a filter is a cache to get wrong, and a quiet league costs a handful of
indexed reads that write nothing. It is also what keeps the free Supabase project from pausing
after seven quiet days, which is one of the reasons the tick exists.
**A league is the unit of failure.** One league whose resolution throws is caught, recorded in
the response, and the loop continues: a scheduler that fails whole stops every league's clock
for one league's bug.
**Cost:** linear in leagues. Sequential rather than concurrent, because the pool is `max: 1`
per warm instance by design — ten in parallel is ten queries queueing on one connection.

### Resend over `fetch`, not the SDK
**Chosen:** one POST to `api.resend.com/emails`, the way `lib/tmdb.ts` talks to TMDB.
**Why:** it is a JSON body and a bearer header. A dependency for that is a dependency to
audit, update and bundle, and `packages/core` holding the port means the adapter is the only
thing that would ever need replacing.
**Cost:** we hand-roll the five fields and the timeout. Five seconds here rather than TMDB's
eight: the tick sends in a loop for a cron job, not for a member watching a page.


### End-to-end tests redirect the app's three outbound services, rather than putting it in a test mode
**Decision:** M10's Playwright suite drives a real `next build`. It gets at it by pointing
`NEXT_PUBLIC_SUPABASE_URL`, `TMDB_API_BASE` and `RESEND_API_BASE` at fixture servers on
127.0.0.1 — a fake GoTrue, a fixed catalogue of invented films, and a Resend that records
instead of delivering. The two new variables default to the real hosts; the Supabase one was
already a variable.
**Alternative:** an env-gated test mode inside the app — a flag that makes
`getSessionUserId` accept a header, or `searchFilms` return a canned list.
**Why not:** it puts a second answer inside the one function every visibility rule in
SPEC.md stands on. However carefully gated, the gate is then a thing to get right forever,
and the code it guards is a working authentication bypass sitting in the repository. The
redirection costs nothing by comparison and buys *more* coverage, not less: the real
`@supabase/ssr` client does the real two-attempt `verifyOtp`, the real cookie chunking and
the real `getUser()`; the real TMDB proxy builds the URL, sets the bearer header and parses
the payload; the real Resend adapter makes its real 4xx/5xx distinction. A stub would have
tested none of that.
**The fixtures are not rubber stamps.** The fake GoTrue refuses an `email` token for an
address it has never seen and a `signup` token for one it has, exactly as GoTrue does — which
is the whole reason `/api/auth/verify` tries both, and a fixture that accepted either would
let that route hardcode the wrong one forever. The fake TMDB answers 401 without the bearer.
**Cost:** two more environment variables, and three fixtures to keep honest as the APIs they
stand in for change. The honesty is the maintenance burden, and it is the real one.

### The one thing with no production counterpart is the clock, and it is a file
**Decision:** when `E2E_CLOCK_FILE` is set, `lib/clock.ts` reads the instant from that file
on every call. Unset — which is every deployment — it is the system clock as before.
**Why a file and not a control endpoint:** Next does not promise that a Route Handler and a
Server Component share a module instance, so a variable a `POST /api/test/clock` had written
could be invisible to the page that read it, in a way no test would reliably reproduce. A
path on disk is the same path from every bundle. It also crosses processes, which matters:
Playwright runs each spec in a worker of its own, and the stack was started somewhere else.
**Why it is safe:** the worst an attacker with environment access can do with it is tell the
server what time it is, and an attacker with environment access has the database URL.
**Read on every call, deliberately** — the point of it is that the instant changes between
requests, so caching it would freeze the season at round 1.

### The end-to-end database is a real PostgreSQL, not PGlite
**Decision:** `embedded-postgres` runs the official PostgreSQL 17 binaries out of
`node_modules`, initialised and thrown away per run. No Docker, no daemon, no CI service
container, no secrets.
**Alternative, and what was built first:** PGlite over `@electric-sql/pglite-socket`.
`packages/db`'s own tests run on PGlite and should keep doing so — they call the query layer
in-process, so no wire protocol is involved. The end-to-end suite cannot: what it drives is a
server of its own, and what that server has is a `DATABASE_URL`.
**Why it had to change:** see § Things we got wrong, "Built the end-to-end database on a
Postgres-wire emulator". In one sentence: the bridge answered a pipelined `Sync` with nothing
where Postgres answers `ReadyForQuery`, and its own README says not every use case is
guaranteed to work.
**Cost:** a platform-specific dependency with a postinstall, which `pnpm-workspace.yaml` has
to approve, and ~30 MB of binaries. Worth it: the thing being tested is behaviour against
Postgres, and now it is Postgres.

### `pnpm verify` stays fast; the end-to-end suite is its own command and its own CI job
**Decision:** `pnpm e2e` runs Playwright; a second GitHub Actions job runs it beside
`verify` rather than after. Both are required to merge.
**Why not folded in:** `verify` is the pre-commit gate and takes seconds. The end-to-end
suite needs browser binaries and a production build, and a unit test failing should not have
to wait for Chromium to find that out.
**Cost:** two gates to remember instead of one, and `pnpm verify` passing no longer means
everything passes. CI is where that is enforced, which is where it was already enforced.


### One `PageShell`, two widths, and breakpoints at Tailwind's own `sm` and `lg`
**Decision:** every page renders into `app/shell.tsx`. `narrow` (`max-w-md`) is for the
pages that are a single form; `wide` grows `max-w-md` → `sm:max-w-2xl` → `lg:max-w-5xl`,
and the league and round pages become two columns at `lg`.
**Alternatives:** leaving the 448px column at every width, which is a defensible design for
a 3–5 person app; a container-query layout; a full design system.
**Why:** before M11 the column was written out by hand in eight places, so there was no
single place a breakpoint could go — the uniformity was an accident, not a decision. One
shell makes it a decision. `sm` (640) and `lg` (1024) are Tailwind's defaults, which puts a
768px tablet in the middle band and a 1280px laptop in the top one without inventing
numbers.
**Cost:** splitting a page into columns forces a source order, and the league page's is now
round-panel first, roster second — the reverse of what it was. That is a real change to the
phone layout, made deliberately: the round is the only thing on the page with a deadline on
it.

### The app has no `loading.tsx`; pages suspend inside themselves instead
**Decision:** no route-level `loading.tsx` anywhere. A page awaits its membership check,
then wraps its slow half in a `<Suspense>` with a skeleton.
**Why:** a `loading.tsx` wraps its own segment **and every route beneath it** in a Suspense
boundary, which makes those responses stream. A streamed response has already sent its
status line by the time `notFound()` runs, so a non-member got `200` with a 404 page inside
it — SPEC.md § Visibility rule 1 undone by a file in a different directory. See § Things we
got wrong.
**Alternatives:** a route group (`app/leagues/(list)/loading.tsx`) to scope the boundary
away from `[id]`, which works but leaves the trap armed for the next person; or doing the
membership check in a `layout.tsx`, which renders outside the boundary — correct, but it
duplicates the authorization decision and costs a second query per request.
**Cost:** the round page has no loading state at all. Its single read *is* its membership
check and everything on the page is downstream of it, so there is nothing left to defer.

### Nothing is indexable except `/about`
**Decision:** `robots: { index: false, follow: false }` in the root layout; `/about`
overrides it.
**Why:** SPEC.md § Out of scope rules out discoverable leagues, and the worst case is not a
league page in a search result — it is `/join/<code>`, which *is* the invite. A default of
"no" means a route added next milestone is private without anyone remembering.
**Cost:** Lighthouse scores its SEO category largely on indexability, so every page but
`/about` sits near 60 there. That is the setting working.

### `movieleague.club`, DNS at Cloudflare, mail from the apex
**Chosen:** the domain is registered at Cloudflare and **stays on Cloudflare's
nameservers** rather than moving to Vercel's; Vercel gets an apex `A` and a `www` `CNAME`,
both unproxied; Resend verifies the **apex**, and mail sends from
`Movie League <league@movieleague.club>`.
**Alternatives:** Vercel nameservers, which would put site and mail DNS in different
dashboards and make the next provider change a copy-out; and a sending subdomain
(`send.movieleague.club`), which is Resend's own documented best practice.
**Why the apex:** reputation segmentation protects the root domain from the fallout of bulk
sending. This app sends sign-in codes and round notifications to five people who asked for
them — there is no bulk campaign to quarantine, and the address matching the site exactly
is worth more here than a hedge against a risk we don't run. Revisit if this ever mails
anyone who did not join a league.
**Note:** Resend's `MX` and SPF records go on `send` even with an apex sender. That
subdomain is the bounce return path, not the From address, so it does not collide with
Cloudflare Email Routing unless that is turned on at the apex.
**Cost:** the unproxied records are load-bearing and silent when wrong. Vercel issues the
certificate over `/.well-known/acme-challenge`, so proxying the site records breaks renewal
rather than the first deploy — and Cloudflare rejects a proxied DKIM record outright with
error 1004. Both are written down in SETUP.md § 5 because neither announces itself.


## Things we got wrong

### Keyed three notifications on "the latest season" and "the current round", and lost two of them
**What happened:** `readTickLeague` read `results_published` and `season_ended` off the
league's *latest season*, and `round_cancelled` off the *current round*. Both are narrower
than the question being asked, and both lost an email at a boundary:

- a commissioner who reads the final results and immediately starts the next season makes the
  newest season one with no finalised round and no end date, so **both** emails stop being
  due — for a round and a season nobody has been told about. Results night is the likeliest
  moment for that sequence, not the least;
- `endSeasonEarly` leaves no running season, so `resolveCurrentRound` returns null and
  `round_cancelled` can never fire again. A commissioner who cancels a round and ends the
  season two minutes later takes the notice with them.

**Why it was the same mistake twice:** the first was found by reasoning through the season
boundary and fixed; the fix did not generalise to the third kind, which was found by the
pre-review a few minutes later, which reproduced it. All three are now read at the league
level, which is the question actually being asked.
**And it is the same mistake a third time.** DECISIONS already records
§ "The leaderboard shows the newest season that *has* a table", which is this shape exactly:
*a newest season is not a season with something to say.* Having written that sentence down
did not stop me writing the bug again three milestones later.

### Wrote notification copy that asserted facts it had not checked
**What happened:** two of the eleven emails stated things that were false for a league that
had taken a different legal path.
- `round_cancelled` said the round "never reached three films", which is the *expiry* case.
  `canCancelRound` lets the commissioner cancel throughout `submitting`, which includes a
  round that has three films and is waiting on a fourth member — and the kind deliberately
  covers both. A four-member league with three films in would have been told something
  plainly untrue about a round they had all submitted to.
- `season_ended` said "the lowest round is dropped where the season ran long enough for it".
  `drop_lowest` is a per-season choice the copy never consulted.
**Why:** both sentences were written from the shape of the data the fixture happened to have,
and the tests asserted on subject lines rather than bodies.
**Fix:** `round_cancelled` now says only what is true of both ways a round ends there, and
`season_ended` no longer explains a scoring rule at all — the standings page states it, next
to the table it was applied to. A scoring rule explained in an email is a scoring rule that
will be wrong the day it changes.

### Let the tick extend a round that had never opened
**What happened:** `persistExtension` guarded on `rounds.status = 'active'` and not on the
prompt. A replacement round sits unprompted until a commissioner writes one, but its planned
`original_submission_deadline` still goes by — so the derivation extended it, and the tick
stored the result. Reproduced by the pre-review: a replacement left alone for six weeks was
written `extension_count = 10`, and `setPrompt` then rebased all five timestamps and opened it
for real still carrying the ten.
**Why it was invisible:** nothing reads `extension_count` — it is write-only, by SPEC's own
design — so no behaviour changed and no test could fail. The first UI to render "extended 10
times" would have shown a lie.
**Fix:** `persistExtension` returns null for a round with no prompt, and `setPrompt` resets
`extension_count` as part of the rebase it already performs on every other column.

### Let drizzle-kit re-propose a statement a hand-written migration had already run
**What happened:** `pnpm db:generate` for M9's `notifications` table also emitted
`DROP INDEX "round_results_user_id_idx"` — an index migration 0009 had already dropped by
hand. Applied as generated, 0010 would have failed on every database that had run 0009, which
is all of them.
**Why:** drizzle-kit diffs against the newest *snapshot*, and a hand-written migration leaves
none. 0009 was hand-written, so the diff was taken against 0008's snapshot, which still
described the index.
**Fix:** the statement was deleted from 0010 and the deletion documented in the file, because
the next hand-written migration will cause it again. The snapshot 0010 writes is correct, so
the ghost does not survive into 0011.
**The general shape:** a generated migration is a *proposal*. Every one of 0001, 0002, 0006,
0008 and now 0010 needed reading before it was applied.

### Treated an applied migration as editable
**What happened:** M3 edited `0002_league_capacity.sql` after it had been applied to the live
project — a clearer exception message — on the assumption that drizzle would notice the file
had changed and re-run it. It does not. `drizzle-orm/pg-core/dialect.js` decides what to
apply with `Number(lastDbMigration.created_at) < migration.folderMillis`: it compares the
journal's `when` against the newest applied `created_at`, and **stores a hash it never
compares**. The edit was a no-op on the live project and would have taken effect only on a
fresh database.
**How it was caught:** by re-running `pnpm db:migrate` and then asking the live database what
the trigger actually said. It still printed the old message — the file and the deployed
function had silently diverged, which is worse than the cosmetic wording the edit was fixing.
**Fixed by:** reverting the file to exactly what was applied and marking it DO NOT EDIT, with
the reason stated in the file rather than only here.
**The rule:** an applied migration is immutable. Changes go in a new migration, including
changes that look purely cosmetic — a `CREATE OR REPLACE FUNCTION` body is not cosmetic, it
is the thing running in production.

### Claimed skipping was strictly dominated by ranking last
**Wrong because:** that only holds for a *full* ballot. On a partial ballot, "last place" is
still a high-value position — rank one film of four and the next one down gets 3 points, not 1.
So skipping denied real points at a flat cost of 1. The (biased) check in use at the time
flagged 12 such cases, which is what prompted the change. Do not confuse that 12 with the 12
in SPEC.md's all-cases table — the latter is the penalty-**2**, 3-film figure from the
*corrected* search, an unrelated measurement that happens to share the number.
**Fix:** skip penalty raised to 2.

### Claimed a 5-round minimum would eliminate the commissioner extension exploit
**Wrong because:** it only removed the half caused by the drop rule switching on retroactively.
The simulation showed most of the advantage was simpler and unaffected — **a commissioner who
is losing can just play another round**, and the option value alone is worth ~6.6 points of
win rate. Corrected in the same conversation.
**Resolution:** accepted as a trust assumption, not fixed.

### Claimed penalty 2 "closed the skip loophole", on a biased test
**Wrong because:** the exhaustive check only enumerated the *focal voter's* ballot. Every
other voter was fixed to a full ballot that happened to rank the focal player's film **first**,
handing them a near-maximal score — exactly the condition under which the violation cannot
occur. Varying all voters' ballots found violations at **every** penalty value, and showed
penalty 3 is worse than penalty 2 rather than better — measured at floor 1, all cases, 1.7×
worse in 4-film rounds (11,415 vs 6,633) and 2.8× worse in 5-film (210,976 vs 75,813).
**Found by:** the read-only doc audit, which checked the stated inequality by hand against a
5-film round and found it failed at `K = 0`. The audit was right and the claim was wrong.
**Fix:** restated the invariant in its true form ("ranking never lowers your own score", which
does hold universally), documented the margin anomaly honestly, and re-derived the penalty
choice as "minimises" rather than "eliminates".
**Lesson:** an exhaustive search is only exhaustive over the dimensions you actually vary.
Fixing the other agents to a convenient configuration is the easiest way to prove something
false.

### Quoted floor-1 5-film figures from a different, smaller sample than the floor-0 ones
**Wrong because:** regenerating the whole table at a uniform 2,000,000 configurations
reproduced every *exhaustive* figure in this file exactly — 1,620, 5,013, 6,633 and 11,415 at
floor 1, 882 and 5,325 at floor 0 — which proves the search definition was right. But the
*sampled* 5-film floor-1 numbers all came out about 6× larger: 5,962 → **36,094**,
12,792 → **75,813**, 33,333 → **210,976**. A consistent ~6× factor across three independent
measurements is a sample-size difference, not a bug; the floor-1 work was done before the
sample was standardised at 2,000,000, and the size was never written down.
**What survives:** every conclusion. Moving the floor from 1 to 0 still collapses
non-forfeiture violations (4-film 1,620 → 0, 5-film 36,094 → 14,940), and penalty 3 is still
worse than penalty 2 at floor 1 on both sizes.
**Lesson:** "seeded sample" is not a method. The sample *size* is as much a part of the
measurement as the seed, and two numbers quoted in one sentence need to come from one run.

### Published an ordering-equivalence test that compared the wrong population
**Wrong because:** the test ranked non-participants (fixed at 0) alongside participants
(shifted by a constant), so a uniform shift appeared to reorder the table. It reported the two
point scales as "genuinely different systems" when they are identical.
**Fix:** restricted the comparison to players with a film in the round. Result went from
41,939 apparent differences to **0**.
**Lesson:** when a result contradicts a proof, suspect the test before discarding the proof.

### Trusted `onlyBuiltDependencies` to approve a build script under pnpm 12
**Wrong because:** pnpm 11 removed that setting and reads it as **nothing, with no warning**.
`pnpm config list` even echoes it back, so it looks configured. Every install kept failing
with `ERR_PNPM_IGNORED_BUILDS` naming the exact package that had supposedly been approved —
including `pnpm install --force`, which looks like it should re-evaluate and does not.
**Fix:** `allowBuilds: { esbuild: true }`, a map rather than a list, in `pnpm-workspace.yaml`.

### Asserted on Drizzle's error message instead of its cause
**Wrong because:** Drizzle wraps a driver error as `Failed query: <the entire statement>` and
puts the real one on `cause`. `rejects.toThrow(/invite_code/)` therefore matched the column
name **inside the quoted SQL**, so the test passed whether the unique constraint fired or the
insert succeeded and something unrelated threw afterwards. One constraint test in
`packages/db` was green for exactly that reason before it was noticed.
**Fix:** `testing/rejection.ts` returns the cause and only the cause, so the statement text
can never satisfy an assertion.

### Set a `casing` convention in drizzle-kit but not in `drizzle()`
**Wrong because:** the option has to be given in both places. With it only in
`drizzle.config.ts`, the generated DDL was correct snake_case and every runtime query asked
for a camelCase column that had never been created — a schema that builds cleanly and whose
first query fails.
**Fix:** every column is named explicitly in `schema.ts` and the option is set nowhere, so
there is one source of truth instead of two that must agree.

### Hardcoded `type: 'email'` when verifying a sign-in code
**Wrong because:** `signInWithOtp` issues two different token types and does not say which.
A returning member gets an email OTP, verified with `type: 'email'`. A brand-new address
gets its account created by the same call, so Supabase sends the **Confirm sign up** email
and issues a *signup* token, which `'email'` rejects. The result was that every member's
first ever sign-in failed, and only the first -- the one path nobody can skip.
**Why the tests missed it:** they mock Supabase, and the mock ignored the `type` argument
entirely, so it accepted whatever the route sent. A mock that does not model the thing the
code gets wrong cannot fail. It now takes the argument and answers differently per type,
and that test fails against the old route.
**Found:** against the live project, by reading which token column Supabase populated
(`auth.users.confirmation_token`), after two correct codes were rejected.
**Fix:** try `'email'`, then `'signup'`. A rejected attempt does not consume the token, so
the cost is one extra round trip on a first sign-in only.

### Hardcoded the sign-in code at 6 digits
**Wrong because:** Supabase lets a project choose any OTP length from 6 to 10, in a
dashboard setting no one reading the code can see. SPEC.md says 6 and 6 is the default, so
6 went into the API's regex, the input's `maxLength`, its `pattern`, and three labels. The
project was configured for 8. Every real code was rejected before Supabase ever saw it,
and the input would not let an 8-digit code be typed in the first place — so it presented
as "the code is wrong", which is the one explanation that was never true.
**Found by the user**, reading the email. Three rounds of my own debugging had gone to
SMTP, DNS and token types without once checking what the message actually contained.
**Fix:** accept the whole 6–10 range. The length check exists only to reject rubbish
before spending a network call; Supabase is the authority on whether a code is right and
needs no help saying no. SETUP.md now names the setting and still recommends 6, to match
SPEC.md.
**The general lesson:** this is the fourth failure in one evening caused by a dashboard
value the repository cannot see — key names, SMTP host, template choice, OTP length. Where
a setting can vary, accept the range rather than pinning the default, and make the
mismatch loud rather than fatal.

### Gated "add a round" on the wrong number
**What happened:** `canAppendRound` took the count of *counting rounds* and compared it to 8.
SPEC.md § Season lifecycle says "Adding a round updates `planned_rounds`; attempting to exceed 8
is rejected" — the cap is on `planned_rounds`. Gating on the other number let a 6-round season
be appended to repeatedly, driving `planned_rounds` to 13, where the CHECK constraint refused it.
**How it was caught:** a database test, which failed with a constraint violation rather than a
refusal. The symptom was a 500 from a check constraint, which is what a missing application rule
looks like from the outside.
**Fixed by:** gating on `planned_rounds`. `countCountingRounds` still exists — the standings and
the league page both want it — and now says in its own doc comment that it is not the gate.
**The rule:** when a spec sentence names a column, check that column. Two plausible numbers that
agree in the common case will diverge exactly where the rules get interesting.

### Probed for an ambiguous wall time on only one side of the transition
**What happened:** `fromWallTime` read the offset near its guess and corrected once. For a wall
time that happens twice, the guess and its correction can both land on the *same* side of the
transition, so the search converged on a valid instant that happened to be the **later** of the
two — the opposite of the stated policy, with no symptom at all.
**How it was caught:** the Lord Howe fall-back test, which exists because its transition is
thirty minutes rather than an hour. New York's version of the same test passed throughout.
**Fixed by:** sampling the offset a day either side of the pivot, so both candidate instants are
always in hand before either is chosen.
**The rule:** a conversion that *converges* is not the same as a conversion that is *right*. When
two answers are both valid, an algorithm that stops at the first one it finds has no opinion
about which — so state the tie-break and then test that it is what actually happens.

### Wrote a rule that could never fire, and believed it
**What happened:** `deadlineAfter` was documented as "if the deadline lands at or before the
anchor, push a day", with a claim that this stopped a season started at 23:00 getting a 2d21h
submission window. For any duration of a day or more the condition is unreachable, so the clause
did nothing and the claim was false.
**How it was caught:** the test asserting the 23:00 case, which failed on the first run.
**Fixed by:** deciding the behaviour on its merits instead of patching the clause — the plain
rule stands, and the up-to-four-hour shortfall is now documented and bounded by a test that
sweeps every start hour.
**The rule:** a guard whose condition cannot hold is not a conservative guard, it is a comment
that lies. Writing the test first is what made the difference; the comment had already shipped
in my own head as fact.

### Showed the commissioner buttons that could not work
**What happened:** the league page rendered Remove beside every member, and the hand-over and
leave controls, whenever the viewer was the commissioner — regardless of whether a season was
running. The API refused all three with 409 `season_underway`, so nothing could happen, but the
page said otherwise.
**How it was caught:** the live run, and only the live run. M3 could never produce a locked
roster, so that state had never been rendered by anyone.
**Fixed by:** asking `rosterIsOpen`, the same core predicate the routes consult, instead of
re-deriving the condition in JSX.
**The rule:** this is the second bug of exactly this shape — M1's "you are the {myRole}" was the
first. Both were states no earlier milestone could reach, so neither had ever been looked at. The
general form: **when a milestone makes a new state reachable, go and look at every page that can
now render it**, because no existing test covers a state that could not previously exist.

### Compared an unnormalised wall time against a normalised one
**What happened:** `addLocalDays` and `deadlineAfter` build their target by adding to the
`day` field — `{month: 2, day: 42}` — because `Date.UTC` carries it anyway. `fromWallTime`
then round-tripped its candidate instants and compared them against those *raw* fields.
`toWallTime` only ever answers in carried form, so the comparison could never be true. Any
time a DST transition sat within a day of the target, the function fell through to its gap
branch and converted with the pre-transition offset: **every deadline across a boundary
landed at 21:00 instead of 20:00**, including the 30-day backstop, which overflows a month
almost every time.
**How it was caught:** the pre-review subagent, by executing the module rather than reading
it. Not by the DST tests — all three missed it by accident. One stayed inside a single month
(1 March + 21 days = 22 March), and the others overflowed but landed a week clear of the
transition, so the early return for "no transition nearby" handled them. The two conditions
required to trigger it never coincided in any test.
**Fixed by:** normalising the input at the top of `fromWallTime`, and replacing the
hand-picked DST fixtures with a sweep over every start day of four DST months in two zones
with different shift widths. Six of its nine cases fail against the old code.
**The rule:** a handful of hand-picked dates is not a DST test. The interesting cases are
where *two* conditions coincide, and hand-picking reliably finds neither-or-one. When the
input space is this small — a month of start dates — sweep it. The same lesson M2 learned
about ballots, in a different costume.

### Took "the latest round" to mean the current one
**What happened:** `resolveCurrentRound` picked the highest-indexed live round. That is right
for a replacement, which always has a higher index than the round it replaces, and wrong for
an appended round — so pressing "add a round to the season" abandoned the round the league was
playing and opened two at once.
**How it was caught:** the pre-review subagent. No test covered the current round *after* an
append; both append tests asserted only the row that came back.
**The rule:** when one function serves two callers whose shapes happen to agree, the agreement
is a coincidence until something tests the case where they differ. "Highest index" and "the one
being played" are the same number right up to the moment they are not.

### Wrote a bundle check that searched for its own placeholders
**What happened:** `scripts/check-client-bundle.mjs` built the app and grepped `.next/static`
for each secret's value — taking the values from `process.env`, and falling back to a
placeholder when a variable was unset. Run locally, `process.env` held none of them, so it
searched for its placeholders; `next build`, meanwhile, loads `.env.local` by itself and
inlined the **real** values. The check reported "none present" against a bundle containing the
TMDB token.
**How it was caught:** by planting a leak before trusting the check. A throwaway client
component rendering `process.env.NEXT_PUBLIC_LEAK_PROBE`, built with the probe set to the real
token, walked straight past it. The script now reads `.env.local` the same way Next does, and
fails the planted leak.
**The rule:** a check that can only fail is worth nothing until it has actually failed. Prove
the alarm works by setting off the alarm — the same discipline M0 used for CI, where a broken
type, a lint error and a failing test each got a throwaway commit. It is worth more here than
anywhere: a security check that quietly passes is indistinguishable from a secure system right
up to the moment it is not.

### Put the click-through warning below twenty search results
**What happened:** the overlap warning and the error message rendered after the results list.
TMDB returns twenty results, so a member who picked the first one saw the page do nothing, and
the thing it was waiting for was a screen and a half further down.
**How it was caught:** driving the real UI. Every test passed — the API returned exactly the
right 409 with exactly the right overlaps — because a test reads a response and a person reads
a screen.
**The rule:** this is the third bug of this shape, after M1's "you are the member" and M4's
commissioner buttons that could not work. The general form is *the API is right and the page is
a lie*, and no API test can see it. The answer to an action belongs where the action was, not
where the DOM happens to put it.

### Printed "set 20:00" beside a deadline that was not at 20:00
**What happened:** the round panel annotates every deadline with "· set 20:00 <league zone>",
which is true of every deadline the duration template generates. A round that closes early
measures its chain from the moment the last member submitted, so the live run produced "Voting
opens Sun, Jan 17, 7:39 PM · set 20:00 America/New York".
**How it was caught:** the same live run, one screen after the early close was proved to work.
The feature was right; the sentence next to it was left over from the world before the feature.
**The rule:** a constant in the copy is an assertion about the data, and adding a code path
that breaks it does not update the copy. `isAtDeadlineHour` asks the calendar instead, so the
note can only appear when it is true. Worth checking every other hardcoded fact in the UI when
a new path reaches it.

### Planned an appended round from a column whose meaning had just changed
**What happened:** `chainEnd` read the previous round's stored `voting_closes_at` to decide
when an appended round opens. That was exact until M5 made the column a floor at
`opens_at` + 25 local days, three days before a healthy round's effective close at +28 — so
"add a round to the season" opened round 2 while round 1 was still voting, against a SPEC whose
first sentence about rounds is that they never overlap.
**How it was caught:** the pre-review subagent. The test that covered this asserted
`added.opensAt === roundOne.votingClosesAt` — the very column whose meaning changed — so it
passed on both sides of the regression, and one web test had been running every already-played
case against two simultaneously open rounds without noticing.
**The rule:** changing what a column *means* is a change to every reader of it, and a test that
compares two values from the same side of the change cannot see it. The test now asserts round
1's **phase** at the instant round 2 opens, which is what SPEC actually says — a property, not
a coincidence between two numbers. When a stored value stops being the thing it was named
after, grep for its readers before trusting the suite.

### Guarded the round's three-film minimum with a check and then a bare delete
**What happened:** `DELETE /api/rounds/:id/submission` checked `canWithdrawSubmission` against
a count read earlier in the request, then issued an unguarded `DELETE`. A third film committing
between the two dropped a round that had just reached three — and, in a league of three, had
already early-closed into `watching` with the lineup revealed — back to two films and back into
`submitting`.
**How it was caught:** the pre-review subagent, by noticing that every *other* guarded write in
`packages/db` takes a row lock and this one did not.
**The rule:** "the route checks it first" is a better error message, never an invariant. If a
rule is what makes something else monotone — and SPEC.md names this one as one of three facts
that make the early close as stable as a stored timestamp — the database has to hold it, in the
same transaction as the write it guards.

### Cut off SPEC's own placeholder at 375px
**What happened:** SPEC.md § Watch fixes the mark-watched placeholder word for word: *"One line
is plenty — even just 'watched'. If you haven't seen it, leave this blank."* It went in as the
input's `placeholder`, which is correct on a desktop and, at 375px, renders as "One line is
plenty — even just 'watche". The half that disappears is the half that tells a member how to
say they have **not** seen the film — the only place in the app that explains it.
**How it was caught:** rendering the real page in a 375×812 iframe during the live run. Every
test passed; the string was in the DOM, exactly as SPEC wrote it.
**The rule:** this is the second bug of this shape in two milestones, after M5's overlap warning
rendered below twenty search results. *Copy that is in the DOM is not copy that is on the
screen.* A string that carries an instruction belongs somewhere that wraps — a hint under the
field — and the placeholder gets the short version. Mobile-first means reading the page at
375px, not just checking it does not overflow.

### Wrote "a film picked again is re-cached" three times, and never checked
**What happened:** `cacheFilm` is an upsert, and its docstring said "every submission of a
film goes through here, and TMDB's data moves". Its only call site reads the cache first and
calls it **only on a miss**, so a film was fetched once and never again: `cached_at` never
advanced, the conflict branch was reachable in production only by two members racing on the
same uncached film, and the ageing rule the docstring anticipated had nothing to read. M6
then leaned on the same false claim twice more, in the migration and in its test, to argue
that a one-name `top_cast` backfill was temporary. It was permanent.
**How it was caught:** the pre-review subagent, by grepping for the call sites of a function
whose comment described behaviour at a call site it had not read.
**The rule:** a comment about what *callers* do is a claim about code this file cannot see,
and nothing typechecks it. The three statements had drifted apart from the one call site over
two milestones and all still read as true. When a docstring describes a caller's behaviour,
either name the caller so a grep can check it, or write a test that makes the claim fail out
loud — the fix here was both: `filmCacheIsStale` in core, and tests that pin the fresh path
making no TMDB call and the stale path making one.

### Wrote a season fixture that depended on an early close, and stalled on the quiet member
**What happened:** M8's full-season test plays four rounds by submitting, balloting and then
advancing the clock far enough for the round to close. The first version advanced 22 days —
past the watching window but a long way short of the voting deadline — on the assumption that
the ballots would close each round early. Round 3 has a member who deliberately *does not*
vote, which is the case the round exists to cover, so nothing closed early, the round stayed
in `voting`, and `playRound` then submitted round 4's films into round 3 and failed on a
duplicate ballot.
**How it was caught:** by the test failing loudly, which is luck of a kind — it failed on
`castBallot` rather than on an assertion. Had the fixture skipped a member whose vote did not
matter to the expected table, the season would have scored three rounds while claiming four
and the hand-computed totals would simply have been wrong.
**Fixed by:** advancing past the voting *deadline* every round, so the clock closes it whether
or not everyone voted — with 26 fixed days rather than 25 local ones, because four rounds run
the fixture past the March DST change, where 25 local days is an hour short of 25 × 24.
**The rule:** a fixture that relies on an early close is a fixture that silently stops
advancing the moment it models somebody disengaging — which is most of the interesting cases.
Drive the deadline; let the early close be its own test.

### Built the end-to-end database on a Postgres-wire emulator, and spent a day blaming the app
**What happened:** M10's first database fixture served PGlite over `@electric-sql/pglite-socket`,
so the built server could reach the same in-WASM Postgres the database tests use. Short API
requests worked. Anything that made more than a couple of queries — every page — failed with
`write CONNECTION_DESTROYED`, and the page rendered "a server error occurred". The fault was
in the bridge: `postgres-js` runs with `prepare: false` and pipelines
Parse/Bind/Describe/Execute/Sync into a single write, and the bridge framed that buffer into
separate messages and answered the trailing `Sync` with **nothing**, where Postgres always
answers `ReadyForQuery`. The driver waited for a message that was never coming, then sent
`Terminate`.
**Why it took so long:** every symptom pointed at the application. A 500 on `/leagues` and a
200 on `/api/auth/verify` is exactly what a bug in a page would look like. Two wrong turns
followed from that: the socket server's connection cap was raised from its default of one,
which replaced a clean refusal with two connections clobbering each other's *unnamed*
prepared statement (`26000`, intermittently, only under concurrency); and the failure was
read as a pipelining problem, which a standalone reproduction disproved in two minutes.
**What actually found it:** the server's own debug log, which showed a 5-byte message
answered with 0 bytes immediately before the socket closed. Reading the wire is what ended
it; reading stack traces had not.
**One real bug fell out of it:** `lib/db.ts` held its pool in a module-level `let`, which is
one connection per *bundle* — Next splits server code into several — rather than one per
process. `max: 1` was quietly `max: 1 × however many chunks`. It is on `globalThis` now. On
Supabase that is invisible until the pooler's connection limit is reached.
**The rule:** when a test harness emulates a protocol, a failure in the system under test is
not evidence about the system under test. Reproduce against the emulator alone before
believing anything it tells you — and prefer the real server when there is a way to run one
without a daemon, which there was.

### Wrote a Playwright helper that asked whether a step had rendered
**What happened:** the sign-in helper submits the code, then has to tell a first sign-in
(which asks for a display name) from a returning one (which goes straight on). It asked
`await nameField.isVisible()`. That resolves against the DOM as it is *now*, and the verify
request was still in flight, so the answer was "no" every single time — including for brand
new addresses. Every sign-in then waited two minutes for a navigation that was never coming,
and five specs failed with a timeout pointing at a line that was not the problem.
**Fixed by:** racing the two outcomes — the name field becoming visible, or the URL leaving
`/sign-in` — and acting on whichever lands.
**The rule:** in Playwright, `isVisible()` and `isEnabled()` are the only methods that do not
wait, which makes them exactly the wrong tool for "which of these two things happened". Wait
for a specific outcome, or race the outcomes; never ask.

### Put a `loading.tsx` at `app/leagues/` and turned every private league into a 200
**What happened:** M11 added route-level loading skeletons, one of them at
`app/leagues/loading.tsx`. A loading file wraps its own segment **and every route beneath
it** in a Suspense boundary, so `/leagues/:id` and `/leagues/:id/seasons` began streaming —
and a streamed response has sent its status line long before the page component finishes.
`notFound()` could no longer set the status. A signed-in stranger asking for somebody
else's league got **200 OK** with our "Nothing here" page inside it.
**Why it was nearly invisible:** the page looked exactly right. The league's name was not
disclosed, the words on the screen were the 404's own, and every API route still answered
404. Only the HTTP status was wrong, and only for the pages — which is precisely what
SPEC.md § Visibility rule 1 is specific about, and precisely what `non-member.spec.ts`
asserts on rather than asserting on the copy.
**Worse:** the file that broke it was in a different directory from either page it broke.
Nothing in `app/leagues/[id]/page.tsx` changed; its `notFound()` was still there, still
reached, still correct.
**Fix:** no `loading.tsx` in this app at all. Pages await their membership check and then
suspend their slow half, which keeps the status open until the gate has decided. The
seasons archive — the one league URL no spec was checking — is now in the 404 list too.
**The rule:** in the App Router, `notFound()` sets a status only while the response is
uncommitted, and *anything* that starts a stream commits it. A security property expressed
as an HTTP status can be undone by a file that neither mentions it nor sits near it, so the
test has to assert the status and not the page.

### Shipped a second "round chat is coming in v2" on the league page
**What happened:** the league page's round panel carried the placeholder, and so did the
round view. SPEC.md § Out of scope asks for it in the round view; two copies within one
screen of each other is the same duplication M10 found with the member count, and it
survived because nothing asserts on a line that is only decoration.
**Fix:** the round view keeps it; the league panel does not. `/about` says it once more, in
the "not here yet" list where somebody reading about the app will look.

### The driver pipelined queries the pooler could not take, and production hung for 300 seconds
**What happened:** `/leagues` stopped loading in production. The page shell rendered, the
skeletons pulsed, and nothing ever replaced them — no error page, no console message, no
log line until Vercel killed the function with `Task timed out after 300 seconds`.

Everything that made it hard to see was a consequence of *where* it broke. Route handlers
were fine, so `POST /api/leagues` really did create the league and the scheduler tick really
did return `200` every five minutes — which argued convincingly that the database was
healthy, and it was: 19 of 60 connections, every query under a millisecond,
`pg_stat_statements` showing the page's four queries completing on the one load that
worked.

The difference was concurrency. A route handler awaits one query at a time. A page that
reads the database from two `<Suspense>` boundaries issues two at once — and **postgres-js
pipelines concurrent queries onto a single connection**, while Supabase's transaction-mode
pooler does not support pipelining. Supavisor never answers the second query. Nothing errors,
nothing times out at the driver, and the render waits forever.

Measured against the live pooler rather than reasoned about, which is the only reason the
first fix was rejected:

| driver | pool | concurrent | result |
|---|---|---|---|
| postgres-js | 1 | 1 | 234 ms |
| postgres-js | 1 | 2 | hangs |
| postgres-js | 3 | 6 | hangs |
| postgres-js | 10 | 40 | hangs |
| node-postgres | 1 | 20 | 763 ms |
| node-postgres | 3 | 40 | 610 ms |

**The obvious fix was wrong.** Raising `max` looks like it works — `max: 3` passes three
concurrent queries — but it only moves the cliff to wherever the pool runs out. Four of
those rows exist because the knob was tested before being believed.

**Fix:** `createDb` uses **node-postgres**, which queues extra queries per connection
instead of pipelining them, so the pooler only ever has one query per connection in flight.
`prepare: false` went with postgres-js: node-postgres sends unnamed statements unless a
query is given a name, and drizzle does not give it one. `migrate.ts` and
`testing/postgres.ts` keep postgres-js deliberately — neither goes through the transaction
pooler, and both are strictly sequential.

**Why no test caught it, and what now does.** The unit suites run on PGlite and the
end-to-end suite runs against a Postgres of its own. Neither is behind a pooler, and the
pooler is the only thing that breaks — so this was invisible to a green `pnpm verify` and a
green Playwright run, and would have stayed invisible. `pnpm check:pooler` runs the table
above against a real `DATABASE_URL`. It is a manual check because it needs a live database,
and it is the thing to run after touching the driver, the pool, or the connection string.

**The lesson worth keeping:** a managed pooler is not a transparent proxy. It is a different
database as far as the wire protocol is concerned, and "works locally against real Postgres"
proves nothing about it. The failure also had no error to find — the only artifacts were a
300-second function timeout and a page of grey boxes, which is what a protocol-level stall
looks like from the outside.

### Shipping two Suspense boundaries on one page is what exposed it
**What happened:** the display-name section added a second `<Suspense>` to `/leagues`,
beside the league list. That made the page's two reads concurrent for the first time, which
is what met the pooler bug above. The change was correct and stayed; the driver was wrong.
**Worth saying plainly:** the bug was latent from M1 and the beta would have found it the
first time any page read two things at once. Finding it on a page nobody but the author had
loaded was luck in the right direction.

### A missing API key was reported to the member as "TMDB is down"

**What happened:** The first person to use the deployed app got as far as picking a film
and no further. Every search answered `503` with "Film search is unavailable right now.
Try again in a minute." They tried again in a minute. It said the same thing.

TMDB was fine. `lib/tmdb.ts` read the token *inside* the `try` wrapping `fetch`:

```ts
try {
  response = await fetch(url.href, {
    headers: { authorization: `Bearer ${tmdbReadAccessToken()}` },   // throws here
    ...
} catch (error) {
  throw new TmdbError(`TMDB could not be reached: ${(error as Error).message}`)
}
```

`tmdbReadAccessToken()` throws `TMDB_READ_ACCESS_TOKEN is not set` when the variable is
missing. Thrown there, it was caught by the handler for "the network failed", rewrapped as
a `TmdbError`, and every one of the three routes that catches a `TmdbError` turns it into
the 503 above. A deployment missing a variable was indistinguishable, from the outside,
from an upstream outage — and the two want opposite responses: one is waited out, the other
is fixed by a person.

**What made it cost an evening** was the second half: **nothing logged it.** Three routes
caught `TmdbError` and all three discarded it. A feature that had never once worked in
production produced an empty log, so there was nothing to read and no reason to suspect
configuration over TMDB.

**The fix, in two parts.** The token is read before the `try`, so a missing one stays a
plain `Error`, reaches the route's `throw error`, and becomes a 500 that Next logs with its
cause. And every `TmdbError` is now raised through one `failed()` helper that
`console.error`s on the way out — naming the path, never the member's query and never the
token. `lib/notifier.ts` had been doing exactly this for Resend since M9; the TMDB client
was the one outbound call in the app with no such line.

**The rule:** a `catch` around an I/O call must contain only the I/O call. Anything else
inside it gets reported as the failure of the thing being guarded. And an error that a
route converts into a fixed sentence for a user must be logged before it is converted — the
sentence is for the member, and the operator needs the part the sentence throws away.

### Wrote all N rounds up front, and nearly shipped two rounds open at once

Not a shipped bug — caught while designing beta's "set all the rounds before the season
starts" — but recorded because the wrong answer is the obvious one.

The ask is simple: let a commissioner word the whole season on the Sunday they set it up,
instead of being emailed once a month. The obvious implementation is to have `startSeason`
insert all `planned_rounds` rounds instead of just round 1, each carrying its prompt.

It does not survive `roundPhase`, which is pure and sees one round:

```ts
if (state.prompt === null) return 'scheduled'
if (now.getTime() < state.times.opensAt.getTime()) return 'scheduled'
```

A round with a prompt is `scheduled` **only** while `now < opens_at`. Today that is always
true for an unreached round, because `appendRound` plans from `chainEnd` and
`openNextRound` rebases the next round as each one finalises. But `openNextRound` rebases
**the next round only** — rounds 3..N keep the placeholder timestamps they were written
with. Extend round 1 by a week (which SPEC.md § Short rounds explicitly provides for) and
the live chain slides past those placeholders. Round 3's `opens_at` then falls inside round
2's window, and round 3 derives as `submitting` — a second open round, accepting films,
with a deadline nobody set.

This is already latent in `POST /api/seasons/:id/rounds`, which accepts a prompt on an
appended round. It is unreachable only because no UI exposes a future round's id. The
feature would have exposed every one of them.

**So the prompts wait on the season instead,** in `seasons.planned_prompts`: a queue of
prompts for rounds that do not exist yet, oldest first, popped by `openNextRound` as each
round is written or rebased — and only when that round has no prompt of its own, so a
decision already taken is never overwritten by a plan. Rounds still materialise one at a
time. Phase derivation is not touched at all, which is the point: the feature is a column
and a pop, not a change to the rule every deadline in the app is derived from.

The behaviour it replaces is still there underneath. A queue that runs dry leaves the next
round unworded, and SPEC.md § Edge cases takes over exactly as before — "season stalls in
`scheduled`; commissioner emailed daily until a prompt is set". What changed is that this
is now something a commissioner chooses rather than the only thing on offer.

**Rejected along the way:** a `prompt` column on a *scheduled placeholder* round with a
null `opens_at`. It works, and it means teaching `roundPhase` that a null `opens_at` is
`scheduled` — a third way for a round to be scheduled, in the one function whose
exhaustiveness the whole scheduler rests on. A column on `seasons` costs the derivation
nothing.

### Put the account menu in the shell, and nearly shipped the database to the browser

Beta found three capabilities with no UI: there was no sign-out anywhere in the repo,
`/join` and `/join/[code]` had worked since M3 but were linked from nothing, and the
display-name form sat at the bottom of `/leagues` under the create-a-league form. All three
wanted the same home — the empty right-hand side of the header in `app/shell.tsx`.

The menu shows "Signed in as Ada", so the first version awaited `getProfile` in
`SiteHeader`. `client-boundary.test.ts` failed with four offences, the first being
`shell.tsx imports @/lib/db, and it holds the database connection`.

`shell.tsx` *looks* like a Server Component and is not always one. `app/error.tsx` and
`app/sign-in/sign-in-form.tsx` are both `'use client'` and both render `PageShell` — which
makes it a module the browser downloads. A `getDb()` call in it would have gone into the
client bundle to render a subtitle.

**The menu asks `GET /api/me` instead**, on first open rather than on mount, so a closed
menu costs nothing. Which is the architecture rule doing its job rather than being worked
around: "the web app calls an API that a mobile app could also call" — and a client
component is exactly the thing that has to.

**The rule:** "is this a Server Component?" is not a property of a file. It is a property of
every path that reaches it, and a shared layout component is reached from both sides.

### Took the round lock before the season lock, and closed an ABBA cycle by accident

Found by the pre-review subagent, which is the second time that step has earned itself.

`finaliseRound` locks the round row first — deliberately, because DECISIONS.md
§ "M8 must take the same row lock `castBallot` takes" says it must be *that* row and not
the season or the league. The prompt queue then had it take `seasons FOR UPDATE` on the
way out, to pop the head of `planned_prompts`.

`endSeasonEarly` takes the two in the other order: `seasons FOR UPDATE`, then every active
round of that season. So does `appendRound`, which locks the season and inserts. That is an
ABBA cycle and therefore `40P01 deadlock detected`, and because finalisation is **lazy** —
it fires from a GET, on whichever member happens to load a page — the loser surfaces as a
500 on somebody's render rather than as a failed POST.

It was already latent before this change. `endSeasonRow`'s `UPDATE seasons` takes the same
lock, and it is reached on the last round of a season. What the queue did was widen it from
one finalisation per season to **every finalisation that opens a round**, which is nearly
all of them.

**The fix is an ordering, not a lock removed.** `finaliseRound` now reads the round's
`season_id` without a lock — used for nothing but deciding which season row to take — then
locks the season, then locks the round. `castBallot` never locks a season at all, so
putting one above the round lock closes a cycle rather than opening one, and the pairing
M8 cared about is untouched.

**And the first version of this fix only moved the cycle**, which the review of the review
caught. `cancelRound` locks the round and then calls `appendRoundRow`, which INSERTs a row
carrying `rounds.season_id` — and Postgres takes `FOR KEY SHARE` on the parent `seasons`
row to enforce that foreign key. `FOR KEY SHARE` conflicts with `FOR UPDATE`. So
`cancelRound`'s real order was `rounds → seasons` with **nothing in the source naming the
second lock**, and seasons-first `finaliseRound` now deadlocked against *it* instead of
against `endSeasonEarly`. `cancelRound` takes the season up front too now, and the lock its
insert needs is then already held.

The audit that found it is worth keeping: every transaction in `packages/db` takes
`leagues → seasons → rounds → submissions/votes`, with `league_members → leagues` on the
roster side, which never meets the first chain. `setPrompt` and `extendDeadline` lock
rounds alone and insert nothing, so they are not in the cycle despite looking like
`cancelRound`.

**The rule:** a lock order is a property of the whole package, and a function that takes
one new lock has changed it — *including the locks nobody wrote down.* An `INSERT` of a
child row takes a lock on its parent, so a foreign key is a lock-ordering constraint that
does not appear in the source. There was no written order to check this against, which is
why it was available to be got wrong twice; there is one now.

### Let a stale page overwrite the prompt queue

Same review, same feature. `PATCH /api/seasons/:id` wrote the list the client sent, over
whatever was there.

`takeNextPrompt` guards the queue with a row lock, and the comment above it says what the
lock is for: two transactions must not read the same head and both take it, "which would
skip a prompt and shift every later round's by one, a corruption nothing downstream could
detect because every prompt is a plausible prompt for every round."

A row lock cannot see a stale client. Finalisation is lazy, so the head of the queue is
taken on some member's page load, at a moment the commissioner's open browser tab knows
nothing about. Their page rendered `['b', 'c']`; round N+1 took `'b'`; they press Save; the
queue is `['b', 'c']` again and the league plays `'b'` twice. The hazard the lock exists to
prevent, arriving through the one door the lock does not cover.

**So the write is a compare-and-swap.** The client sends `expectedPrompts` — the list it was
rendered with, not its draft — and `setPlannedPrompts` refuses inside the transaction if the
stored array has moved. A lost swap is `409 prompts_moved_on`, telling the member to reload,
because a retry that silently re-sent would overwrite in exactly the same way.

**And the first version of that fix did not work either**, for a reason that is worth more
than the fix: `RoundsAhead` seeded its draft from the prop with `useState`, whose
initialiser runs once. Five components on the league page call `router.refresh()`, and a
refresh re-renders with a *new* `prompts` prop while the draft survives — so the form held
the old list and sent a *fresh* `expectedPrompts` beside it. The swap compared new against
new, matched, and wrote the stale draft back. The guard was defeated by the component it
was guarding, and the server could not see it, because the client had handed it a correct
answer to the wrong question.

The component is now keyed on the queue's contents, so a queue that moves remounts it and
reseeds the draft from what the server actually holds. A queue that has not moved keeps the
same key, so typing survives every refresh that did not invalidate it.

**The rules.** A row lock protects a value between a read and a write *in one transaction*.
It says nothing about a value a human has been looking at since a page render; whole-object
writes from a form need a version, and "the thing you were shown" is the cheapest one when
the object is small. And a compare-and-swap is only as good as the freshness of **both**
halves — sending a current `expected` alongside a stale payload is worse than sending
neither, because it converts a detectable conflict into a silent overwrite.
