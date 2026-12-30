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

**Status: DONE.** Verified against the live Supabase project, driving the real UI.

- `pnpm verify` green at 580 tests, up from 385 at the end of M3.
- `next build` clean, with all four new routes registered. No secret, connection string or
  database driver in `.next/static`.
- Migration 0003 applied to the live project. It is the first real test of M1's claim that
  revoking **default privileges** would protect tables that did not exist yet: `seasons` and
  `rounds` arrived with RLS on, zero policies, and `anon`/`authenticated` holding no grant of
  any kind. M1's migration names `rounds` in its comment; it was right.
- **Live run through the UI.** Started a 6-round season with drop-lowest on. Round 1 opened
  immediately, reading `SUBMITTING`, "Films in by Wed, Dec 30, 8:00 PM · set 20:00
  America/New York". In the database: `settings_locked_at` equal to round 1's `opens_at` to
  the millisecond, `original_submission_deadline` equal to `submission_closes_at`, and all
  three deadlines at exactly 20:00 America/New_York, 3 / 21 / 4 local days apart.
- **The cascade, on real data.** "Give it another week" moved the submission deadline from
  Dec 30 to Jan 6, still 20:00 local. The stored `voting_opens_at` stayed at Jan 20 — nothing
  persists it, because there is no scheduler — while the *effective* value derived as Jan 27.
  The 21-day watching window survived the extension rather than being squeezed to 14, which
  is the whole point of deriving the chain from one anchor.
- **Cancellation, on real data.** Round 1 went `cancelled` with its `cancelled_at` set, a
  replacement was appended as round 2 carrying `replaces_round_id`, and `planned_rounds`
  stayed at 6 — a replacement does not spend one of the eight. The replacement had no prompt
  and read `NOT OPEN YET`; writing one rebased all five timestamps from that moment, giving a
  fresh three-day window instead of inheriting round 1's burnt-off one.
- **The roster lock, on real data.** `isSeasonInProgress` answered false one millisecond
  before round 1's `opens_at` and true at it, and `canJoinLeague` refused a newcomer holding
  the real invite code with `season_underway`. This is the rule M3 could only mock.
- Screenshots at 375px and desktop: season setup, the open round with commissioner controls,
  the scheduled replacement with its prompt form, and the roster with its controls gone.
- All fixtures removed afterwards; the live database is back to the single league and single
  member M3 left it with.

**The owed M3 tests are paid.** `vi.mock('isSeasonInProgress')` is gone from both web test
files. A `lockRoster` helper writes a real season whose round 1 has opened, and the refusals
for join, kick, hand-over and leave all come from real rows — as does rotation still being
*allowed* mid-season, which is the control that proves the lock is not simply refusing
everything. One test takes the same person through both sides of the boundary against one
league: in before the season, refused after.

**The pre-review subagent found nine more, one of them serious.**

- **Deadlines landed at 21:00, not 20:00, across every DST boundary.** `addLocalDays`
  and `deadlineAfter` build their target by adding to the `day` field and leaving it out
  of range — day 42 of February — and the round-trip check inside `fromWallTime`
  compared that against a value that is always carried, so it could never match. Any
  transition within a day of the target silently used the pre-transition offset. It hit
  every deadline path and the 30-day backstop hardest, since +30 days overflows a month
  almost every time. **All three of my DST tests missed it by accident**: one stayed
  inside a single month, the others overflowed but landed clear of the transition. The
  replacement is a sweep over every start day of four DST months in two zones; six of its
  nine cases fail against the code that had just been committed.
- **Appending a round made it the current round**, because "current" was the highest
  index — two rounds in `submitting` at once, against a spec whose first sentence about
  rounds is that they never overlap. Appended rounds were also planned from *today*, so
  one added in January and reached in April would derive as `expired` on arrival.
- **`expired` was not terminal**: three films arriving after the backstop walked a dead
  round forward into `watching`.
- **`PATCH` compared against the stored column, not the effective deadline**, so a round
  mid-extension accepted writes that changed nothing and answered 200 — the exact
  "appearing to accept it" SPEC forbids. It also let any deadline move in any phase, so
  extending submissions on a `watching` round walked it backwards and reopened a revealed
  lineup.
- Four smaller ones: "give it another week" added fixed hours rather than local days; the
  expiry date shown for a manually extended round was already in the past; `resolveRound`
  read the clock twice; and prompts were validated as league names, so a long one was
  refused with "league name cannot exceed 60 characters".
- `extensionIndex` kept counting while a manual extension governed, which would have had
  M9 mail the league about auto-extensions that never happened.
- And one comment that lied: the test harness claimed `atTime` could not rewind. It can.

**One bug only the live run could find.** The league page kept showing Remove beside every
member, and the hand-over and leave controls, through a running season. The API refused all
three, so nothing could happen — a button that cannot work. M3 could never produce a locked
roster, so nobody had ever looked at that state. It is the second bug of exactly this shape
after M1's "you are the member", and DECISIONS.md now records the general rule rather than
just the fix.

**Three places the implementation corrected SPEC.md**, each amended there rather than coded
around: the extension index is found by stepping calendar increments instead of dividing
milliseconds (the two disagree by an hour across a DST boundary); expiry compares with `>=`,
because at the one instant where `>` holds a round of two films derives as `watching`; and a
deadline is "the hour, N local days on", which can leave a season's *first* submission window
up to four hours short — bounded by a test over all 24 start hours.

**Deferred, with reasons recorded:** `POST /api/seasons/:id/end` waits for M8, since SPEC
requires an `awaiting finalisation` round to be finalised first; `canEndSeasonEarly` ships in
core with all eight phases tested. Standings on `GET /api/leagues/:id` likewise wait for
`round_results`. `getSubmissionTimes` returns `[]` until M5 — so at this milestone a round
really does sit in `submitting` until the backstop expires it, which is the truth about an app
with no way to submit a film, and the tests say so rather than pretending otherwise.

---

## M5 — TMDB proxy and submissions

- Server-only TMDB client; key never reaches the browser. Film data cached in `films`.
- **Submissions close early** once every active member has submitted — SPEC.md § "A phase
  ends when its work is done". `getSubmissionTimes` stops returning `[]` here, so this is
  the milestone where the phase function first gets a real answer, and the early-close
  condition arrives with it.
- `GET /api/rounds/:id/search`, `PUT /api/rounds/:id/submission`.
- Exact-duplicate block (in-round) and already-used block (league-wide, all seasons).
- Overlap warning: shared director, top-billed actor, or TMDB collection — click-through.
- TMDB attribution in the UI per their terms.

**Verify:** Tests for both blocks and the warning. A test asserting no TMDB key appears in
any client bundle (grep the built output). Screenshots of search, the duplicate block, and
the overlap warning dialog. Screenshot of the attribution notice.

**Status: DONE.** Verified against the live Supabase project, driving the real UI with a real
TMDB key.

- `pnpm verify` green at 693 tests, up from 580 at the end of M4.
- `next build` clean, with `/rounds/[id]`, `/api/rounds/[id]/search` and
  `/api/rounds/[id]/submission` registered.
- **Two independent proofs that the TMDB key cannot reach a browser.**
  `tests/client-boundary.test.ts` walks the transitive closure of every `'use client'`
  module and fails if one reaches `@/lib/tmdb`, `@/lib/env`, `@/lib/db`, `@/lib/auth`,
  `@movie-league/db` or `drizzle-orm`, and pins the token to exactly one reader.
  `pnpm check:bundle` builds for real and greps `.next/static` for every secret's
  **value**; CI runs it as its own step. The script was proved by planting a leak — a
  throwaway client component rendering the token through a `NEXT_PUBLIC_` variable — and
  the first version walked straight past it, because it searched for its own placeholders
  while `next build` quietly loaded `.env.local`. Fixed, re-run against the same planted
  leak, and it fails.
- Migration 0004 applied to the live project. `films` and `submissions` arrived with RLS
  on, zero policies, and `anon`/`authenticated` holding no grant of any kind — M1's
  revoked **default privileges** holding for the second milestone running.
- **Live run through the UI.** Started a season, searched the real TMDB for "heat",
  picked *Heat (1995)* and watched it cached with its director and poster. Changed the
  pick to *The Insider* and confirmed in the database that `created_at` had not moved
  while `updated_at` had — a member changing their mind is not a new arrival, and the
  phase function orders by `created_at`.
- **The two blocks and the warning, on real data.** Picking *Collateral*, which another
  member held, was refused with "Collateral is already in this round" — the film named,
  the member never. Picking *The Insider* against that same *Collateral* raised "another
  film in this round is also by Michael Mann", naming the director and neither the film
  nor whose it was; "Pick it anyway" went through and nothing had been written before it.
