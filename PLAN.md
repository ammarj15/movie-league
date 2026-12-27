# Movie League — Build Plan

Small milestones, each independently verifiable. A milestone is **not done** until its
verification has been run and the output shown — test output for logic, screenshots for
anything visual. See CLAUDE.md for the rules that govern this.

Before every milestone review, a fresh read-only subagent checks the diff against SPEC.md
and reports gaps.

---

## M0 — Repo, toolchain, and `pnpm verify`

The scaffolding that makes every later milestone verifiable.

- pnpm workspace: `apps/web`, `packages/core`, `packages/db`. No `apps/mobile` yet.
- TypeScript strict everywhere. ESLint + Prettier. Vitest.
- `pnpm verify` runs typecheck → lint → tests, in that order, and fails on the first error.
- GitHub repo, `main` protected, Actions workflow running `pnpm verify` on every PR.
- `packages/core` has **zero** dependencies on React, Next, or the database.

**Verify:** `pnpm verify` passes on a clean clone. A deliberately broken type, a lint error,
and a failing test each fail CI — demonstrated with three throwaway commits on a branch,
then reverted. Screenshot of the green check on a PR.

---

## M1 — Smallest slice, deployed end to end

Sign in, create a league, see it on a page. Live on a real URL.

- Supabase project, Drizzle schema for `profiles`, `leagues`, `league_members` only.
- RLS enabled on all three with no permissive policies.
- Email 6-digit code sign-in via Supabase, using Resend SMTP.
- `POST /api/leagues`, `GET /api/leagues`, `GET /api/leagues/:id`.
- Two pages: sign-in, and a league page showing name, members, and your role.
- Deployed to Vercel with env vars set in the dashboard.

**Verify:** Sign in as a real user on the deployed URL, create a league, screenshot the
league page. Integration test proving a second signed-in user gets **404** (not 403) for
that league. `psql` output showing RLS enabled and zero policies on all three tables, plus
a query from the anon key returning no rows.

**Status: DONE.** Verified end to end on the deployed URL.

- `pnpm verify` green at 236 tests; CI green on PRs #4, #5 and #6.
- `next build` reports `ƒ Proxy (Middleware)`, so Next 16 picked up the
  `middleware.ts` → `proxy.ts` rename. No secret, connection string or database driver
  appears in the client bundle.
- Migrations applied to the live project. RLS proven twice: against PGlite
  (`relrowsecurity` on all three tables, zero rows in `pg_policies`, and a role holding an
  explicit `SELECT` grant still reading nothing), and against the live project, where the
  publishable key gets `401 permission denied` after revoking Supabase's default client
  grants.
- **Real sign-in on the deployed URL**: code by email → session → profile row whose id
  matches `auth.users`. League created through the UI: `Thursday Film Club`,
  `America/New_York` taken from the browser, invite code `4QKQ9R` matching the core
  alphabet, commissioner member row written in the same transaction.
- Screenshots at 375px and desktop for sign-in, the league list and the league page.
- 404 rule proven against live data: a non-member and a missing league both return `null`
  from `getLeagueForMember`, byte-identical, and a non-member's league list is empty.