- **The early close, on real data.** The third film landed at 19:36 local and round 1
  derived as `watching` on the next page load, with voting opening **Sun Jan 17 at 19:36**
  — 21 local days from the close, not from the Dec 30 deadline, which would have given
  Jan 20. No tick exists and none ran. The stored `voting_opens_at` sat at its floor,
  `opens_at` + 21 local days, exactly as the new `planRound` writes it.
- Screenshots at 375px and desktop: the round page, TMDB search results with posters, the
  overlap dialog, the picked film, and the league page showing "2 of 3 films in, yours
  among them". The 375px captures were taken by rendering the real page in a 375×812
  same-origin iframe, because Chrome will not size a window below ~614px on macOS.
- All fixtures removed afterwards; the live database is back to the single league and
  single member M4 left it with.

**Two bugs only the live run could find**, both fixed and re-proven there:

- **The overlap warning rendered below twenty search results.** A member who clicked the
  first result watched the page do nothing, with the thing it was waiting for a screen and
  a half further down. Every test passed — the API returned exactly the right 409. This is
  the third bug of this shape after M1's "you are the member" and M4's commissioner
  buttons that could not work, and DECISIONS.md now names the general form: *the API is
  right and the page is a lie*.
- **A label that lied about the hour.** The round panel annotates every deadline with
  "· set 20:00 <zone>", which is true of every deadline the template generates and false
  of a round that closed early: the live run produced "Voting opens Sun, Jan 17, 7:39 PM ·
  set 20:00 America/New York". `isAtDeadlineHour` in core answers whether an instant really
  is at the league's deadline hour, and the note only appears when it is.

**The pre-review subagent found six more, one of them a regression this milestone caused.**

- **An appended round opened while the previous one was still voting.** `chainEnd` planned
  from the stored `voting_closes_at`, which M5 turned into a floor three days before a
  healthy round's real close. Reachable through the shipped route. The test that should
  have caught it compared against that same column, so it passed on both sides; it now
  asserts round 1's *phase* at the instant round 2 opens.
- **Withdrawal was check-then-delete with no lock**, so a third film landing in between
  could reopen a round that had already revealed its lineup. The count and the delete now
  share a transaction behind a row lock.
- **A submission was written with the id that was asked for rather than the one TMDB
  returned**, which 500s on any merged id.
- `cacheFilm` read `new Date()` — the only wall clock outside `lib/clock.ts`; the TMDB
  fetch had no timeout, which with M1's deliberate `max: 1` pool parks the whole instance;
  and `PUT /submission` answered 409 where search answers 503 for the same failure.
- And one more comment that lied: `client-boundary.test.ts` claimed to follow imports while
  only matching each file's own directive. It now walks the closure.

**Three places this milestone corrected SPEC.md**, each amended there rather than coded
around: the stored voting timestamps are a **floor written at the earliest instant each could
fall**, not the template's prediction, because a floor at the prediction silently cancels the
early close for every league that keeps up; a round that closes early has deadlines that are
**not** at 20:00, which § Durations claimed without exception; and search results flag a film
the league has *played* but never one *picked in this round*, which is now visibility rule 8.

**Deferred, with reasons recorded:** voting's early close and the ballot inputs to the phase
function wait for M7/M8, which own ballots — PLAN already puts the trigger in M8, since it
*is* a finalisation. Watch providers ("where to stream it in your region") are not cached in
`films` and are M6's to fetch live, because they are per-region and change weekly.

---

## M6 — Watching and reactions

- Lineup revealed when submissions close, **with submitters hidden**.
- Mark-watched requires a reaction; placeholder copy from SPEC.md.
- Reactions editable until voting closes, hidden until finalisation.
- Film cards: poster, synopsis, runtime, director, cast, trailer, where to watch.

**Verify:** API test asserting `user_id` and anything derived from it is absent from every
round response during `watching` and `voting` — including checking the raw JSON, not just
the typed shape. Screenshots of the lineup and a film card, mobile and desktop.

**Status: DONE.** Verified against the live Supabase project, driving the real UI with a real
TMDB key.

- `pnpm verify` green at 766 tests, up from 693 at the end of M5.
- `next build` clean, with `/api/rounds/[id]/watches/[sid]` and
  `/api/rounds/[id]/films/[tmdbId]/providers` registered. `pnpm check:bundle` reports
  "checked 17 client files for 8 secrets: none present".
- Migration 0005 applied to the live project. `watches` arrived with RLS on, zero policies,
  and `anon`/`authenticated` holding no grant of any kind — M1's revoked **default
  privileges** holding for the third milestone running.
- **The backfill is tested rather than asserted.** 0005 adds `films.top_cast` and a CHECK
  comparing it to `lead_actor`, so without the `UPDATE` between them the constraint rejects
  every film the cache already held. The live project's `films` table happened to be empty,
  which is luck; `migrations.test.ts` applies 0000–0004, seeds two films, then applies 0005,
  and two of its three cases fail when the `UPDATE` line is removed.
- **The security property, proven on live data.** With three real films in a `watching`
  round, `GET /api/rounds/:id` was fetched from the signed-in browser and the raw body
  searched for every member's uuid and every display name: none present, 3,553 bytes. A
  reaction written by another member against *my own* film did not appear to me, while my
  own reaction did. Then the round was finalised directly and the same request returned
  "Picked by Grace" and the reactions attributed by name — both halves watched to turn on.
- **The ordering rule, on real data.** The films arrived Vertigo, Cape Fear, The Godfather
  and were served Cape Fear, The Godfather, Vertigo. Arrival order and alphabetical order
  disagree in the fixture on purpose; the league page had been printing "1 of 3 films in"
  as each one landed, which is what makes arrival order a leak rather than a detail.
- **Where to watch, live from TMDB.** Cape Fear came back with YouTube TV under Streaming
  and five services each under Rent and Buy, in US, with "Streaming data from JustWatch"
  and TMDB's deep link beside it — which their terms for that endpoint specifically require.
- Screenshots at 375px and desktop: the revealed lineup, a film card with providers open,
  the mark-watched form, and the finalised reveal naming submitters and reactions. The
  375px captures again use a same-origin 375×812 iframe, since Chrome will not size a
  window below ~614px on macOS.
- All fixtures removed afterwards; the live database is back to the single league and
  single member M5 left it with.

**Two bugs only the live run could find**, both fixed and re-proven there:

- **SPEC's own placeholder was cut off at 375px.** § Watch fixes the wording — "One line is
  plenty — even just 'watched'. If you haven't seen it, leave this blank." — and as a
  `placeholder` on a 273px input it renders as "One line is plenty — even just 'watche".
  The half that disappears is the half explaining how to say you have *not* seen the film.
  It is now a hint under the field, verbatim and wrapping, with the placeholder reduced to
  "watched". Second bug of this shape in two milestones after M5's warning below twenty
  search results, and DECISIONS.md now names the general form: *copy that is in the DOM is
  not copy that is on the screen.*
- **The reveal printed the reader's own reaction twice**, once as "You watched this — …"
  and again in the revealed list two lines below. The watch control now disappears once
  the reactions no longer have to be hidden.

**The pre-review subagent found twelve more, and could not find a leak.** It went at the
visibility property from the API, the ordering, the status codes, the search and providers
proxies, the RSC payload and the grants, and reported no route by which a submitter or a
reaction escapes before finalisation. What it did find:

- **The film cache was write-once.** `cacheFilm` is an upsert and three comments said a
  film picked again is re-cached — but the only call site runs on a cache *miss*, so a
  film was fetched once and never again. `cached_at` never moved, the upsert branch was
  reachable in production only by two members racing on one uncached film, and every
  pre-M6 row would have kept its one-name backfilled cast forever, quietly short of
  SPEC's "cast". A film older than `config.filmCacheDays` is now refetched by the next
  member to pick it, and a refresh that fails serves the cached row rather than refusing
  the pick — which is what § Edge cases already said should happen.
- **`config.reactionMaxLength` did not exist.** The docs amendment named it; the constant
  was a loose export in `watch.ts`. It is in `config` now, beside `castCachedPerFilm`,
  which is what CLAUDE.md asks for.
- **SPEC still mandated the placeholder the 375px fix had just replaced** — the one line
  this milestone amended SPEC five times and missed the sixth.
- **The field's `maxLength` and the server disagreed about what a character is.** HTML
  counts UTF-16 units and `validateReaction` counts code points, so core's own test
  asserting 140 emoji are fine described something the shipped field stopped at 70. The
  attribute is gone and the count beside it is the server's rule.
- **A cancelled round was told "voting has closed"**, which is true of no cancelled round.
- **`lineup: null` meant two things** — "redacted" on a round response and "not in this
  projection" on the league page's summary. The second is now an absent key.
- **Nothing stopped a future page importing the two revealing queries.** `listRoundSubmitters`
  and `listRoundWatches` are exported from `@movie-league/db`, and pages may call that
  package directly, so the comment on them was the only guard. `client-boundary.test.ts`
  now pins both to `lib/api/watching.ts`.
- **A migration test asserted less than its name claimed.** "Creates the unique before the
  table that needs it" only checked the constraint existed afterwards — which every other
  test in the package would also have failed to do if the order regressed. It now rebuilds
  the broken order and asserts Postgres rejects it.
- The where-to-watch route built the whole lineup, film join and user ids included, to
  answer one yes-or-no question against M1's `max: 1` pool; four smaller notes on comments
  and a caption that inferred "is finalised" from the first entry.

**Three places this milestone went beyond SPEC.md**, each amended there and argued in
DECISIONS.md: the lineup is ordered **by title**, because `created_at` is arrival order and
arrival order has been public on the league page since M4; a member **cannot mark their own
film watched**, which SPEC never said but `votes` already CHECKs the equivalent of; and
`films` gains **`top_cast`**, because § Watch asks a card for "cast" and the data model only
carried the overlap rule's single `lead_actor`. A CHECK ties the two together.

**The reveal side is implemented, not deferred.** Nothing can reach `finalised` until M8
writes `round_results`, but `submittersAreVisible` is keyed on the status rather than on the
clock, so a test can set it and watch the rule turn off. "Hidden until finalised" asserted
only in the hiding direction is satisfied by an endpoint that returns nothing at all.

**Deferred, with reasons:** watch counts per film are not shown — nothing in SPEC asks for
them and the closest thing it does say is that reactions stay hidden, so the smallest
surface wins. There is no `DELETE` on a watch, matching § API outline exactly.

---

## M7 — Voting

- `PUT /api/rounds/:id/ballot`. **Final on submission** — a second call is rejected, not an
  update. SPEC.md § Vote and DECISIONS.md: this is what makes "everyone has voted"
  answerable, and it is why the skip cost must be on screen before the button.
- Ranking UI that works with touch as well as mouse.
- Skips shown with their exact cost before submitting.
- Rejects: ranking your own film, ranking a film from another round, duplicate ranks,
  voting without having submitted, voting after the deadline.

**Verify:** Tests for each rejection, including a second `PUT` to the same ballot. Screenshot
of the ballot with the skip cost visible. Mobile screenshot proving the ranking interaction
works by touch.

**Status: DONE.** Verified against the live Supabase project, driving the real UI.

- `pnpm verify` green at 843 tests, up from 766 at the end of M6.
- `next build` clean, with `/api/rounds/[id]/ballot` registered. `pnpm check:bundle` reports
  "checked 17 client files for 8 secrets: none present".
- Migration 0006 applied to the live project. `votes` arrived with RLS on, zero policies, and
  `anon`/`authenticated` holding no grant of any kind — M1's revoked **default privileges**
  holding for the fourth milestone running. All six constraints are there and so is the
  hand-added `votes_not_your_own_film` trigger, which is the only part of 0006 drizzle-kit
  did not write.
- **The early close, on real data.** A three-member round in `voting`, with its deadline three
  days away: the third ballot moved it to `awaiting_finalisation` immediately, with no tick,
  no write and nothing persisted. The next ballot was refused 409 `round_not_voting` and a
  *reaction edit* was refused 409 `round_not_watchable` — which is the rule `watch.ts` has
  claimed since M6 and could not demonstrate until there were ballots to close a round with.
- **A ballot is private, proven on the bytes.** With all three ballots in, `GET /api/rounds/:id`
  was fetched from the signed-in browser and the raw body searched for every member's uuid and
  display name: none present, 2,941 bytes, every `submittedBy` and every `reactions` null. The
  API test asserts the sharper version — each submission id appears once for its lineup entry
  plus once per place on the **reader's own** ballot, so another member's ranking leaves no
  trace at all.
- **Then the round was finalised directly** and the same request returned "Picked by Grace",
  the reactions by name, and the caller's own ballot beside them. Both halves watched to turn
  on, as M6 did for the lineup.
- **The ranks are what the ballot means.** A ranking sent in a different array order than its
  own numbers is scored by the numbers; `{1, 3}` is refused rather than renumbered. That rule
  is why the body carries explicit places at all — see DECISIONS.md.
- Screenshots at 375px and desktop: the empty ballot with the films to rank, a ranked list with
  its arrows, the inline reaction prompt for a film ranked but never watched, the skip cost
  above the button, the confirmation repeating it, and the finished "your ballot is in" state.
  The 375px captures again use a same-origin 375×812 iframe, since Chrome will not size a
  window below ~614px on macOS.
- The fixture league, its members, films, submissions, watches and votes were all removed
  afterwards; the live database is back to the single league and single member M6 left it with.

**Two bugs only the live run could find**, both fixed and re-proven there:

- **A fast drag did nothing.** The pointer-move handler read `dragging` from React state, so a
  gesture whose down, move and up all land in one frame saw `null` — the component had not
  re-rendered yet. That is a flick on a phone, which is the device this ranking exists for. The
  index lives in a ref now and the state only draws the highlight.
- **A long title truncated to ten characters.** A ranked row carried a drag handle, a number and
  three 40px controls, which leaves about 115px for the title at 375px: *Dr. Strangelove or: How
  I Learned to Stop Worrying and Love the Bomb* rendered as "Dr. Stran…", and a ballot whose
  rows cannot be told apart is not a ballot. The controls take their own line and the title
  takes the width. Third bug of this shape in three milestones — *copy that is in the DOM is not
  copy that is on the screen* — and all three were caught by rendering the real page at 375px.

**And one the live run made obvious without failing:** a member with no film in the round was
shown the whole ranking form, with a skip penalty computed against an `E` they do not have, for
a ballot the API answers 403. `BallotFacts` now carries `eligible`, the cost is zeroed for them,
and the panel says they cannot vote. The API test's fourth member — who never submits, and is
the reason "every eligible voter" is smaller than "every member" in that fixture — pins it.

**The pre-review subagent found six more, and could not find a leak.** It traced
`listSubmissionOwners` to its single call site, asked `GET /api/rounds/:id` in every phase,
probed the route with a foreign submission id, and tried `NaN`, `Infinity`, `1.5`, string
ranks, non-uuid ids and an array-as-body looking for a 500. It reported no route by which
another member's ballot, name or film escapes before finalisation. What it did find:

- **DECISIONS.md argued for the bug the live run had just fixed.** The entry on the ranking UI
  still said "the title truncates, which is the right thing to give up" — written before the
  375px run, and left standing after it. One document called the tradeoff accepted while
  PLAN.md and the code called taking it a mistake.
- **The ballot heading promised something untrue of a finished round.** "N of M ballots in.
  The round finishes as soon as everyone has voted" was rendered in all four states, so a
  member of a round that ran its deadline out read it about a round that had already finished
  without them.
- **Two indexes indexed nothing their table's uniques did not.** `votes_round_voter_idx` is a
  strict prefix of `votes_one_place_per_film`, and the same is true of M6's
  `watches_round_user_idx` — a second btree on every write, for lookups the unique's own btree
  already served. Both dropped in **migration 0007**, applied live. A redundant index left
  alone because it belongs to a finished milestone is a redundant index forever.
- **The reaction prompt could not be dismissed.** Its hint is SPEC's own sentence and ends "if
  you haven't seen it, leave this blank", while the only control was a button disabled while
  the box was blank. The advice and the affordance disagreed; there is a "Not seen it" beside
  it now.
- **`castBallot` reconstructs each rank from the array position**, which is exact only because
  `validateBallot` proved contiguity first. True, and now stated as a precondition rather than
  left as a convention one refactor from renumbering a ballot.
- A dead line in the cascade test that deleted rows no test had created.

**And one for M8, recorded rather than built:** the route checks the phase outside
`castBallot`'s transaction, so a ballot can commit microseconds after the voting deadline.
Harmless while nothing reads the votes. `castBallot` already locks the **round** row, which is
the right row — M8's finalisation has to lock the same one before it reads a vote, or the lock
buys only the rule it was added for. DECISIONS.md and M8 both say so now.

**Three places this milestone went beyond PLAN.md or SPEC.md**, each amended there and argued in
DECISIONS.md: the ballot body carries **explicit ranks** rather than array order, because
"a ballot of `{1,3}` is rejected at the API" is a rule a bare list of ids cannot express; a
ballot that ranks **nothing** is refused, because it writes no rows and so cannot be told from
never voting, which is the condition the round ends on; and `voting`'s early close is **derived
here** rather than in M8 — M8 still owns finalisation, which is the write, but the phase has to
be true the instant the last ballot lands or reactions stay editable against ballots that can
never change.