Three bugs only the live run could find, each fixed with a test that fails against the old
code: the first-ever sign-in verified with the wrong OTP token type (PR #5), the sign-in
code length hardcoded at 6 against a project configured for 8 (PR #6), and Supabase's
default client grants left in place (PR #4).

**Known gap for later:** Vercel Deployment Protection is on for production, so the app is
reachable only by the Vercel account owner. It must come off before M3 invites anyone.


Scope notes. `/leagues` (list + create form) is a third page, since a league cannot be
created through the UI without a form. Three steps of SPEC.md's "Create a league" flow are
deliberately not in M1, each recorded in DECISIONS.md: season length and drop-lowest
(step 3) live on `seasons`, which M4 creates; the round-1 prompt (step 4) needs `rounds`,
also M4; the invite **link** (step 5) belongs to M3, which owns joining — M1 renders the
bare code. `GET /api/leagues/:id` likewise returns detail only, not "detail + current round
+ standings", for the same reason.

---

## M2 — Scoring engine in `packages/core`

Tests first. Every worked example in SPEC.md becomes a test before any implementation exists.

- `scoreRound(submissions, ballots, config)` — pure, synchronous, no I/O.
- `seasonStandings(rounds, config)` with drop-lowest and the full tiebreak chain.
- All constants in `config.ts`: league bounds, points, skip penalty, floor, season bounds,
  phase durations, extension increment, backstop.
- Property tests for the three invariants in SPEC.md § Scoring.

**Verify:** All six worked examples pass, written before the implementation (visible in commit
order). Property tests must vary **every voter's ballot**, not just one voter's — fixing the
others to a convenient configuration is how the original analysis proved a false result (see
DECISIONS.md). Exhaustive for 3- and 4-film rounds, seeded sample for 5-film, asserting: a
**ranked** film never receives less than a skipped one from the same voter (the predicate is
ranked-vs-skipped, **not** watched-vs-skipped — a film you watched but left off your ballot is
a skip and scores exactly 1); ranking a film never lowers the voter's own score; a member who
ranked ≥1 film never scores below a no-show. Plus a regression test pinning the known margin
anomaly at its measured rate with a **pinned PRNG and seed**, so a future change can't quietly
worsen it and the figures in SPEC.md stay reproducible. Full `pnpm verify` output pasted.

**Status: DONE** (PR #3, merged before M1). All six worked examples pass, written before the
implementation. The property search varies every voter's ballot, exhaustive at 3 and 4 films
and a pinned 2,000,000-configuration sample at 5. The status line was missed at the time and
is recorded here retrospectively.

---

## M3 — Invites, joining, and the locked roster

- Invite code generation and rotation; `POST /api/leagues/join`.
- League capacity enforced: joins rejected above `max_members` (5). There is **no** minimum
  at join time — a league of 1 or 2 is a valid, joinable state. The 3-member minimum is a
  precondition for *starting a season*, enforced on `POST /api/leagues/:id/seasons`.
- Roster lock: joins rejected once round 1 opens.
- Commissioner powers gated: kick, hand over, and leave — before round 1 or between seasons,
  never mid-season.

**Scope change, agreed before building.** Only the commissioner ends a membership: they kick
others, and they leave only by naming a successor. Ordinary members have no self-leave. A
departed member can rejoin with a current code if there is room. All three amend SPEC.md
rather than implement it; see DECISIONS.md.

**Verify:** Tests covering join by code, join a full league, join twice, join with a
rotated-away code, rejoin after being kicked, and every refusal on kick, transfer and leave.
Screenshots of the join flow on **mobile viewport** and desktop.

**One test deferred to M4, deliberately.** "Join after round 1 opens" cannot be driven
end-to-end here, because `seasons` and `rounds` do not exist. What M3 does instead: the rule
lives in `canJoinLeague` in core, tested exhaustively against both values of
`seasonInProgress`; every route asks the single seam `isSeasonInProgress`, which returns
false and says so; and the route tests mock that one export to drive the locked-roster path
through the real handler. M4 replaces one function body and owns the end-to-end test.

**Status: DONE.** Verified on a real signed-in session against the live Supabase project.

- `pnpm verify` green at 367 tests, up from 236 at the end of M1.
- `next build` clean, with `members/me` and `members/[uid]` both registered — Next resolves
  the static segment first. No secret, connection string or database driver in `.next/static`.
- Migration 0002 applied to the live project. The cap proven there, not only on PGlite:
  inserting a sixth member returned `league_members_capacity: league fab432e1… is full at
  5 of 5 members`, and the probe rows were removed afterwards.
- **Live run through the UI**: joined a league by typing `sun-24m` (lowercase, hyphenated,
  normalised to `SUN24M`); kicked a member and watched the roster and the "members needed"
  line both update; handed the league over and lost the commissioner controls in the same
  render. Afterwards the database agreed with itself — `leagues.commissioner_id` and
  `league_members.role` both named the successor.
- Screenshots at 375px and desktop: the league page with Remove buttons and the successor
  picker, the invite panel, the join confirmation, the full-league rejection, the bad-code
  page, the code-entry form, and a member's view with every commissioner control absent.
- All screenshot fixtures removed afterwards; the live database is back to the single
  league and single member M1 left it with.

One bug the live run found, which no test could have: the league page read
`you are the {myRole}`, rendering "you are the member". M1 never produced a non-commissioner,
so the wording had never been seen.

**The pre-review subagent found two more, both real, both now fixed with tests that fail
against the old code:**

- **A typo deleted a league.** `uuidField` answered `null` for "absent" and for "present but
  not a user id" alike, so `{"successorId": "nope"}` from a commissioner with no other
  members collapsed to "named nobody" — which means *delete the league*. Core guarded the
  case; the route defeated the guard before core ever saw it. Only a field that is absent
  entirely now counts as naming nobody.
- **A crafted invite link returned a 500.** Next has already percent-decoded a dynamic
  segment, and the page decoded it again: `/join/%25` threw a `URIError` that was not a
  `LeagueError`, so it was rethrown. `/join/%2541` silently became `A`.

That second one existed because the page had no tests at all. Both the page and the join
route now go through one tested `resolveJoin`, so the confirmation someone sees and the
answer they get on pressing the button cannot disagree. `lib/client/api.ts` gained tests too.

Also from the review: the capacity race-catch is now actually exercised (it was asserted
in two documents and reached by no test); rotation's "allowed mid-season" is a predicate in
core rather than an `if` and a comment in a handler; `schema.ts` no longer carries the
pre-amendment "cannot appear in a future season"; the leave response no longer hands the
departing commissioner the successor's view of the league; and the invite-code retry is one
helper instead of two copies. Final count 385 tests.

**Noted, not fixed:** a burst of concurrent page loads queued behind the deliberate `max: 1`
connection pool until Supabase's statement timeout cancelled a query. Self-inflicted by the
screenshot harness, and `max: 1` is M1's considered choice for serverless — but it is worth
remembering that one slow query serialises an instance.

**Carried forward from M1, still open:** Vercel Deployment Protection is on for production,
so an invite link to the production URL still bounces anyone but the account owner. A
dashboard toggle, not a code change, and it must come off before a real person is invited.

---

## M4 — Seasons, rounds, and a controllable clock

The scheduling backbone, with time made testable.

- `seasons` and `rounds` tables; season setup locking at round 1.
- Deadline generation from the league time zone and the duration template.
- **Phase derived** from `(prompt presence, deadlines, submissions ordered by created_at,
  now)` — a pure function in `core`. Timestamps, not just a count: the extension rule needs to
  know when the third film arrived.
- A `Clock` port: real clock in production, fake clock in tests. No `new Date()` anywhere
  in `core` or in route handlers.

**Verify:** A test runs a full 6-round season in milliseconds by advancing the fake clock,
asserting the phase at each boundary. A DST-crossing test proves deadlines land at the
intended local hour. Test proving phase is correct with no scheduler having ever run.

**Owed from M3:** replace the body of `isSeasonInProgress` in `packages/db` — it returns a
hardcoded `false` and is the only thing between M3's roster lock and a real answer. Then
write the end-to-end tests M3 could not: a join, a kick, a hand-over and a leave each
rejected once round 1 has actually opened, against real `seasons` and `rounds` rows rather
than a mocked export.

---

## M5 — TMDB proxy and submissions

- Server-only TMDB client; key never reaches the browser. Film data cached in `films`.
- `GET /api/rounds/:id/search`, `PUT /api/rounds/:id/submission`.
- Exact-duplicate block (in-round) and already-used block (league-wide, all seasons).
- Overlap warning: shared director, top-billed actor, or TMDB collection — click-through.
- TMDB attribution in the UI per their terms.

**Verify:** Tests for both blocks and the warning. A test asserting no TMDB key appears in
any client bundle (grep the built output). Screenshots of search, the duplicate block, and
the overlap warning dialog. Screenshot of the attribution notice.

---

## M6 — Watching and reactions

- Lineup revealed when submissions close, **with submitters hidden**.
- Mark-watched requires a reaction; placeholder copy from SPEC.md.
- Reactions editable until voting closes, hidden until finalisation.
- Film cards: poster, synopsis, runtime, director, cast, trailer, where to watch.

**Verify:** API test asserting `user_id` and anything derived from it is absent from every
round response during `watching` and `voting` — including checking the raw JSON, not just
the typed shape. Screenshots of the lineup and a film card, mobile and desktop.

---

## M7 — Voting

- `PUT /api/rounds/:id/ballot`, idempotent, editable until the deadline.
- Ranking UI that works with touch as well as mouse.
- Skips shown with their exact cost before submitting.
- Rejects: ranking your own film, ranking a film from another round, duplicate ranks,
  voting without having submitted, voting after the deadline.

**Verify:** Tests for each rejection. Screenshot of the ballot with the skip cost visible.
Mobile screenshot proving the ranking interaction works by touch.

---

## M8 — Finalisation, results, and the leaderboard

- Finalisation materialises `round_results` **once**; re-running is a no-op. It is **lazy**:
  triggered by whichever comes first, the scheduler tick or the first request needing results.
  Both call the same row-locked function, so a missed tick delays no scoring or phase change —
  only email.
- Results reveal submitters and reactions, and show the arithmetic.
- Season leaderboard with points, round wins, and drop-lowest applied.
- Past-seasons archive.

**Verify:** Test proving a second finalisation of the same round changes nothing. Test that
`GET /api/rounds/:id/results` returns 403 before finalisation. Full-season test asserting
final standings against hand-computed values. Screenshots of results and leaderboard.

---

## M9 — Scheduler and email

**Vercel Hobby cron is capped at once per day and only fires "sometime within the hour"**,
which cannot drive these deadlines. Use **Supabase Cron (pg_cron)**, which runs at any
interval on the free plan and can make HTTP calls.

- `POST /api/internal/tick`, bearer-secret protected, idempotent.
- Supabase Cron calls it every 5 minutes.
- Tick: persist derived auto-extensions into the deadline columns, materialise replacement and
  next rounds, trigger finalisations, send due email. Backstop expiry is **not** persisted —
  there is no column for it and none is needed, since it derives from the clock. Every tick
  action is a *persistence* or a *side effect*, never a decision.
- `Notifier` port; Resend adapter. `notifications` rows written before send for dedup.
- The tick also keeps the free Supabase project from pausing after 7 quiet days.

**Verify:** Test running the tick twice over the same state, asserting exactly one email per
`(user, kind, subject, occurrence)` — including the two repeating kinds, where a *second*
extension must produce a second email while a re-run of the same extension must not. Test that
skipping ticks entirely leaves every phase, deadline and score correct, including a round past
its backstop, and only delays mail. Screenshot of a real delivered email. Screenshot of the
Supabase Cron job.

---

## M10 — End-to-end tests

Playwright over the main flows, against a real build.

- Sign in → create league → invite → join as a second user.
- Submit → watch + react → vote → see results.
- A full season driven by the fake clock, asserting the champion.
- Non-member cannot reach any league URL.
- Submitters stay hidden in the browser until results publish.

**Verify:** Playwright run output, all green, in CI. Trace/screenshots attached for each flow.

---

## M11 — Responsive polish and launch

- Mobile-first layout verified at 375px, 768px, 1280px.
- Round chat "coming in v2" placeholder in the round view.
- Empty, loading, and error states on every page.
- TMDB attribution in About/Credits per their terms.

**Verify:** Screenshots at all three widths for every page. Lighthouse run on the deployed
site. A real league played through one round by real people.

---

## Sequencing notes

- M2 can be built in parallel with M1 — `packages/core` has no dependencies.
- M4's `Clock` port is a prerequisite for M8 and M10; don't defer it.
- Don't start M9 until M8 is finalising correctly; the scheduler should only ever be a
  trigger for logic that already works when called directly.