**Deferred, with reasons:** `round_results` is not written and the next round does not open —
both are M8's, and the round correctly sits in `awaiting_finalisation` until then. The league
page's round panel carries no ballot facts: the panel is a summary and links to the round, which
is the same line `lineup` is on.

---

## M8 — Finalisation, results, and the leaderboard

- **Voting closes early** once every eligible voter has balloted, finalising the round and
  opening the next one. The trigger belongs here rather than in M7 because it *is* a
  finalisation — the last ballot and the scheduler tick are the same lazy path.
- Finalisation materialises `round_results` **once**; re-running is a no-op. It is **lazy**:
  triggered by whichever comes first, the scheduler tick or the first request needing results.
  Both call the same row-locked function, so a missed tick delays no scoring or phase change —
  only email.
- Results reveal submitters and reactions, and show the arithmetic.
- Season leaderboard with points, round wins, and drop-lowest applied.
- Past-seasons archive.

**Finalisation must take the row lock `castBallot` already takes** -- `FOR UPDATE` on the
**round** row, before it reads a single vote. M7's pre-review found the window: the ballot
route checks the phase outside the transaction, so a ballot can commit microseconds after the
voting deadline. Harmless while nothing reads the votes; a score computed from rows that moved
under it the moment M8 does. See DECISIONS.md.

**Verify:** Test proving a second finalisation of the same round changes nothing. Test that
`GET /api/rounds/:id/results` returns 403 before finalisation. Test that a ballot arriving
concurrently with finalisation either lands before it and is scored, or is refused. Full-season test asserting
final standings against hand-computed values. Screenshots of results and leaderboard.

**Status: DONE.** Verified against the live Supabase project, driving the real UI.

- `pnpm verify` green at 910 tests, up from 843 at the end of M7.
- `next build` clean, with `/api/rounds/[id]/results`, `/api/seasons/[id]/end` and the archive
  registered. `pnpm check:bundle` reports "checked 18 client files for 8 secrets: none present".
- Migration 0008 applied to the live project. `round_results` arrived with RLS on, zero
  policies, and `anon`/`authenticated` holding no grant of any kind — M1's revoked **default
  privileges** holding for the fifth milestone running. Both CHECKs are there and so is the
  hand-added `round_results_is_immutable` trigger, which is the only part of 0008 drizzle-kit
  did not write.
- **The last ballot finalised the round, in the same request.** A three-member round in
  `voting` with two ballots already in: the third was cast through the real ranking UI, and
  the response was the round *finalised* — results published, "Picked by ammar" on the lineup,
  both reactions revealed, and the arithmetic beside each score. No tick, and nothing wrote a
  result but the read itself. The scores were SPEC worked example D's exactly: 4, 3, 2, with
  one round win.
- **The next round opened at the instant of the finalisation**, not at the voting deadline
  three days later. In the database, round 2's `opens_at` equals round 1's `finalised_at` to
  the millisecond. It carried no prompt, so the season correctly stalled in `scheduled`.
- **`round_results` is immutable on the live database.** `UPDATE round_results SET score = 99`
  was refused by name.
- **Ending the season early, on real data.** One counting round is below the champion
  threshold, so `POST /api/seasons/:id/end` answered 200 with `status: 'abandoned'`,
  `champion_ids: []`, the standings still published and nobody marked champion — and round 2,
  which was still `scheduled`, was cancelled with it.
- Screenshots at 375px and desktop: the results table with its per-voter arithmetic, and the
  leaderboard with the round-2 panel and the commissioner's controls below it. The 375px
  captures again use a same-origin 375×812 iframe, since Chrome will not size a window below
  ~614px on macOS.
- The fixture league's two extra members, its season, rounds, films, submissions, watches,
  votes and results were all removed afterwards; the live database is back to the single
  league and single member M7 left it with.

**One bug only the live run could find, and it is an infrastructure one.** Page loads went
1.2s → 110s → 2.9min and the app wedged. The database showed a single backend `active` on
`ClientRead` with a transaction open for 3m37s and **zero ungranted locks** — not a deadlock:
a transaction abandoned by a render that was aborted mid-stream, holding the instance's only
connection. `createDb` is `max: 1` by design, and **M8 is the first milestone to open a
transaction on a GET path** — every other write in this app is behind a POST, PUT, PATCH or
DELETE, so until now an abandoned read could not hold one. On a phone, "aborted mid-render"
is just somebody navigating away.

`finaliseRound` now issues `SET LOCAL idle_in_transaction_session_timeout = '15s'` as the
first statement inside its transaction, so Postgres reaps an abandoned one instead of letting
it hold the connection. `SET LOCAL` rather than a connection parameter because it is scoped to
the transaction and issued inside it, which is what survives a transaction-mode pooler —
**proven against the live pooler**: `15s` inside the transaction, back to `0` the moment it
commits, so nothing leaks to the next request sharing that connection.

**And two the live render made obvious without failing:**

- **A sentence with its verb missing.** "First place was worth 2 points, and a skipped film 2
  off your own score" — read perfectly in the source and not at all on the screen. Fourth bug
  of the shape *copy that is in the DOM is not copy that is on the screen* in three milestones.
- **The archive linked to itself**, once per season listed, because `Leaderboard` always
  rendered its "Past seasons" link.

**Three places this milestone went beyond PLAN.md or SPEC.md**, each amended there and argued
in DECISIONS.md: `awaiting_finalisation` is **no longer observable over HTTP**, because every
read of a closed round finalises it before answering — the phase is still real and still
derived, and its redaction is now pinned against the builder rather than a route that cannot
reach it; the next round is chained from **the finalisation instant** rather than from
`voting_closes_at`, which SPEC.md said and which is wrong by up to four days for any round
that closed early; and the past-seasons archive is a **route SPEC.md's API outline did not
list**.

**On the concurrency test PLAN.md asks for:** PGlite is a single connection, so two
transactions cannot genuinely overlap and no test in this repository reproduces the instant
itself. What is asserted instead is both *serialisations* — a ballot that lands first is
scored, one that arrives after finalisation is refused 409, and `castBallot` called directly,
with the route's phase check out of the way, is still refused by the `status` it re-reads
inside its own `FOR UPDATE`. Those are the only two outcomes the shared row lock permits, but
the claim rests on the lock being on the same row rather than on a test that raced them.

**The pre-review subagent found seven more, two of which it reproduced by running code.**
It traced every path to a `submissions.user_id`, a reaction or another member's ranking
through `buildResults`, `readScoringInput`, `listRoundResults`, `listFinalisedRounds`,
`buildStandings`, both serialisers and all three new endpoints, and could not construct a
request that returns one before the write; it checked every query inside the finalisation
transaction for a `db` that should be a `tx` and found none; and it walked cancelled,
expired, replacement, appended, at-length and already-complete seasons without getting two
rounds live at once. What it did find:

- **A kicked member made every results page of every round they played a 500.**
  `readScoringInput` built its member list from the *active* roster, and `roundBreakdown`
  refuses a submission from somebody not on it. Kicking is legal between seasons and the
  departed row is kept precisely so a finished round stays attributable — `buildStandings`
  already solved this and documented it; this one read did not get the memo. Reproduced by
  the reviewer: 200 before the kick, `ScoringError` after.
- **Ending a season on its last round answered 409 for a request that succeeded.** Resolving
  the league finalises the closed round, which *ends the season inside that call*; the route
  then found no running season and called it an error. SPEC.md puts that row under
  **allowed**. Reproduced, with the season row reading `complete` while the commissioner got
  "This season is not running." There was no test for that row of SPEC's table at all; there
  are two now, including one for the cancelled ghost round the non-last case leaves behind.
- **The same departed member was named two ways on two pages** — "A former member" on the
  results page, their real name on the archive, for one row in one league.
- **A finished season with drop-lowest *off* was told there were "too few rounds" for a
  drop.** The `complete` branch was checked before the `dropLowest` one. The live branch had
  it right; the final branch did not.
- **Starting a new season hid the previous one's table and the only link to the archive.**
  The leaderboard keyed on the latest season, which has no table for its first three weeks,
  and the "Past seasons" link lived inside the leaderboard.
- **`canEndSeasonEarly` was reimplemented as two comparisons in a component**, against
  CLAUDE.md's "no league logic in components" — and the core version is exhaustive over
  `RoundPhase` while a hand-written pair is one new phase from being wrong.
- **`endSeasonEarly` cancelled rounds without a round lock**, re-deriving nothing. A third
  film arriving between the route's check and the write walks a round into `watching`, which
  SPEC says can never be cancelled. Same TOCTOU class as the one this milestone's lock
  contract exists for.

And three smaller: the archive did not trigger finalisation, so it could render a season one
round staler than the page linking to it; `listFinalisedRounds` was N+1, one three-table join
per round per season on a `max: 1` pool, now one query; and the archive page took a raw
param with no uuid guard, making a malformed id a 500 rather than a 404.

**A third redundant index, found the same way as M7's two.** `round_results_user_id_idx`
indexes a query that does not exist — every read of the table filters on `round_id`, the
primary key's own prefix. Its comment argued for "this member's rounds", which nothing asks
for. Dropped in **migration 0009**, applied live. I had found this one myself while the
reviewer was running, which is not a defence: the comment was written confidently enough to
survive being read twice.

**Deferred, with reasons:** no email — the "results published" and "season ended" notifications
are M9's, along with the tick that would finalise a round nobody has loaded. The commissioner's
"End the season now" button was exercised through its route rather than its `window.confirm`,
which blocks the browser automation; the confirm itself is the same pattern M4 proved on
cancel-round.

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

### The shape, decided before writing any of it

**Nothing the tick does may be a decision.** Every milestone since M4 has leant on the
guarantee that a missed scheduler run changes no score, deadline or phase, and the way to
keep it is to make the tick's whole input a function of rows that already exist. So:

- `packages/core/src/notifications.ts` — **pure**. Given a round's state, its derived phase
  and schedule, who has submitted, who has balloted, the roster and `now`, it returns the
  notifications that are **due right now**, each with its recipients and its `occurrence`
  key. No database, no clock, no templates.
- `packages/db/src/queries/notifications.ts` — **performs**. `claimNotification` inserts the
  row and reports whether this caller is the one that got it; the unique key is the dedup.
  Plus the reads the tick scans with.
- `apps/web/lib/notifications/*` — **presents**. Subject lines and bodies, which are product
  copy and carry `NEXT_PUBLIC_SITE_URL`, not league logic.
- `apps/web/lib/api/tick.ts` — **composes** the three, the same way `buildResults` and
  `buildStandings` compose theirs. The route handler holds the bearer check and nothing else.

### The eleven kinds, their windows, and their occurrence keys

SPEC.md § Notifications is the table of triggers. This is the same table with the two
columns the implementation needs: *when the tick considers it due*, and *what makes a repeat
a distinct row*.

| kind | subject | occurrence | to | due while |
|---|---|---|---|---|
| `round_opened` | round | `''` | everyone | phase `submitting` |
| `submission_48h` | round | effective submission close, ISO | members with no submission | phase `submitting`, within 48h of it |
| `round_extended` | round | the derived extension index | everyone | phase `submitting`, index ≥ 1 |
| `deadline_extended` | round | `<which>:<new deadline ISO>` | everyone | a stored deadline is strictly above its automatic value |
| `lineup_revealed` | round | `''` | everyone | phase `watching` |
| `voting_opened` | round | `''` | everyone | phase `voting` |
| `voting_48h` | round | effective voting close, ISO | eligible voters with no ballot | phase `voting`, within 48h of it |
| `results_published` | round | `''` | everyone | the season's latest **finalised** round |
| `round_cancelled` | round | `''` | everyone | the round the current round **replaces** |
| `prompt_needed` | round | league-local date | commissioner | phase `scheduled` with a null prompt |
| `season_ended` | season | `''` | everyone | the league's latest **ended** season |

Three of those kinds are keyed on durable state rather than on a phase, and so cannot be
lost however long the scheduler is down. All three are read at the **league** level, never
off the current round or the latest season — both narrower readings shipped during this
milestone and both lost an email at a boundary:

- **`results_published` keys on the latest finalised round, not on a transition the tick
  saw.** M8 made finalisation lazy, so the overwhelmingly common case is that a *page load*
  finalises a round and the tick never witnesses it. A kind that fired on "the tick
  finalised something" would never fire at all for a league that is keeping up.
- **`round_cancelled` keys on the latest replaced round.** Expiry is derived and stores
  nothing, so there is no column saying "this round expired"; the replacement that was
  materialised against it is the only durable record, and it covers a commissioner's cancel
  too, since `cancelRound` writes the replacement in the same transaction.
- **`season_ended` keys on the latest ended season.**

**`deadline_extended` keys on a comparison.** SPEC.md § Data model forbids the tick from
ever persisting into `voting_opens_at` or `voting_closes_at`, and the tick persists into
`submission_closes_at` only the value the automatic rule already derived. So a stored
deadline strictly above its automatic value can only have been put there by a human, and
that is the detection — no flag, no log, no new column. `effectiveDeadlines` grows three
`auto*` fields so the comparison has both sides to read. It is still gated to a live phase,
so unlike the three above it can be lost.

**Known and accepted: a phase shorter than the tick interval takes its email with it.** The
other eight kinds are due only *while* the league is in a given phase. A round whose entire
`voting` phase opens and closes inside one five-minute gap sends no "voting opens" mail.
That is the cost of deriving email from state rather than keeping a transition log, and the
alternative — emailing for every phase a finalised round ever passed through — backfills the
whole history on the first tick. It cannot reach the three kinds above.

### What the tick writes

Per league, in this order, because each step changes what the next one reads:

1. Finalise the live round if it is due (`finaliseRound`, already idempotent and row-locked).
2. `resolveCurrentRound`, which materialises a replacement for an expired round and leaves
   the league on the round it is really on. Both of these are M8's functions called from a
   second place, which is the whole design: the tick triggers logic that already works when
   called directly.
3. Persist the automatic extension — `submission_closes_at = derived`, and `extension_count`
   to the derived index — **only when the derived value is strictly later than the stored
   one**. `voting_opens_at` and `voting_closes_at` are never written here.
4. Claim and send everything `dueNotifications` returns.

Backstop expiry is not persisted; there is no column for it and none is needed.

### Pieces

- Migration `0010`: `notifications`, with the unique key from SPEC.md § Data model.
- `auth.users` is read for addresses and never written. It is declared outside `schema.ts`
  so drizzle-kit cannot generate DDL for a schema Supabase owns, and the PGlite harness
  creates a stand-in before migrating.
- Resend over `fetch`, not the SDK — one POST, and the TMDB proxy already set the pattern.
- `env.ts` gains `cronSecret`, `resendApiKey`, `emailFrom` and `siteUrl`; `CRON_SECRET`,
  `RESEND_API_KEY` and `EMAIL_FROM` join the bundle check's secret list.

**Verify:** Test running the tick twice over the same state, asserting exactly one email per
`(user, kind, subject, occurrence)` — including the two repeating kinds, where a *second*
extension must produce a second email while a re-run of the same extension must not. Test that
skipping ticks entirely leaves every phase, deadline and score correct, including a round past
its backstop, and only delays mail. Screenshot of a real delivered email. Screenshot of the
Supabase Cron job.

**Status: code complete and verified against the live project. Two steps need the
dashboards and are the user's.**

- `pnpm verify` green at 990 tests, up from 910 at the end of M8. `next build` clean, with
  `/api/internal/tick` registered. `pnpm check:bundle` reports "checked 18 client files for
  11 secrets: none present" — the list grew by `RESEND_API_KEY` and `EMAIL_FROM`, and
  `api.resend.com` joined the never-present strings.
- **Migration 0010 applied to the live project.** `notifications` arrived with RLS on, zero
  policies, and `anon`/`authenticated` holding no grant of any kind — M1's revoked **default
  privileges** holding for the sixth milestone running. The enum carries all eleven kinds,
  `occurrence` is NOT NULL defaulting to `''`, and the table has nothing beyond its primary
  key and the dedup unique.
- **The route answers correctly on the live database.** 401 with no header, 401 with a wrong
  secret, 401 with a secret that is a *prefix* of the right one, and 200 with the real thing:
  `{"leagues":1,"sent":0,"skipped":0,"deferred":0,"failed":0,"errors":[]}`. The live league
  has one member and no season, so nothing was due — which is the right answer, and still
  exercised every read in `readTickLeague`.
- **A real email was delivered**, through the real Resend adapter, rendered by the real
  template, to the account address.
- PLAN's two named tests are in `apps/web/tests/api/tick.test.ts`: a second tick over the same
  state sends nothing while a second *extension* sends again, and a round played out,
  finalised by a page load and scored with no tick at all is left byte-identical by one.

**Two bugs only the live run could find, and both were about not being told.**

- **The Resend adapter swallowed every refusal.** Its first real send came back `rejected`
  and said nothing more; finding out why took a hand-written `curl`, which reported *"the
  gmail.com domain is not verified"* — `EMAIL_FROM` had been set to a personal mailbox, which
  Resend can never accept, because nobody can verify gmail.com. The status and Resend's own
  message now go to the server log. The log and not the response: that body is somebody
  else's text, and the response travels over HTTP.
- **Three blank lines above every call to action**, from an empty string joined into a list
  that was already being joined on blank lines. Invisible in the source, and invisible to
  every test that asserted with `toContain`. Fifth bug of the shape *what is in the string is
  not what is on the screen*.

**Still owed, and it needs the dashboards:**

- **The Supabase Cron job itself** — SETUP.md § 8 has the schedule, the URL and the header,
  and `CRON_SECRET` has been generated into `apps/web/.env.local`. The same value has to
  reach Vercel's environment variables and the job's `Authorization` header.
- **A verified sending domain.** Until there is one, `EMAIL_FROM` must be
  `Movie League <onboarding@resend.dev>`, which delivers only to the account's own address.
- **A tick that generates its own mail against live data**, which needs three members and a
  running season on the live project — creating those unattended is a production mutation
  this milestone declined to make. Everything underneath it is proven: 21 tests drive the
  real route over real Postgres, and the live run proved the schema, the pooler, the auth
  check and the delivery.
- The two screenshots.

---

## M10 — End-to-end tests

Playwright over the main flows, against a real build.

- Sign in → create league → invite → join as a second user.
- Submit → watch + react → vote → see results.
- A full season driven by the fake clock, asserting the champion.
- Non-member cannot reach any league URL.
- Submitters stay hidden in the browser until results publish.

**Verify:** Playwright run output, all green, in CI. Trace/screenshots attached for each flow.

### The stack, and why the app needed almost nothing added to it

Twelve specs in six files, driving a real `next build` in a server of its own, at a 375px
viewport. 22 seconds end to end on a warm build.

**The app is not in test mode.** The suite swaps the three services the app talks to over
HTTP for fixtures on 127.0.0.1 — Supabase auth, TMDB, Resend — by giving the server a
different base URL for each. That is configuration, not a seam: `NEXT_PUBLIC_SUPABASE_URL`
was already one, and `TMDB_API_BASE` and `RESEND_API_BASE` were added defaulting to the real
hosts. So the real `@supabase/ssr` client, the real TMDB proxy and the real Resend adapter
all run, and there is **no authentication bypass anywhere in the repo** — which was the
alternative, and which would have put a second answer inside `getSessionUserId`.

The one thing with no production counterpart is `E2E_CLOCK_FILE`: when set, `lib/clock.ts`
reads the instant from a file on every call. A file rather than a control endpoint because
Next does not promise a route handler and a Server Component share a module instance, and
because Playwright's workers are separate processes from the setup that started the stack.
It is **ignored outright when `VERCEL` is set**, so the deployed environment is not a place
it can apply at all — a clock is not a small thing to hand over, since every deadline and
every derived phase is a function of it. The two base URLs are checked too: https, or
loopback, because what goes to them is a bearer token. Neither is a defence against someone
who can already set environment variables on the server; both are locks on the variable
reaching production by accident, which is the thing that happens.

The database is a **real PostgreSQL 17** from `embedded-postgres`, initialised per run under
the OS temp directory. No Docker, no daemon, no service container, and no secrets in CI.

### The eight things this milestone found

- **`lib/db.ts` was opening a connection per bundle, not per process.** The module-level
  `let` holding the pool is one handle per *module instance*, and Next splits server code
  into several chunks — so `max: 1` "per warm serverless instance" was really one per bundle.
  Cached on `globalThis` now. On Supabase this is invisible until the pooler's connection
  limit is reached, i.e. under load and nowhere else.
- **PGlite over a socket cannot serve this app, and the way it fails is a trap.** The first
  version of the fixture used `@electric-sql/pglite-socket`. `postgres-js` runs with
  `prepare: false` and pipelines Parse/Bind/Describe/Execute/Sync into one write; the bridge
  framed that into separate messages and answered the trailing `Sync` with **nothing**, where
  Postgres always answers `ReadyForQuery`. The driver waited, then reset the connection. Every
  page that read the database rendered "a server error occurred" while short API requests
  worked perfectly — which looks exactly like a bug in the app.
- **Raising the socket server's connection cap traded a clean failure for a race.** With its
  default of one connection the second module instance was refused; with ten, two connections
  shared one PGlite session and clobbered each other's *unnamed* prepared statement, which is
  `26000` intermittently and only under concurrency. Both were symptoms of the connection bug
  above.
- **The league page said "2 more members before a season can start." twice**, once in the
  season form and once under the invite panel — within a phone's height of each other. The
  suite refused to pick between two identical matches, which is how it was found. The
  standalone line is now for members only; the commissioner reads it in the form. This is
  the one place M10 changed what a page renders rather than what a test asserts, and it is
  worth saying plainly: the duplicate was a real defect at 375px, but the test is what
  forced the question. A commissioner with enough members no longer sees "Enough members to
  start a season." — the enabled button in the form below says it better.
- **`awaiting_finalisation` is not reachable from a browser.** `isDueForFinalisation` is true
  for exactly that phase, so the page load that would render it finalises the round first and
  renders the results instead. The copy for it in the round view is defensive, not dead, but
  nobody will ever see it. Worth knowing before somebody goes looking for why.
- **A spec cannot ask whether a step rendered; it has to wait for one of two outcomes.**
  `isVisible()` answers against the DOM as it is *now*, so straight after submitting the
  sign-in code it said "no name step" every time and every sign-in then waited for a
  navigation that was never coming.
- **Next renders a `role="alert"` route announcer into every page**, so `getByRole('alert')`
  is always ambiguous. Assertions about a page's own message are scoped to `<main>`.
- **A display name is not unique on the league page**: the commissioner's hand-over control
  is a `<select>` listing every other member, so a bare `getByText('Bruno')` matches the
  roster row and an `<option>`.

### Also done here, because it cost nothing and M9 could not

M9's list of what it still owed included *"a tick that generates its own mail against live
data"*, which it declined to do because creating three members and a running season on the
live project is a production mutation. This suite has both as a matter of course and a Resend
that records instead of delivering, so `scheduler.spec.ts` runs the real tick against a real
league: 401 without the secret, three emails with it, and **nothing on the second and third
run** — which is what the unique key on `notifications` is for and what nothing short of
ticking twice can prove.

### What the pre-review caught

A fresh read-only subagent checked the diff against SPEC.md before this went up, and found
four things, all now fixed:

- a comment saying "three more are needed before a season can start" above an assertion of
  **two** — three is the total, two is what a lone commissioner is short;
- worked example **F** cited for a round nobody voted in, which is not F: F has A ranking one
  film. The rule relied on is § Scoring's "submitted but ranked nothing" and "a round can end
  with no winner";
- `"It weakens nothing"` in `lib/env.ts` claimed more than the code did. The two base URLs
  are now validated, and the comment states the threat model instead of asserting safety;
- `E2E_CLOCK_FILE` shipping with no environment guard at all, and the signed-out `401`
  asserted with a rationale SPEC.md does not give. The 401 is correct — the session is
  resolved before the league is looked up, so a real id and an invented one get the same
  bytes — and the spec now **asserts** that rather than assuming it.

### Known, and left alone

- **`embedded-postgres` prints a "SYNCHRONOUS TERMINATION NOTICE" at the end of every run.**
  Its exit hooks cannot run async work when Playwright exits the process. The teardown has
  already stopped the cluster by then, so it is noise rather than a leak; a run killed with
  Ctrl-C can leave one behind, and the next run says so by name rather than failing obscurely.
- **The suite runs on one worker.** The league clock is a single file the whole stack reads,
  so two specs moving it at once would each run against the other's calendar. Data is already
  isolated per spec by unique addresses; time cannot be.

---

## M11 — Responsive polish and launch

The last milestone before real people use it. Nothing new the league can *do* — what
changes is that every page has a layout above 448px, a state for every way a request can
go, and a credits page the TMDB terms require.

### What is actually missing, as of M10

Worth saying plainly, because three of the four bullets below were already half-built:

- **Every page is its own hand-written column**, in seven places -- six `max-w-md` and
  the sign-in form at `max-w-sm`, which nobody had noticed because there was nowhere to
  notice it from. At 375px that is the design; at 1280px it is a phone-width ribbon with
  830px of nothing beside it.
- **There are no route-level states at all.** No `loading.tsx`, no `error.tsx`, no
  `not-found.tsx` — so every `notFound()` in the app renders Next's unstyled black-on-white
  404, and a thrown query renders its unstyled error page. The *in-page* states are good
  (every client component has its `role="alert"`); it is the routes that have none.
- **The round-chat placeholder already exists**, added with the round view. Nothing to do.
- **TMDB attribution is on the round page only.** Their terms want it wherever their data
  is shown, and there is no About or Credits page for it to live on.

### Pieces

**A page shell, instead of eight copies of one.** `app/shell.tsx` carries `PageShell`,
with two widths: `narrow` for the pages that are a single form (sign in, join, the
invite landing), which do not get better by growing, and `wide` for the pages that are a
league or a round. Wide grows `max-w-md` → `sm:max-w-2xl` → `lg:max-w-5xl`. The breakpoints
are Tailwind's own `sm` (640) and `lg` (1024), which is what puts 768 in the middle band
and 1280 in the top one.

**Two columns at `lg`, and only there.** The league page becomes a main column (round
panel, leaderboard) and an `aside` (roster, invite, commissioner controls). Every panel was
already a self-contained `<section>`, so this is a wrapper and not a rewrite — but
splitting a page into columns *forces* a source order, and the round panel now comes first
where the roster used to. That is a real change to the phone layout, taken deliberately:
the round is the only thing on the page with a deadline on it.

**The round page needed three layouts, not two.** The first version split it in two
whatever the phase, which at 1280 put one line of text in a column of its own beside an
empty half-screen — a page that reads as having failed to load. What it does now is decided
by what the phase actually puts on the page: a narrow centred column while it is taking
films, one full-width column with the films three across while it is being watched, and two
columns once there is a ballot or a results table to put beside them. The lineup follows:
1-up → `sm:grid-cols-2` → three across when it has the width, one when it is sharing.

**The route-level states.**

| File | What it answers |
|---|---|
| `app/not-found.tsx` | Every `notFound()` in the app — a league that is not yours, a round that is not there, a URL that was never a page. One wording for all of them, because telling them apart is what rule 1 of § Visibility forbids. |
| `app/error.tsx` | A query that threw. Carries `reset()`, and says nothing about what failed — not the message, not the digest. |
| `app/global-error.tsx` | The same, for a throw in the root layout, where there is no shell left to render into. Ships its own `<html>`. |

**And no `loading.tsx`, which is this milestone's finding.** The plan above called for four
of them. They cost the app a security property; see below. The skeletons live in a
`<Suspense>` *inside* each page instead, placed after the membership check.

**`/about`.** What the league is, how scoring works in three lines, the round-chat note,
and the credits: the TMDB logo and sentence their terms name, and JustWatch named as the
source of the streaming data — which until now appeared only on a film card that has
loaded providers. Reachable from a footer on every page, which is also where the TMDB
notice now lives, rather than on the round page alone.

**Launch metadata.** An icon (there is no favicon at all today), `theme-color` matched to
the two `--color-paper` values, `metadataBase` and an `openGraph` block so a link pasted
into a group chat says what it is. Not a PWA manifest: the Expo app is the mobile story,
and SPEC.md § Out of scope keeps it that way.

### Verify

- **`responsive.spec.ts`**: every page, at 375 / 768 / 1280, asserting that the document
  never scrolls sideways and that no element inside `<main>` runs past the right edge —
  the second of those catches the child that overflows inside a parent which clips it, and
  so hides the evidence. It also asserts the league page actually *is* two columns above
  `lg` and one below, by measuring them. Eleven pages × three widths = 33 screenshots
  into `e2e/.results/responsive/`, and the round is walked through watching → voting →
  finalised rather than photographed once, because it has three layouts.
- **The 404 is asserted as a status**, not as the words on the page. That distinction is
  what caught the `loading.tsx` defect.
- `pnpm verify` green, the full Playwright suite green.
- **Lighthouse against the deployed site**, now that deployment protection is off. On the
  M11 preview build, mobile preset, `/sign-in` and `/about` both:

  | Performance | Accessibility | Best Practices | SEO |
  |---|---|---|---|
  | 100 | 100 | 100 | 63 |

  Desktop preset on `/about` is the same four numbers. Two of them need their reasons
  stated rather than admired:

  - **Best Practices was 96 before this milestone**, and the single deduction was a
    console error: `GET /favicon.ico 404`. There was no icon in the repo at all. Lighthouse
    found that on its own, before `app/icon.svg` was deployed.
  - **SEO 63 is two different things stacked.** `/sign-in` is `noindex` because we say so,
    and will score this in production too. `/about` is not — it opts back in — but Vercel
    puts `x-robots-tag: noindex` on *preview* deployments at the edge, which overrides the
    page's own `<meta name="robots" content="index, follow">`. So this number cannot be
    measured properly until the branch is on production, and only `/about` will move.
  - Performance's remaining diagnostics are the render-blocking stylesheet (4 KB, 150 ms)
    and Next's own legacy-JS polyfills. Neither is worth a change: the stylesheet is the
    page, and the polyfill set is the framework's.
- **A real league played through one round by real people.** The user's, and the only part
  of this plan that cannot be automated.

### What this milestone found

- **A `loading.tsx` at `app/leagues/` turned every private league into a 200.** A loading
  file wraps its own segment *and every route beneath it* in a Suspense boundary, so
  `/leagues/:id` streamed — and a streamed response has sent its status line long before
  `notFound()` runs. The page still said "Nothing here" and the API still answered 404;
  only the HTTP status was wrong. `non-member.spec.ts` asserts the status rather than the
  copy, which is the only reason it was caught. DECISIONS.md § Things we got wrong.
- **The seasons archive was the one league URL no spec checked.** Same shape of route as
  the two that broke, and it broke with them. It is in the 404 list now.
- **React's hydration runtime contains the string `Chi`** — in `removeChild` and
  `firstChild`. `hidden-submitters.spec.ts` checks that a member's display name appears
  nowhere in the page's bytes, and one of the fixture members is called Chi, so the moment
  the round page started streaming that assertion failed on React's own code. It passes
  again now that nothing streams on that page, but the collision is latent: a raw
  substring search for a short name over a whole HTML document will find it in places that
  are not a leak. Worth knowing before somebody adds a member called Ada to a page that
  mentions `loadAdapter`.
- **Lighthouse found the missing favicon independently.** A `/favicon.ico` 404 was the
  only console error on the deployed site, and the only thing standing between it and 100
  on Best Practices. `app/icon.svg` was already in this milestone for other reasons.
- **The sidebar needed 20rem, not 18.** At 18 the invite panel's "Copy invite link"
  wrapped onto two lines. Found in a screenshot, which is what the screenshots are for.

### What the pre-review caught

A fresh read-only subagent checked the diff against SPEC.md before this went up. It cleared
the visibility rules, the architecture rules and the JustWatch attribution, and found
eleven things. All are fixed:

- **`/about` shipped a doubled title.** The page set `About and credits — Movie League`
  and the root layout's `template` appended the app's name again, so the tab read
  `About and credits — Movie League — Movie League`. Caught by reading the built HTML on
  disk rather than the source, which is the only place it was visible.
- **The TMDB sentence was on `/about` twice** — once retyped into Credits, once in the
  footer below it. The same duplication this milestone had already recorded as a mistake
  with the round-chat placeholder, two sections further up the same file. Credits now
  renders `<TmdbAttribution />` itself, which is also what SETUP.md § 4 asks for (the
  logo *and* the sentence, in an About/Credits section), and the footer stands down on
  that one page.
- **Nothing enforced "no `loading.tsx`".** The fix for this milestone's headline defect
  was a convention, and the only thing that would catch a breach is Playwright — a
  separate command and a separate CI job. `tests/no-route-loading.test.ts` walks `app/`
  the way `client-boundary.test.ts` walks imports, so `pnpm verify` now fails on a
  loading file before a build is ever made. Proven by adding one back and watching it go
  red.
- **The overflow check never looked at the header or the footer.** It iterated `main *`,
  and the two elements this milestone added are siblings of `<main>`. It walks the whole
  body now.
- **`/join/[code]` was photographed at no width**, though the diff changed it. Its refusal
  branch is in the spec's page list now — the branch worth having, since a code this
  viewer could redeem would redirect them into a league they are already in.
- **Two comments described code that is no longer there**: one in the responsive spec
  still named `loading.tsx`, the file this milestone deleted on purpose, and one on the
  round page still explained a `!= null` the refactor had replaced.
- **"Eight places" was seven**, and one of the seven was `max-w-sm`, not `max-w-md` — so
  the column this milestone set out to unify was not even uniform. Both PLAN.md and
  `shell.tsx` said otherwise.
- **`TmdbAttribution` still took a `className`** whose last caller the diff had removed.
- **The `/about` `noindex` override was claimed but not shown run.** It is now: `curl` on
  the deployed preview returns `<meta name="robots" content="index, follow"/>` for
  `/about` and `noindex, nofollow` elsewhere. Vercel's edge still stamps `x-robots-tag:
  noindex` over the top of it on preview deployments, which is why the Lighthouse SEO
  number still cannot be read there.

### Known, and left alone

- **`error.tsx` and `global-error.tsx` are rendered by no test.** Driving them means
  making a query fail on purpose, and the only ways to do that are a test-only failure
  path in production code or a fixture that kills Postgres mid-run. The first is the
  thing CLAUDE.md's "no authentication bypass anywhere in the repo" rules out by
  analogy; the second makes every later spec in a single-worker run depend on a database
  coming back. So they are reviewed and not proven, and that is said here rather than
  implied by a green suite.
- **`/join/[code]` has no loading state either**, for the round page's reason: it awaits
  `resolveJoin` to decide whether to `redirect` an existing member into the league, and a
  redirect has to be decided before anything is sent.
- **A raw substring search for a short display name over a whole HTML document is
  fragile.** `hidden-submitters.spec.ts` does one, and React's hydration runtime contains
  `Chi` inside `removeChild`. It passes today because the round page does not stream. The
  test is right about what it wants and was not touched; the note is here so the next
  person to see it fail looks at `firstChild` before looking for a leak.

---

## After M11, before the beta

Not a milestone. Small things found while getting the domain and the deployment ready for
real people, each verified the same way everything else here is.

- **A display name can be changed.** `PATCH /api/me` shipped in M1 and SPEC.md § API outline
  has always called it "set **or change**", but its only caller was the third step of the
  sign-in form — so a name typed once, in a hurry, on a phone was permanent, and it is the
  label on every roster, leaderboard and results table. `/leagues` now carries a "Your name"
  section. The rename is retroactive, because `profiles.display_name` is the single copy and
  `round_results` stores user ids; frozen scoring is untouched.

  **Verify:** `pnpm verify` green. `sign-in-and-join.spec.ts` renames a member whose name was
  fat-fingered at sign-in and asserts the *commissioner's* roster shows the new one, that the
  stored name is what comes back (`  Bruno   Hamill  ` → `Bruno Hamill`), and that it survives
  a reload rather than living in React state.

  **What it found:** `Display name` stopped being a unique label the moment this shipped, and
  `e2e/support/member.ts` was racing that field against the navigation to decide whether a
  sign-in had been asked for a name. For a returning member the race could have resolved
  against the *destination* page one render after landing, then typed into a settings form and
  waited for a Continue button that is not on it. Both the helper and the spec that asserts
  the step was skipped now key on the step's own prompt. The existing spec failed loudly
  rather than flaking, which is the only reason it was found immediately.

- **Production hung for 300 seconds, and the database was innocent.** `/leagues` rendered its
  shell and never replaced the skeletons. postgres-js pipelines concurrent queries onto one
  connection; Supabase's transaction-mode pooler does not support pipelining and simply never
  answers the second one. Route handlers were unaffected — they await one query at a time —
  so the scheduler tick returned `200` throughout and every query that *did* run took under a
  millisecond, which made the database look healthy because it was. The driver is now
  node-postgres, which queues per connection.

  **Verify:** `pnpm check:pooler`, a new manual check, fires concurrent queries at a live
  `DATABASE_URL` — four trials up to 40-at-once, all answering, where postgres-js hung at two.
  `pnpm verify` and the full Playwright suite green on the new driver.

  **What it found:** no automated suite in this repo can see this class of bug. The unit
  tests run on PGlite and the end-to-end suite on its own Postgres; the pooler is the only
  thing that breaks, and it is the one thing nothing tests against. A managed pooler is a
  different database as far as the wire protocol goes. DECISIONS.md § Things we got wrong.

- **M11's `/leagues` screenshots were of the loading state.** `responsive.spec.ts` waited for
  the first heading before measuring and photographing a page, on the stated grounds that the
  heading is what replaces the skeleton. On `/leagues` the heading is *outside* the Suspense
  boundary, so all three of that page's screenshots were grey bars and its overflow check was
  measuring placeholders rather than the two forms on it. Found by opening the 375px
  screenshot to check the new section was in it, and it was not. `Loading` now carries a
  `data-loading` attribute and `shoot` waits for every one of them to go; the re-run shows
  the real page at all three widths.

---

## Beta — the first real league, and the six things it found

Not a milestone: the app was feature-complete at M11, and this is what happened when a
person who had not built it tried to use it. All six were found in one sitting, in order,
until the fifth stopped play entirely.

**Film search answered 503 for every query.** `lib/tmdb.ts` read the API token *inside* the
`try` wrapping `fetch`, so a server with no `TMDB_READ_ACCESS_TOKEN` threw where the
catch-all for "the network failed" could reach it — and all three routes that catch a
`TmdbError` turn it into "Film search is unavailable right now. Try again in a minute." A
deployment missing a variable was indistinguishable from an upstream outage. Worse, nothing
logged it: three routes caught the error and all three discarded it, so a feature that had
never once worked in production produced an empty log. The token is read before the `try`
now (missing → 500, which is honest), and every `TmdbError` is raised through one helper
that `console.error`s first. DECISIONS.md § Things we got wrong.

**There was no way to sign out.** Not a broken button — no button. `proxy.ts` refreshes the
token on every request, so a session renewed itself indefinitely and the only exit was
clearing site data by hand. `POST /api/auth/sign-out` now, with `scope: 'local'` rather than
Supabase's default `'global'`, which would sign a member out of their phone because they
signed out on a laptop.

**`/join` was linked from nowhere.** The page and `/join/[code]` have both worked since M3.
A member holding a code had nowhere to type it.

**The display-name form was at the bottom of `/leagues`,** under the create-a-league form,
which is not where anybody looks for a setting. It is at `/settings` now.

The last three all wanted the same home — the empty right-hand side of the header — and got
it: an account menu with Settings, Join a league, About and Sign out. The first version of
it awaited `getProfile` in `app/shell.tsx` and `client-boundary.test.ts` failed with
`shell.tsx imports @/lib/db`: the shell is rendered by two `'use client'` files, so it ships
to the browser. The menu reads `GET /api/me` instead.

**Search needed a button press.** It searches as you type now — 300ms debounce, two
characters minimum, superseded requests aborted rather than merely ignored. The naive
version is one request per keystroke, which is eleven for "collateral" on a shared TMDB rate
limit. React's own `set-state-in-effect` lint rejected the first attempt, correctly: the
results are derived from whether the last answer still matches what is in the box, so
clearing the field needs no `setResults(null)` at all.

**Only round 1 could be worded.** `startSeason` inserted exactly one round, and rounds 2..N
materialised one a month as each finalised — so a commissioner with the whole season in
their head on a Sunday had to come back monthly to type one line. The season setup form now
takes a prompt per planned round, and they stay editable for every round that has not
opened.

The obvious implementation — insert all N rounds up front — does not survive `roundPhase`,
and the trap is worth the paragraph: a round with a prompt is `scheduled` only while
`now < opens_at`, and `openNextRound` rebases *the next round only*. Rounds 3..N would keep
placeholder timestamps, and one extension to round 1 slides the chain past them — at which
point round 3 derives as `submitting` alongside round 2. The prompts wait in a queue on the
season instead (`seasons.planned_prompts`), popped as each round is written. Phase
derivation is untouched. DECISIONS.md has the rejected alternatives.

**And one adjacent bug, found on the way:** `POST /api/leagues/:id/seasons` and
`POST /api/seasons/:id/rounds` both validated a prompt with `validateLeagueName`, so a
commissioner wording a round in a sentence was told "league name cannot exceed 60
characters" — the wrong field, and a limit SPEC.md never set for prompts. M4 added
`validatePrompt` and fixed `PATCH /api/rounds/:id`; it left the other two callers behind.

**Deploying this needs the migration first.** `0011_season_prompt_queue.sql` adds
`seasons.planned_prompts`, and the season queries `select()` every column — so code
deployed ahead of the migration asks for a column that is not there and every season read
fails. Run `pnpm db:migrate` against the live project, *then* push.

**Verify:** `pnpm verify` green. New tests, each failing against the old code: the missing
TMDB key is a 500 and never reaches the network; sign-out ends the session locally and
answers 200 with no session; the prompt queue feeds rounds in order, stalls when dry, and
never overwrites a prompt a round already has. Playwright drives the renamed flow through
the header menu, signs out and finds the league gone, and searches by typing alone.

---

## Sequencing notes

- M2 can be built in parallel with M1 — `packages/core` has no dependencies.
- M4's `Clock` port is a prerequisite for M8 and M10; don't defer it.
- Don't start M9 until M8 is finalising correctly; the scheduler should only ever be a
  trigger for logic that already works when called directly.
