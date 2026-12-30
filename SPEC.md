# Movie League — Specification

Music League, but for films. A small group of friends forms a league. Each round has a
prompt ("best heist movie"); everyone submits a film, the group watches them all, ranks
them, and points go on a season leaderboard.

This document is the source of truth for behaviour. Every table in
[Worked examples](#worked-examples) is a test fixture in `packages/core`, and each one asserts
a conservation check (points awarded must equal points received).

---

## Contents

1. [Glossary](#glossary)
2. [User flows](#user-flows)
3. [Round lifecycle](#round-lifecycle)
4. [Season lifecycle](#season-lifecycle)
5. [Scoring](#scoring)
6. [Worked examples](#worked-examples)
7. [Data model](#data-model)
8. [API outline](#api-outline)
9. [Visibility and security rules](#visibility-and-security-rules)
10. [Notifications](#notifications)
11. [Edge cases](#edge-cases)
12. [Out of scope for v1](#out-of-scope-for-v1)

---

## Glossary

| Term | Meaning |
|---|---|
| **League** | A persistent group, capped at 5. Survives across seasons. A league of 1 or 2 is a valid state; 3 are needed to *start a season*. |
| **Commissioner** | The league creator. Has administrative powers; also competes. |
| **Season** | An ordered run of rounds ending in a champion. Planned at 4–8; can end early with fewer. |
| **Round** | One prompt. Submit → watch → vote → results. |
| **Submission** | One member's film for one round. |
| **Ballot** | One voter's ranking of the films they watched in a round. |
| **Skip** | A film a voter did not rank, for any reason. |
| **Reaction** | The one-line note required to mark a film watched. |
| **Eligible films (E)** | Films a given voter may rank in a round = submissions − 1 (never their own). |

---

## User flows

### Sign in
1. Visitor enters an email address.
2. Supabase sends a **6-digit code** (no magic link — see DECISIONS.md).
3. Visitor types the code and is signed in. First sign-in creates a profile with a display name.
4. The name can be changed afterwards, from the league list. It is the single copy — every
   roster, leaderboard and results table reads it live, so a rename shows on rounds that have
   already finished.

### Create a league
1. Signed-in user creates a league: name, league time zone (defaults to their browser's).
2. They become the **commissioner**.
3. They set season length (4–8 rounds, default 6) and whether to **drop each player's lowest
   round** (on by default, labelled "recommended").
4. They write the prompt for at least round 1, and for as many of the later rounds as they
   have in mind. Prompts for rounds that do not exist yet wait in a queue on the season
   (`seasons.planned_prompts`) and are taken as each round is written; the queue stays
   editable for every round that has not opened. A round reached with an empty queue is
   unworded, and the stall in § Edge cases applies as before — it is now a choice rather
   than the only option.
5. They get an invite link and a short join code.

### Join a league
1. Invitee opens the link (or enters the code), signs in.
2. If the league has fewer than `max_members` and round 1 has not opened, they join.
3. Otherwise they are told the league is full or the season is underway.

### Submit
1. Round opens. Member searches TMDB from within the app.
2. App blocks the pick if it is already submitted this round, or was used in any earlier
   round of this league (any season).
3. App warns — click-through, not blocking — if the pick shares a director, top-billed
   actor, or TMDB collection with another submission this round.
4. Member can change their pick freely until submissions **close** — which may be earlier
   than the deadline, because the round advances as soon as everyone has submitted. Once
   the last member submits, the lineup is revealed and no pick can change.

### Watch
1. Once submissions close, the full lineup is revealed — **films only, no names attached**,
   and **ordered by title**. The obvious order is the order the films arrived in, which is
   exactly the order the league page has been publishing as a counter all week; see
   visibility rule 2 and DECISIONS.md.
2. Each film card shows poster, synopsis, year, runtime, director, cast, trailer, and
   where to stream it in the member's region. The streaming answer is **fetched live per
   region** and never cached — it changes weekly and differs per country — and TMDB's
   terms for it require attributing the data to **JustWatch** specifically.
3. Marking a film watched requires a one-line reaction. The text is mandatory — a blank or
   whitespace-only reaction is rejected, and leaving it blank simply means no watch is
   recorded, i.e. you haven't seen it.
   This sentence is required beside the field, word for word: *"One line is plenty — even
   just 'watched'. If you haven't seen it, leave this blank."* It is **not** the input's
   placeholder, which is where M6 first put it: at 375px a placeholder truncates, and the
   half that disappears is the half explaining how to say you have not seen the film. It is
   a hint under the field, which wraps; the placeholder is the short *"watched"*.
4. Reactions are private until results publish, and editable until voting closes. Those are
   two different instants: a round sits in `awaiting finalisation` between them, so the
   lineup there shows the films and still hides the people.
5. A member cannot mark **their own** film watched. Added in M6; see § Data model.
6. The reaction text is normalised before storage — trimmed, with whitespace runs collapsed
   to a single space, so the newlines a field lets through cannot make a "one-line" reaction
   two lines — and capped at `config.reactionMaxLength`, counted in **code points**, so an
   emoji is the one character the member typed. The field deliberately carries no HTML
   `maxlength`: that counts UTF-16 units and would stop them at half as many emoji as the
   server accepts.

### Vote
1. Voting opens. Member puts the films into rank order — by **dragging** a row, or by its
   **up/down arrows**. Both, not either: the drag is built on pointer events so it works by
   touch, and the arrows are what a keyboard and a screen reader have. M7 added the arrows;
   this document said "drags" alone, which is a mouse idiom.
2. Films they never marked watched can still be ranked — doing so prompts for the reaction
   inline. It **prompts**; it does not block, and a ballot can be submitted without one.
3. Films left unranked are **skips**, and the member is shown the exact cost before submitting.
4. **A ballot is final the moment it is submitted.** There is no editing it afterwards, which
   is what makes "everyone has voted" a question with an answer — see
   [Early advancement](#a-phase-ends-when-its-work-is-done). It is also why step 3 is not a
   courtesy: the skip cost is the last thing a member sees before a decision they cannot take
   back, so it has to be in front of them, not in a help page.
5. **A ballot must rank at least one film.** An empty one is rejected rather than stored. It
   would write no `votes` rows, so it is indistinguishable from never having voted — and
   "every eligible voter has balloted" is the condition the round ends on. It also buys the
   member nothing: § Scoring puts "submitted but ranked nothing" at 0, which is exactly what
   never voting already scores. Added in M7; see DECISIONS.md.

### Results
1. Voting closes. The round finalises.
2. Submitters are revealed, reactions are revealed, and each score shows its arithmetic:
   `13 from votes − 4 for 2 skipped films = 9`.
3. The season leaderboard updates. The next round opens immediately.

---

## Round lifecycle

Rounds are **chained and never overlap**: round N+1 opens for submissions the moment round
N's voting closes. A league has at most one active round at any time.

```
                 ┌──────────────┐
                 │  scheduled   │  prompt set, not yet open
                 └──────┬───────┘
                        ▼
                 ┌──────────────┐  ◄── auto-extends while submissions < 3
                 │ submitting   │  ──► ends EARLY once every member has submitted
                 └──────┬───────┘
                        ▼
                 ┌──────────────┐  lineup revealed, submitters hidden
                 │  watching    │
                 └──────┬───────┘
                        ▼
                 ┌──────────────┐
                 │   voting     │  ──► ends EARLY once every ballot is in
                 └──────┬───────┘
                        ▼
                 ┌──────────────────────┐  derived: voting closed, results not yet written
                 │ awaiting finalisation │
                 └──────┬───────────────┘
                        ▼
                 ┌──────────────┐  submitters + reactions revealed, scores frozen
                 │  finalised   │
                 └──────────────┘

   submitting ──► cancelled   (commissioner; a stored decision)
   scheduled  ──► cancelled   ┐ only as a consequence of the commissioner
   expired    ──► cancelled   ┘ ending the season early
   submitting ──► expired     (derived: still < 3 films and past the effective deadline,
                               which is max(original + 30 days, any manual extension))

   -- a round that has reached `watching` can never be cancelled or expire
   -- `cancelled` and `expired` are equivalent for season accounting: neither counts
      toward season length, and both append a replacement round
```

### Phase is derived, not stored

A round's phase is a **pure function of**:

```
(prompt presence, stored deadlines, submissions ordered by created_at,
 ballots, active roster size, now)
```

Note it takes the submissions' **timestamps**, not merely a count — the extension rule below
needs to know *when* the third film arrived, not just that it has.

**Ballots and the roster size are inputs because a phase can end early** (below). Both are
rows the database already holds, so the function stays pure and the guarantee below is
unaffected: nothing here is a scheduler's decision. `rounds.status` stores only
states that are *not* derivable, because they record a decision or a completed write rather
than the passage of time:

| `rounds.status` | Meaning |
|---|---|
| `active` | Normal. Phase is derived: scheduled → submitting → watching → voting → awaiting finalisation. Also covers a round derived as `expired`, since expiry is pure clock. |
| `cancelled` | Cancelled **by the commissioner** — either directly while `submitting`, or as a consequence of ending the season early. A stored human decision. Terminal. |
| `finalised` | Results materialised. A completed write. Terminal. |

`seasons.status` follows the same discipline and holds only `complete` or `abandoned`, both of
which record a decision or a completed write. Whether a season is in setup or running is
**derived** from whether round 1 has opened — `settings_locked_at` is therefore descriptive
only, never an input, since it can only ever equal `rounds[1].opens_at`.

`scheduled`, `submitting`, `watching` and `voting` are **never stored** — computing them from
a column would let a stale column disagree with the clock.

**Finalisation is lazy and idempotent.** A round whose voting deadline has passed is in
`awaiting finalisation`. Finalisation is triggered by *whichever comes first*: the scheduler
tick, or the first request that needs results. Both call the same function, which takes a
row lock on the **round** row before it reads a single vote, writes `round_results` and sets
`status = 'finalised'`, and is a no-op if already finalised. The next round therefore opens
on time whether or not the scheduler ran.

**The lock is the round row specifically**, because that is the row `castBallot` takes. The
ballot route checks the phase *outside* its transaction, so a ballot can commit microseconds
after the voting deadline; locking the same row serialises the two, and there are then only
two outcomes — the ballot lands first and is scored, or finalisation lands first and the
ballot's own re-read of `rounds.status` refuses it. Locking the season or the league would
serialise the wrong pair and buy nothing. M8; see DECISIONS.md.

**So `awaiting finalisation` is not observable over HTTP, by construction.** Every read of a
round in that phase finalises it before answering, which is what "the first request that
needs results" means. The phase is still real — it is what the database holds between a
ballot committing and the next request — and it is still what `roundPhase` derives, so the
redaction rules below apply to it and are tested against it directly. What no member can do
is *see* it. M8.

**Auto-extension is derived, and must be monotone.** The effective submission deadline is:

```
let t        = timestamp the 3rd submission arrived, or now if there are still fewer than 3
let backstop = original + 30 days
let derived  = t <= original
               ? original
               : min(backstop, the first original + k × increment that is strictly after t)

effective_submission_close = max(submission_closes_at, derived)
```

**`k` is found by stepping, not by dividing.** An earlier version of this document wrote the
same rule as `floor((t − original) / increment) + 1`, which is arithmetic on absolute
milliseconds — and every increment here is a league-local **calendar** day, so the two answers
differ by an hour on either side of a DST boundary. Stepping `k = 1, 2, …` and asking the
calendar each time cannot drift. It terminates: the backstop caps it at
`backstopDays / increment` steps, ten at the shipped values.

Note also that `t <= original` is *inclusive*. A third film arriving at the exact instant
submissions close arrived after them, and extends nothing.

`max` with the stored column serves two purposes: it absorbs whatever the tick has already
persisted, and it respects a commissioner who extended the deadline by hand (they can only
ever push it later — an attempt to pull it earlier is ignored, never silently honoured).

**The extension cascades to every downstream deadline — and `max()` applies at every link**,
so a commissioner can still extend a stuck `watching` or `voting` round:

```
effective_voting_opens  = max(voting_opens_at,  effective_submission_close + watchingDuration)
effective_voting_closes = max(voting_closes_at, effective_voting_opens     + votingDuration)
```

The `max()` at each link is what makes the two rules coexist: the cascade guarantees an
extension can never *shrink* a downstream window, while the stored column still lets the
commissioner push a deadline *later* by hand. Without it, recomputing the voting deadlines
purely from the template would silently discard every manual voting extension — and since a
round in `watching` or `voting` can never be cancelled, that is the only tool available for
a stuck one.

Without this, two things break. A 10-day extension would silently shrink the 21-day watching
window to 11 days — people would be given less time to watch *because* the round struggled to
fill. Worse, since the backstop allows the submission close to reach `original + 30d` while a
stored `voting_closes_at` sits at `original + 25d`, a round could derive as `submitting` and as
past its voting deadline **at the same time**. Deriving the whole chain from one anchor makes
that unrepresentable.

Keying on **the moment the round became viable** rather than on "are there fewer than 3 films
right now" is what makes this safe. The naive version — extend only while films < 3 — is
non-monotone: with the scheduler down, a round sitting at 2 films would show an extended
deadline, then the 3rd film arrives, the condition goes false, the deadline snaps back to the
stored past value, and the round jumps straight to `watching`, robbing members 4 and 5 of a
submission window they would have had if the tick had run. Deriving from the 3rd submission's
timestamp gives the same answer whether the tick ran or not. The tick persists the value to
`submission_closes_at` and sends the at-risk email. When the stored and derived values
disagree, the LATER of the two wins -- not simply the derived one. A lagging tick is then
harmless, and a commissioner who deliberately pushed a deadline out is not overruled.

### A phase ends when its work is done

A deadline is a **backstop, not a schedule**. A round does not wait out its clock once there
is nothing left to wait for:

| Phase | Ends early when | Then |
|---|---|---|
| `submitting` | **every active member** has submitted a film | the lineup is revealed and watching begins |
| `voting` | **every eligible voter** has submitted a ballot | the round finalises and the next one opens |

An *eligible voter* is a member with a submission in this round — a member who did not submit
cannot vote, so the round must not wait for them.

**The whole chain moves in with it.** Watching is measured from the moment submissions
actually closed, so it keeps its full 21 local days; the round simply finishes sooner. A
league of five who all submit on the first evening starts watching that evening rather than
three days later, and nobody's watch window is shortened to pay for it.

**This is the one `min()` in a document full of `max()`, and the distinction matters.** A
*deadline* still only ever moves later — the commissioner cannot pull one in, and a lagging
tick can never shorten a window. What ends early is the *phase*, because its condition is
satisfied: every member has done the thing the phase was waiting for. Nobody loses a window
they still wanted, which is exactly why this is safe and why "the deadline passed" and "the
work is done" have to stay separate ideas.

**It beats a manual extension**, deliberately. If a commissioner extended a stuck round and
the missing ballot then arrives, the round ends — the extension existed to buy time for work
that has now happened.

**The voting half is derived in M7 and materialised in M8**, and the order matters. The phase
has to become `awaiting finalisation` the moment the last ballot lands, with no write of any
kind — otherwise the round sits in `voting` with nothing left to wait for, and reactions stay
editable against ballots that can never change. Writing `round_results` and opening the next
round is finalisation, which is lazy and belongs to M8. The input the derivation takes is a
**count** of distinct voters, not timestamps: nothing downstream of voting is measured from
the last ballot, which is why `votes` carries no `created_at`.

**It is monotone, like everything else here.** Once the condition holds it cannot stop
holding: the roster is locked for the season, a submission cannot be withdrawn once the round
has three, and a ballot is final when submitted. So the early-close instant is as stable as
any stored timestamp, and a scheduler that never runs still derives the same phase — it only
delays the email.

**A quiet member suspends it, as they should.** One person who never submits means no early
close, and the deadline and the auto-extension govern exactly as before. The feature speeds
up a league that is keeping up; it does nothing for one that is not, which is the right way
round.

**Backstop expiry is derived, not stored.** A round derives as the terminal phase **`expired`**
when:

```
never reached 3 films  AND  now >= max(backstop, submission_closes_at)
```

**The comparison is `>=`, not `>`.** This document said `>` until M4 implemented it. At the
single instant where `now` equals that maximum, the strict version falls through every
remaining check and derives the round as **`watching`** — a round of fewer than three films,
which is the degenerate case the three-submission minimum exists to prevent. Since
`effective_submission_close` already equals `max(backstop, submission_closes_at)` whenever a
round has fewer than three films, the rule as implemented is simply *"past the effective
close, with the round still unfilled"*.

Note the `max()` again. Expiry keys off the **effective** close, not the raw backstop, so a
commissioner who deliberately extends past day 30 defers expiry rather than producing a round
that is simultaneously open for submissions and expired. The backstop caps the *automatic*
extension; it does not override a human decision. No stored decision is needed, which is why `rounds.status = 'cancelled'` means
*commissioner-cancelled* specifically — a deliberate human act — while `expired` is just the
clock. For season accounting the two are identical: neither counts toward season length, and
both append a replacement.

**The replacement round is materialised lazily**, on the same whichever-comes-first rule as
finalisation: the tick, or the first request that needs the league's current round. Without
this, a derived `expired` round would leave the season with nothing to open and the guarantee
below would be false.

This is a deliberate architectural choice — see DECISIONS.md. The guarantee it buys is
precise: **a missed or delayed scheduler run never changes any member's score, deadline or
phase. It delays email, nothing else.** Every state transition driven by the passage of time
is derived; `status` only ever records a human decision or a completed materialisation.

### Durations

Per-round, stored as absolute UTC instants, defaulting from a config template:

| Phase | Default |
|---|---|
| Submitting | 3 days |
| Watching | 21 days |
| Voting | 4 days |

Deadlines are generated at **20:00 local time** (config: `deadlineHourLocal`) in the
**league's** time zone, then displayed to each member in **their own** local time. Evening
rather than midnight, so "tonight" means the same day to everyone in the league's zone and a
deadline never lands while the whole group is asleep.

**A round that closes early is the one exception, and it is unavoidable.** When every active
member has submitted, the chain is measured from the moment the last one did — see
[A phase ends when its work is done](#a-phase-ends-when-its-work-is-done) — so voting opens
at *that* wall-clock minute, 21 local days on, and not at 20:00. The alternative would be to
round forward to the next 20:00, which costs the league up to a day for no reason, or to
shorten the watching window, which the whole cascade exists to prevent. Any copy that names
the deadline hour beside a deadline must therefore check that the deadline really is at it;
`isAtDeadlineHour` is that check, and the M5 live run found the note printed beside 7:39 PM
before it existed.

The rule is exactly that — *the deadline hour, N local days on* — and **not** "at least N × 24
hours away". So a window can be up to four hours short of its nominal length, and only ever
that: the shortfall is `the anchor's local time − 20:00`, which is non-zero only when the
anchor falls between the deadline hour and midnight. Every round but the first chains from a
20:00 instant and is therefore exact, so this reaches one submission window, in a season
started late in the evening, which auto-extends anyway if it does not fill. See DECISIONS.md.

**All durations are added in league-local calendar terms, then converted to UTC** — "+21 days"
means the same wall-clock hour 21 local days later, not 504 fixed hours. This applies to the
phase template *and* to extension increments. Adding fixed hours to an absolute instant would
drift deadlines to 19:00 or 21:00 across a DST boundary, which the DST test in PLAN.md M4
exists to catch.

### Short rounds

A round needs **3 submissions** to proceed past `submitting`.

- If the submission deadline passes with fewer, the deadline **auto-extends** by a config
  increment (**default 3 days**) and every member is notified that the round is at risk.
- Extensions repeat until there are 3 submissions or the backstop fires.
- The **commissioner may cancel** a stalled round at any point while it is still `submitting`.
- A **backstop** **expires** the round **30 days past its original submission deadline** — or
  past a later deadline the commissioner set by hand, whichever is later — so a league whose
  commissioner has also gone quiet cannot freeze permanently.
- **A round that has reached `watching` can never be cancelled or expire.** Once there are 3
  submissions and people are watching, neither the backstop nor the commissioner can end it.
  (A `scheduled` or `expired` round *can* be marked `cancelled`, but only as a consequence of
  ending the season early — see Season lifecycle.) Films have been submitted and people are watching them; destroying that round would
  throw away work members have already done. A stuck `watching` or `voting` round is handled
  by the commissioner extending its deadline, not by cancellation.
- A cancelled round does not count toward season length. A replacement round is appended
  to the end of the season.

---

## Season lifecycle

- A season is **4–8 rounds**, default 6, chosen by the commissioner.
- **Drop-lowest** is a league setting, **on by default and labelled "(recommended)"**. When
  on, each player's single lowest round score is excluded from their season total, at any
  planned season length. Exactly one round is ever dropped, regardless of length. The sole
  exception is a season ended early with fewer than 3 counting rounds — see below.
- **What locks when round 1 opens:** the roster, and the drop-lowest setting. These cannot
  change for the rest of the season.
- **What does not lock:** the number of rounds. `seasons.planned_rounds` is a *minimum*, not a
  ceiling. The commissioner may **add rounds** mid-season up to the hard maximum of 8, and may
  **end a season early**. Adding a round updates `planned_rounds`; attempting to exceed 8 is
  rejected. Because the drop count is fixed at one regardless of length, adding a round can
  never retroactively change how earlier rounds are scored.
- **Cancelled rounds don't count against the maximum.** The 8-round cap counts *counting*
  rounds, not `rounds` rows. An 8-round season that loses one to cancellation still appends a
  replacement, so `index` can exceed 8 while the number of rounds that score stays at 8.
- **Ending a season early** depends on the current round's derived phase, across all six:

  | Phase | End-early |
  |---|---|
  | `scheduled`, `submitting`, `expired` | **Allowed.** The round is discarded — `status = 'cancelled'`, since ending the season is a commissioner decision and this is its consequence. |
  | `awaiting finalisation` | **Allowed**, but the round is finalised first and counts normally. Voting has closed; there is a real result to include. |
  | `watching`, `voting` | **Rejected.** The round can be neither cancelled nor finalised, so there is no coherent standing to publish. Wait, or extend and let it finish. |
- On an early end, standings come from the rounds that completed. If fewer than **3** counting
  rounds completed, **drop-lowest is not applied** even when the setting is on: dropping one
  from a 2-round season leaves a single round deciding the title. This threshold is a judgment
  call, not a measured one — the simulation compared 3-round seasons *without* a drop against
  4+ round seasons *with* one, so it says nothing about a 3-round season with a drop. Below 2
  completed rounds no champion is recorded; `seasons.status` becomes `abandoned`.
- **The live leaderboard uses the same rule as a final standing** — it shows what the table
  would be if the season ended now, including drop-lowest once 3 rounds have finalised. No
  separate "provisional" scoring.
- Champion is the **highest season total**. Ties break on: most round wins → highest single
  round score → shared title.
- **Tiebreakers use every round played, including a dropped one.** A round win is a matter of
  record and is not erased by the drop; likewise the highest single-round score is the best
  score achieved, dropped or not. Only the *points total* excludes the dropped round.
- The leaderboard shows season points and round wins.
- When a season ends the league may start a new one, from zero.

### Starting a season requires 3 members

A league is created with one member and has **no season row at all** until the commissioner
starts one; there is no league-level status column. `POST /api/leagues/:id/seasons` is
rejected while the league has fewer than **3** active members, so round 1 can never open with
2 people — which matters because a round needs 3 submissions to run and a 2-person league
could never produce one.

**A 3-member league has no slack.** The league minimum and the per-round submission minimum
are both 3, so in a 3-person league a single member who doesn't submit stops the round
running at all: it auto-extends, and if they never submit, the backstop eventually expires it
and a replacement is appended. Such a member does *not* quietly score 0 — nobody scores,
because the round never happens. This is a known property of the smallest league size, not a
bug, and it is why 4–5 members is the better experience.

### Roster is locked

No joins, no leaves, no removals once round 1 opens. In a league of 4 or more, a member who
goes quiet simply scores 0s and stays on the roster.

**Only the commissioner ends a membership.** They may kick any other member, and they may
leave themselves — but only by naming a successor first. There is no self-leave for an
ordinary member: the way out of a league is being kicked. Both powers are available
**before round 1 and between seasons**, never while a season is running.

---

## Scoring

All values below live in config (`packages/core/src/config.ts`), not scattered through the code.

Let **E** = number of films a given voter is eligible to rank = (submissions in the round) − 1.

| Rule | Value |
|---|---|
| First place on a ballot | **E** points, then E−1, E−2, … for each place below |
| A film that voter **skipped** | **1** point — the minimum, never more than a ranked film |
| **Skip penalty** | **2** points off your *own* film's score, per film you skipped |
| No submission | Cannot vote. Scores **0**. |
| Submitted but ranked nothing | Scores **0**. Their skips still award 1 point to every other film. |
| Floor | A round score never goes below **0**. Skipping enough films *can* take you to 0. |

A member's round score:

```
if no submission            -> 0
else if ranked no films     -> 0        (films_skipped is still recorded as E)
else                        -> max(0, points_received − 2 × films_skipped)
```

The explicit "ranked no films" case is still required even though the floor is 0: a member
whose film scored well could have `points_received − penalty > 0` despite never voting.
`round_results` records their real `points_received` and `films_skipped = E`; only `score`
is forced to 0. Worked examples C and F show this.

**A round can end with no winner.** If every member scores 0, no round win is recorded. See
worked example F.

### What these numbers do and don't guarantee

**Three** properties hold universally. All figures below come from a search that varies **every
voter's ballot** — exhaustive for 3- and 4-film rounds (125 and 65,536 configurations), and a
**seeded** sample of 2,000,000 for 5-film, where the full space is 1.16 billion.

A **"decision"** throughout this section means one `(configuration, focal voter, candidate
film)` triple: for each configuration, one designated voter is asked, for each film not on
their ballot, whether skipping it beats appending it. One focal voter per configuration, which
is why decision counts are slightly below configuration counts (a focal voter has on average
64/65 unranked films at 5 films).

**Reproducibility matters here.** The PRNG is **xoshiro128\*\*, seeded through splitmix32 with
seed `0x5eed1eaf`**, drawing each voter's ballot by rejection sampling rather than modulo. The
regression test in `packages/core` pins that generator, that seed and the 2,000,000-configuration
sample, so every 5-film figure below **at the chosen penalty of 2** is reproducible with
`pnpm verify`. The penalty-1 and penalty-3 rows describe settings the league does not ship, so
they are pinned by `pnpm figures` instead, which regenerates and asserts the whole table. An earlier version of this analysis used a naive LCG
whose output was biased enough to produce 3.3% more decisions than a uniform sample should —
the conclusions were unaffected, but unreproducible numbers in a spec are a trap, and the
figures below are **not** the ones that version produced.

1. **A ranked film never receives less than a skipped one, from the same voter.** *Proved:* a
   skipped film receives 1, the minimum any film can receive; the lowest *ranked* position on
   that same ballot is worth `E − k + 1 ≥ 1`. Strictly more whenever the ballot is partial.
   *(Checked over **every** ballot at E = 2, 3 and 4 rather than sampled — a voter's awards
   depend only on their own ballot, so that settles it for every league size we allow.)*
   **Careful with the wording:** "skipped" means *not ranked, for any reason* — a film you
   watched but left off your ballot is a skip. And "a skipped film gets the same as last place"
   is **false** on a partial ballot: rank two of four and your lowest-ranked film gets 3 while
   your skipped films get 1. Worked example E shows exactly this. The claim is *never more*,
   not *the same as*.
2. **Ranking a film never lowers your own score.** *Proved:* appending a film to your ballot
   reduces `films_skipped` by exactly 1 and leaves `points_received` untouched, so the score
   moves by `+2` or is unchanged at the floor — never down. This is the property that makes
   skipping self-defeating. *(Regression check on the implementation, not the evidence:
   1,967,066 decisions, 0 violations.)*
3. **Participating is never worse than not submitting.** *Proved:* a member who ranked at least
   one film scores `max(0, …) ≥ 0`, and a no-show scores exactly 0. They can tie at 0 — that is
   the accepted cost of skipping heavily, not a bug.

All three are provable from the formula; the empirical runs guard the implementation against
regressing, they are not the argument.

A fourth, stricter property **does not hold, and cannot be made to hold.** Measured as a
*margin against one specific rival*, skipping sometimes beats ranking: the rival loses more
than you do. It happens when you are pinned at 0, where ranking costs you nothing you haven't
already lost. No skip-penalty value removes it:

| Violations, all cases (floor 0) | 3-film | 4-film | 5-film |
|---|---|---|---|
| penalty 1 | 0 | 882 | 365,951 |
| **penalty 2 (chosen)** | 12 | 5,325 | **54,957** |
| penalty 3 | 24 | 10,725 | 162,681 |

**At penalty 2**, most of those are a voter who ranked **nothing at all** and scores 0 either
way — they cannot gain a point, only deny one. It accounts for *all* 12 of the 3-film cases,
*all* 5,325 of the 4-film cases, and 40,017 of the 54,957 5-film cases (73%). That proportion
is a property of penalty 2, not of the table: it is 1.3% at penalty 1 and 57% at penalty 3. Excluding forfeiture,
the only surviving cases are in 5-film rounds, where the voter had already ranked exactly one
film:

| Voter had ranked exactly one film | 3-film | 4-film | 5-film |
|---|---|---|---|
| penalty 1 | 0 | 0 | **361,095 of 366,699 — 98.5%** |
| **penalty 2 (chosen)** | **0** | **0** | **14,940 of 366,699 — 4.1%** |

At floor 0 there is no third category at **any** penalty: every violation at every round size
is either forfeiture or a voter who had ranked exactly one film. What penalty 3 adds is
non-forfeiture violations in *4-film* rounds (1,428 of 10,725), which neither penalty 1 nor
penalty 2 produces. The only measured case of a violation by a voter who had ranked two or
more films is penalty 3 at floor **1** — a combination the league ships neither half of.

Penalty 1 fails almost every 5-film case where a voter ranked exactly one film — the realistic
"only got through one of them" month, at the maximum league size. Penalty 2 leaves no
non-forfeiture case at all in 3- and 4-film rounds.

In every surviving violation the skipper scores **0** — they are destroying their own round to
deny a rival a few points, not winning. Season simulation confirms it: in a 4-player, 6-round
season, a player who always skips the leader's film wins **13.3%** of seasons against **29.4%**
for honest ranking. `skipped = 1` and `penalty = 2` move together; if either changes,
re-derive both and re-run the search varying every voter's ballot.

---

## Worked examples

These are the authoritative fixtures. `*` marks the minimum point awarded to a film that
voter skipped.

### A — four films, everyone ranks everything

4 films, so each voter ranks up to 3; first place is worth 3.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:3 + C:3 + D:3 = 9 | — | **9** |
| B | A:3 + C:2 + D:2 = 7 | — | **7** |
| C | A:2 + B:2 + D:1 = 5 | — | **5** |
| D | A:1 + B:1 + C:1 = 3 | — | **3** |

Winner: **A**

### B — five films, A ranks only two of four

5 films, so each voter ranks up to 4; first place is worth 4.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:4 + C:4 + D:3 + E:2 = 13 | −4 (2 skipped) | **9** |
| B | A:4 + C:3 + D:4 + E:1 = 12 | — | **12** |
| C | A:3 + B:3 + D:2 + E:4 = 12 | — | **12** |
| D | A:1* + B:2 + C:2 + E:3 = 8 | — | **8** |
| E | A:1* + B:1 + C:1 + D:1 = 4 | — | **4** |

Winner: **B and C** (shared round win)

### C — one member never submits, one submits but never votes

4 films, so each voter ranks up to 3; first place is worth 3.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:3 + C:3 + D:1* = 7 | — | **7** |
| B | A:3 + C:2 + D:1* = 6 | — | **6** |
| C | A:2 + B:2 + D:1* = 5 | — | **5** |
| D | A:1 + B:1 + C:1 = 3 | −6 (3 skipped) | **0** (ranked nothing) |
| E | n/a — no film in the round | n/a | **0** (no submission) |

Winner: **A**. Three things to note. D still hands 1 point to every other film despite scoring
0. D's own film genuinely receives 3 points, and `round_results` records that alongside
`films_skipped = 3` — but `score` is 0 because the "ranked nothing" case is evaluated before
the floor. Here `max(0, 3 − 6)` happens to give 0 too, but the explicit case is still
required: a non-voter whose film scored well can have `points_received − penalty > 0`, and
must still be forced to 0. E could not vote at all, and has no
`points_received` because E has no film in the round. Conservation: awarded = A's 6, B's 6,
C's 6 and D's 3 = **21**; received = 7+6+5+3 = **21**.

### D — three films, the smallest round that can run

3 films, so each voter ranks up to 2; first place is worth 2.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:2 + C:2 = 4 | — | **4** |
| B | A:2 + C:1 = 3 | — | **3** |
| C | A:1 + B:1 = 2 | — | **2** |

Winner: **A**

### E — skipping drives a score to 0

4 films. A is skipped by everyone and also skips two films.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:1* + C:1* + D:1* = 3 | −4 (2 skipped) | **0** (floored; raw −1) |
| B | A:3 + C:3 + D:3 = 9 | −2 (1 skipped) | **7** |
| C | A:1* + B:3 + D:2 = 6 | −2 (1 skipped) | **4** |
| D | A:1* + B:2 + C:2 = 5 | −2 (1 skipped) | **3** |

Winner: **B**. A participated and still scored 0 — nobody watched their film, and they skipped
two themselves. This is the intended cost of skipping, not an edge case to be smoothed over.

### F — near-total disengagement, and a round with no winner

3 films. Only A ranks anything, and only one film.

| Member | Points received | Skip penalty | Round score |
|---|---|---|---|
| A | B:1* + C:1* = 2 | −2 (1 skipped) | **0** |
| B | A:2 + C:1* = 3 | −4 (2 skipped) | **0** (ranked nothing) |
| C | A:1* + B:1* = 2 | −4 (2 skipped) | **0** (ranked nothing) |

Winner: **none.** Every member scored 0, so no round win is recorded and the round contributes
nothing to anyone's season total. B and C genuinely receive 3 and 2 points — note that B and C,
despite ranking nothing themselves, still award 1 point to each *other's* film as well as to
A's. `round_results` stores those totals; both score 0 for having ranked nothing.

Conservation check: awarded = A's 2+1, B's 1+1, C's 1+1 = **7**; received = 2+3+2 = **7**.
Each example above states only what a member *received*; the ballots that produce it are
reconstructed in `packages/core/src/scoring.test.ts`, and every example asserts its own
conservation total, so a table and its fixture cannot drift apart silently.

---

## Data model

Postgres via Supabase, schema and queries in `packages/db` (Drizzle). Every table has RLS
enabled and **no permissive policies** — all access is server-side through the API using the
service role. See [Visibility and security rules](#visibility-and-security-rules).

```
profiles            id (= auth.users.id), display_name, created_at

leagues             id, name, commissioner_id → profiles, time_zone (IANA),
                    invite_code (unique), max_members, created_at
                    -- max_members defaults to config.maxLeagueSize (5) and is CHECKed
                    -- between config.minLeagueSize (3) and 5. There is no min_members
                    -- column: the 3-member minimum is a precondition for starting a
                    -- season, not a property of the league.

league_members      league_id, user_id, role ('commissioner'|'member'),
                    joined_at, departed_at, status ('active'|'departed')
                    PK (league_id, user_id)
                    -- A departed member keeps their row so past-season standings stay
                    -- intact and attributable. They do NOT count toward max_members
                    -- or toward the 3-member precondition for starting a season.
                    -- Departure is NOT permanent: a departed member who is given a
                    -- current invite code rejoins like anyone else, subject to the
                    -- cap and the roster lock, and their row is reactivated rather
                    -- than duplicated (the primary key is (league_id, user_id)).
                    -- Reactivation resets `role` to 'member' and `joined_at` to the
                    -- moment they returned -- nothing historical is attributed by
                    -- either column, and a member who left months ago should not
                    -- reappear at the top of the roster. Because the roster is
                    -- locked during a season, status only ever changes before
                    -- round 1 or between seasons.

seasons             id, league_id, number, planned_rounds, drop_lowest (bool),
                    status ('complete'|'abandoned'|null), settings_locked_at,
                    champion_ids (uuid[]), started_at, ended_at
                    -- status is NULL while running; setup-vs-active is derived from
                    -- whether round 1 has opened. `abandoned` = ended early with fewer
                    -- than 2 counting rounds, so no champion was determined.
                    -- champion_ids is an array because titles can be shared.
                    -- planned_rounds counts COUNTING rounds only: a commissioner adding
                    -- a round increments it; an auto-appended replacement for a
                    -- cancelled/expired round does not.
                    planned_prompts (text[], default '{}')
                    -- Prompts for rounds that have NOT been written yet, oldest first.
                    -- Rounds materialise one at a time -- N+1 when N finalises -- so
                    -- there is nowhere to put round 4's prompt in January. This is
                    -- where it waits; finalisation takes the head as it writes or
                    -- rebases the next round, and only when that round has no prompt
                    -- of its own. An empty queue is the ordinary state and is exactly
                    -- the behaviour that predates the column.
                    -- NOT "write all N rounds up front with their prompts": phase is
                    -- derived, `scheduled` holds only while now < opens_at, and
                    -- finalisation rebases the NEXT round alone. Rounds 3..N would sit
                    -- on placeholder timestamps, and one extension to round 1 pushes
                    -- the chain past them -- at which point round 3 derives as
                    -- `submitting` beside round 2. See DECISIONS.md.

rounds              id, season_id, index, prompt (nullable until set),
                    opens_at, submission_closes_at, voting_opens_at, voting_closes_at,
                    -- opens_at is an INPUT: it is set when the season starts (or when a
                    -- prompt rebases the round) and the phase function reads it.
                    -- The other three are a FLOOR: each effective deadline is
                    -- max(stored, derived), so the stored value can only ever push a
                    -- deadline LATER. That is how a commissioner's manual extension
                    -- survives the cascade, and why a lagging tick can never shorten
                    -- anyone's window.
                    -- submission_closes_at is BOTH: it is the deadline the round is
                    -- actually waiting for, generated three local days on at the
                    -- deadline hour.
                    -- voting_opens_at and voting_closes_at are ONLY a floor, and are
                    -- therefore created at the EARLIEST instant each could ever fall:
                    -- 21 and 25 local days past opens_at, where they would land if
                    -- every member submitted the moment the round opened. Writing the
                    -- duration template's prediction instead -- submission_closes_at
                    -- + 21 -- puts them ABOVE the chain of any round that closes early,
                    -- and max() then silently restores the deadline chain and cancels
                    -- "A phase ends when its work is done" for every league that keeps
                    -- up. A floor should hold a deadline open only because a human
                    -- decided to; a template is not a decision. M5 corrected this.
                    -- The consequence for the scheduler: NOTHING may ever persist a
                    -- value into voting_opens_at or voting_closes_at except a
                    -- commissioner's manual extension. A tick writing the deadline
                    -- chain into either would be indistinguishable from one.
                    original_submission_deadline, extension_count,
                    -- extension_count RECORDS how many extensions have been announced.
                    -- It is never an input to scoring, phase, or the occurrence key --
                    -- it under-counts whenever a tick was missed. The authoritative
                    -- deadline is always the max() of the stored column and the derived
                    -- value (see "Phase is derived"), so a stored column can lag behind
                    -- without ever shortening a window.
                    status ('active'|'cancelled'|'finalised'),
                    cancelled_at, replaces_round_id
                    UNIQUE (season_id, index)
                    -- status holds ONLY non-derivable states; scheduled/submitting/
                    -- watching/voting are computed from the timestamps. See
                    -- "Phase is derived, not stored".
                    -- Round N+1's timestamps are written -- or REBASED, if the
                    -- commissioner appended it early -- when round N finalises, by
                    -- chaining from the instant of that finalisation and not from
                    -- round N's voting_closes_at. The two differ whenever round N
                    -- closed early, and SPEC says "the next round opens
                    -- IMMEDIATELY": chaining from the column would leave the league
                    -- waiting out a clock nothing is watching. This corrects an
                    -- earlier wording here; M8 implemented it.
                    -- They are absolute instants from that moment on, so an
                    -- extension to round N shifts round N+1 only if N+1 has not yet
                    -- been materialised. A round with a null prompt cannot open: the
                    -- season stalls in `scheduled` and the commissioner is emailed
                    -- daily until a prompt is set. Setting the prompt REBASES all five
                    -- timestamps from that moment using the duration template --
                    -- including original_submission_deadline, which anchors the
                    -- backstop. Miss it and a round stalled for 31 days would open
                    -- already expired. A round stalled for a week must not open with a
                    -- week already burnt off its submission window.

films               tmdb_id (PK), title, release_year, runtime, overview,
                    poster_path, backdrop_path, director, lead_actor, top_cast,
                    collection_id, collection_name, trailer_key, cached_at
                    -- top_cast is TMDB's billing order, capped at config.castCachedPerFilm,
                    -- added in M6 because § Watch puts "cast" on the film card and
                    -- lead_actor is one name. A CHECK keeps lead_actor equal to
                    -- top_cast[1]: one is the overlap warning's input and the other is
                    -- the card's content, but they are the same fact, and a refreshed
                    -- cache must not warn about an actor the card does not list.
                    -- Watch providers ("where to stream it") are deliberately NOT here.
                    -- They are a property of the film AND a region AND a week, so they
                    -- are fetched live per request -- see § Watch step 2.
                    -- server-side TMDB cache; never fetched from the browser.
                    -- collection_name is stored as well as the id because the overlap
                    -- warning NAMES the collection, and a CHECK keeps the two present
                    -- or absent together -- a row with an id and no name would produce
                    -- a warning with nothing to say.
                    -- director is the first crew member credited as such; lead_actor
                    -- is TMDB's first cast entry, which is its billing order. Both are
                    -- nullable: TMDB credits nobody on plenty of older films, and a
                    -- null is NOT a match -- two films with no director do not share
                    -- one.

submissions         id, round_id, user_id, tmdb_id → films, created_at, updated_at
                    UNIQUE (round_id, user_id)   -- one film each
                    UNIQUE (round_id, tmdb_id)   -- no duplicates in a round

watches             id, round_id, user_id, submission_id, reaction (text), created_at
                    UNIQUE (round_id, user_id, submission_id)
                    FOREIGN KEY (submission_id, round_id)
                      REFERENCES submissions (id, round_id) ON DELETE CASCADE
                    CHECK  btrim(reaction) <> ''
                    -- A watch row means "I watched this". reaction is NOT NULL and must
                    -- be non-empty after trimming -- the API rejects a blank string
                    -- rather than storing it, and the CHECK is what makes the empty row
                    -- unrepresentable. "Leave this blank" in the placeholder means
                    -- "don't create a watch row at all", i.e. you haven't seen it.
                    -- The foreign key is COMPOSITE, which is why `submissions` also
                    -- carries a unique on (id, round_id). Without it `round_id` here is
                    -- an unchecked claim, and a reaction to one round's film could be
                    -- filed under another round -- where results night would read it.
                    -- `created_at` is when the member watched the film and does NOT
                    -- move when they edit the line; editing a typo is not watching it
                    -- again. There is no DELETE: SPEC's API outline lists the PUT
                    -- alone, and a blank reaction is a refusal rather than an un-watch,
                    -- so clearing the box cannot silently undo a watch. M6.
                    -- A member may NOT mark their OWN film watched -- 403. SPEC did not
                    -- say so; `votes` already CHECKs the equivalent, a reaction cannot
                    -- mean "I have seen this" for a film you chose, and results night
                    -- would render it as talking to yourself. See DECISIONS.md. M6.

votes               id, round_id, voter_id, submission_id, rank (int)
                    UNIQUE (round_id, voter_id, submission_id)  -- votes_one_place_per_film
                    UNIQUE (round_id, voter_id, rank)           -- votes_one_film_per_place
                    CHECK  rank >= 1
                    CHECK  voter_id <> submission.user_id   -- enforced in core + trigger
                    FOREIGN KEY (submission_id, round_id)
                      REFERENCES submissions (id, round_id) ON DELETE CASCADE
                    -- Ranks MUST be contiguous 1..k with no gaps. A ballot of {1,3} is
                    -- rejected at the API, not silently scored. Scoring awards
                    -- (E − rank + 1) points, so a gap would otherwise be ambiguous:
                    -- it could mean "second place left empty" or "two films ranked".
                    -- Contiguity is a property of the ballot as a whole and cannot be a
                    -- row constraint; the CHECK above is only the floor.
                    -- The own-film rule is a TRIGGER (`votes_not_your_own_film`), because
                    -- the two columns live in different tables and a CHECK cannot see
                    -- past its own row. M7.
                    -- There is NO `created_at`, and no update: a ballot is written once,
                    -- in one transaction, and never touched again. Nothing is measured
                    -- from when a ballot arrived -- the watching window is measured from
                    -- the last FILM, and finalisation records its own `finalised_at`.
                    -- Finality is also structural: every valid ballot ranks at least one
                    -- film and its ranks start at 1, so a second ballot always carries a
                    -- rank-1 row and always collides with votes_one_film_per_place. The
                    -- API takes a row lock on the round anyway, to turn that collision
                    -- into a refusal rather than a 500. M7.
                    -- The composite foreign key is the one `watches` has, for the same
                    -- reason: without it `round_id` here is an unchecked claim, and a
                    -- ballot cast in one round could be counted in another.

round_results       round_id, user_id, points_received, films_skipped, penalty,
                    score, is_round_winner, finalised_at
                    PK (round_id, user_id)
                    -- Materialised once at finalisation; history is immutable, and
                    -- a TRIGGER (`round_results_is_immutable`) is what makes that a
                    -- guarantee rather than a sentence. UPDATE only: DELETE has to
                    -- stay open because round_id cascades, and blocking it would
                    -- make a round undeletable. M8.
                    -- CHECKed non-negative, and a round winner must have scored
                    -- something -- the row-by-row converse of "a round where
                    -- everyone scores 0 has no winner".
                    -- A row is written for EVERY active member. All columns are NOT
                    -- NULL. A member who never submitted gets points_received 0,
                    -- films_skipped 0, penalty 0, score 0 -- real zeroes, not nulls.
                    -- The leaderboard and drop-lowest both need a 0 to work with;
                    -- absent or null rows would make "your lowest round" ambiguous.
                    -- (The worked-example tables render that case as "n/a" for human
                    -- readability; the stored row is zeroes.)

notifications       id, user_id, kind,
                    subject_type ('round'|'season'), subject_id,
                    occurrence (text, default ''), sent_at
                    UNIQUE (user_id, kind, subject_type, subject_id, occurrence)
                    -- Polymorphic subject because season_ended is season-level and has
                    -- no round to key on. `subject_id` therefore carries NO foreign
                    -- key: two nullable columns and a CHECK would buy referential
                    -- integrity for rows nothing ever joins.
                    -- `kind` is an ENUM over the eleven values in § Notifications,
                    -- generated from the list in packages/core. A typo in a free-text
                    -- kind produces a dedup key that collides with nothing, and mails
                    -- the league every tick forever.
                    -- `occurrence` is NOT NULL with an empty default rather than
                    -- nullable: two NULLs do not collide in Postgres, so a nullable
                    -- column would make the unique key useless for the nine once-only
                    -- kinds.
                    -- `occurrence` exists because several kinds legitimately REPEAT for
                    -- the same subject and would otherwise be sendable only once ever.
                    -- Each repeating kind derives it from the thing that changed:
                    --   round_extended      -> the derived extension index, NOT
                    --                          extension_count (which records only what
                    --                          has been announced and under-counts
                    --                          whenever a tick was missed). This kind
                    --                          covers AUTO-extension only.
                    --   deadline_extended   -> the new deadline. Fires when the
                    --                          COMMISSIONER extends a live deadline by
                    --                          hand, which the derived extension index
                    --                          never moves. Without this kind a manual
                    --                          extension of a stuck watching/voting
                    --                          round would be silent -- and league-wide
                    --                          visibility is the only check on that
                    --                          power.
                    --   submission_48h      -> the effective deadline it refers to;
                    --   voting_48h             an extension moves the deadline, so the
                    --                          new warning is a new occurrence
                    --   prompt_needed       -> league-local date ('2027-03-04'), daily
                    -- Everything else leaves it '' and is therefore once-only.
```

**`round_results` is written once and never updated.** Recomputing a finalised round is a bug,
not a feature — it is how retroactive scoring changes would sneak in.

---

## API outline

All data access goes through these routes. There is no direct database access from any
client. Every route resolves the caller's session, then checks league membership before
touching data. A mobile client calls exactly the same endpoints.

```
POST   /api/auth/code                 send a 6-digit sign-in code
POST   /api/auth/verify               exchange code for a session
GET    /api/me                        my id and display name. Added in beta for the
                                      header's account menu, which cannot read the
                                      profile directly: `app/shell.tsx` is rendered by
                                      two 'use client' files and therefore ships to the
                                      browser.
PATCH  /api/me                        set or change my display name
POST   /api/auth/sign-out             end this session. Local scope only -- it does not
                                      revoke the member's other devices.

GET    /api/leagues                   leagues I belong to
POST   /api/leagues                   create a league (I become commissioner)
GET    /api/leagues/:id               league detail + current round + standings
PATCH  /api/leagues/:id               commissioner: name, time zone
POST   /api/leagues/:id/invite        commissioner: rotate invite code
POST   /api/leagues/join              redeem an invite code
DELETE /api/leagues/:id/members/:uid  commissioner: kick a member
                                      (before round 1 or between seasons)
DELETE /api/leagues/:id/members/me    COMMISSIONER ONLY: hand over and leave.
                                      Body {successorId} is required whenever anyone
                                      else remains; a sole member leaving deletes the
                                      league. An ordinary member gets 403 -- they
                                      cannot leave, only be kicked.
POST   /api/leagues/:id/transfer      commissioner: hand over the role and stay
                                      (before round 1 or between seasons)

GET    /api/leagues/:id/seasons       every season this league has played, newest
                                      first, each with its final table. The past-seasons
                                      archive. Added in M8, which is when there was a
                                      table to archive.
POST   /api/leagues/:id/seasons       commissioner: configure and start a season.
                                      Requires >= 3 active members. Round 1 opens for
                                      submissions IMMEDIATELY unless `opens_at` is given,
                                      which is the moment the roster and drop-lowest lock.
PATCH  /api/seasons/:id               commissioner: rewrite `planned_prompts`, the
                                      prompts for rounds that have not been written yet.
                                      The whole list at once, because every finalisation
                                      pops the head and an index into it is not stable.
                                      Refused once the season has finished. It can only
                                      ever change a round nobody has seen -- a round that
                                      exists owns its own prompt and is edited through
                                      PATCH /api/rounds/:id, which refuses once it opens.
POST   /api/seasons/:id/rounds        commissioner: append a round mid-season (max 8)
POST   /api/seasons/:id/end           commissioner: end a season early. Rejected while
                                      the current round is `watching` or `voting`.
                                      EVERY live round of the season is cancelled, not
                                      only the current one: a commissioner who appended
                                      a round leaves a second, and a scheduled round in
                                      an ended season is one that can never open.

GET    /api/rounds/:id                round detail, redacted by phase
PATCH  /api/rounds/:id                commissioner: prompt (pre-open only) / deadlines.
                                      Deadlines can only ever be pushed LATER — the
                                      derivation takes max(stored, derived), so an
                                      earlier value would be silently ignored. The API
                                      rejects it rather than appearing to accept it.
POST   /api/rounds/:id/cancel         commissioner: cancel a stalled round

GET    /api/rounds/:id/search?q=      TMDB search, proxied server-side. Results flag a
                                      film the league has already PLAYED, and never one
                                      picked in THIS round -- see rule 8 below.
PUT    /api/rounds/:id/submission     create or change my pick. The overlap warning is a
                                      CLICK-THROUGH: the first call is refused 409
                                      `overlap_warning` carrying the overlaps and writes
                                      nothing, and the same call with
                                      `acknowledgeOverlap` goes through. A 200 with
                                      warnings attached is a warning nobody reads.
                                      Acknowledging never buys past the two real blocks.
DELETE /api/rounds/:id/submission     withdraw; blocked once the round has 3 submissions

PUT    /api/rounds/:id/watches/:sid   mark watched + reaction. The same call edits it, and
                                      there is no DELETE. 403 on your own film; 404 -- not
                                      400 -- for a submission that is not in this round,
                                      since a submission id is what the hidden lineup is
                                      keyed by; 400 on a blank reaction.
GET    /api/rounds/:id/films/:tmdbId/providers?region=
                                      where to watch one film, live from TMDB. The film
                                      must be in THIS round's revealed lineup, so the
                                      proxy cannot be spent on anything else and cannot
                                      answer for a film whose presence is still hidden.
PUT    /api/rounds/:id/ballot         submit my ranking. FINAL -- a second call is rejected,
                                      not an update. Closes the round if it is the last one.
                                      Body is {ranking: [{submissionId, rank}]} -- EXPLICIT
                                      places, not array order, because "a ballot of {1,3} is
                                      rejected at the API" is a rule a bare list of ids
                                      cannot express. 403 on your own film and on a member
                                      who never submitted; 404 -- not 400 -- for a
                                      submission that is not in this round, as the watch
                                      route does; 400 on a duplicate, a gap, or a ballot
                                      that ranks nothing.
GET    /api/rounds/:id/results        403 until finalised

POST   /api/internal/tick             scheduler: advance rounds, send mail (bearer secret)
```

---

## Visibility and security rules

These are **tested**, not merely intended. See PLAN.md milestone verification.

1. **Non-members see nothing.** Any request for a league, round, submission, ballot or
   result by a non-member returns 404 — not 403, which would confirm the league exists.
2. **Submitter identity is hidden until the round is finalised.** During `watching` and
   `voting`, the API must not return `submissions.user_id`, nor anything derived from it,
   nor an ordering that leaks it — **the lineup is served alphabetically by title**, because
   arrival order is public from the "2 of 3 films in" counter and would hand over the whole
   mapping. This is a **security property, not a UX flourish**: the
   simulation showed a player who can identify the leader's film and rank it last lifts their
   title chances from 29.4% to 36.1%. Hiding submitters is what makes that attack impossible.
3. **Reactions are hidden until finalised**, for the same reason.
4. **Ballots are private to their author until the round finalises.** How many ballots are
   in is not: a count names nobody, exactly as the "2 of 3 films in" counter does during
   `submitting`, and a round ending early is public by definition. After finalisation,
   results show the per-voter breakdown (`B:4 + C:4 + D:3 + E:2 = 13`). Since submitters are
   revealed at the same moment, this means **every member can reconstruct every other
   member's full ranking once the round closes** — you will know who ranked your film last.
   That is intended, not a leak: it is the substance of results night. What matters is that
   nothing is visible *while voting is open*, when it could change behaviour.
5. **The commissioner has no visibility exemption.** They see exactly what members see.
6. **RLS is enabled on every table with no permissive policies.** Clients hold an anon key
   that can read nothing. The service-role key never leaves the server.
7. **TMDB is proxied.** The API key is server-side only; the browser never sees it.
   Membership is checked *before* TMDB is called, so a non-member holding a round id
   cannot spend the rate limit either. Proven two ways: a test over the source that
   fails if a `'use client'` module imports anything server-only, and a real production
   build grepped for every secret's **value**.
8. **Search must not become an oracle for the hidden lineup.** A search result may say
   that the league has already *played* a film -- that is in finished rounds every
   member can read -- and must never say that somebody has already *picked* one in the
   round being submitted to. A flag there turns rule 2 into a typing exercise: search,
   read the flags, repeat, until the lineup is reconstructed. The duplicate is refused
   at submit time instead, one film at a time, which § Edge cases requires anyway.
   The overlap warning is held to the same line: it names the shared director, actor or
   collection, never the film and never the member.

---

## Notifications

Email only in v1, through a `Notifier` port so Expo push can be added later without touching
league logic. Each notification is written to `notifications` before sending, under the unique
key `(user_id, kind, subject_type, subject_id, occurrence)`, so a scheduler retry cannot
double-send. Kinds that legitimately repeat vary `occurrence` so each repeat is a distinct
row: a round extending again, the daily nudge for a missing prompt, and — easy to miss — the
48-hour warnings, which must fire again against each *new* deadline once a round is extended.

| Trigger | `kind` | Sent to | Due while |
|---|---|---|---|
| Round opened for submissions | `round_opened` | everyone | phase `submitting` |
| Submission deadline in 48h | `submission_48h` | only those who haven't submitted | phase `submitting`, inside the window |
| Round at risk / deadline extended | `round_extended` | everyone | phase `submitting`, derived extension index ≥ 1 |
| Lineup revealed, watching begins | `lineup_revealed` | everyone | phase `watching` |
| Voting opens | `voting_opened` | everyone | phase `voting` |
| Voting deadline in 48h | `voting_48h` | only those who haven't voted | phase `voting`, inside the window |
| Results published | `results_published` | everyone | the season's latest **finalised** round |
| Round cancelled or expired | `round_cancelled` | everyone | the round the current one **replaces** |
| Commissioner extended a live deadline | `deadline_extended` | everyone — this is the only visibility check on that power (see DECISIONS.md) | phase `submitting`, `watching` or `voting`, **and** a stored deadline sits strictly above its automatic value |
| Next round needs a prompt | `prompt_needed` | commissioner only, daily until set | phase `scheduled` with a null prompt |
| Season ended, final standings | `season_ended` | everyone | the league's latest **ended** season |

**Three of those kinds are keyed on durable state rather than on a phase**, and so cannot be
lost however long the scheduler is down. All three announce something whose phase is already
over by the time anybody could be told.

- **`results_published` keys on the league's latest finalised round.** Finalisation is lazy,
  so the overwhelmingly common case is that a *page load* finalises a round and no tick ever
  witnesses it. A kind that fired on "the tick finalised something" would never fire at all
  for a league that is keeping up.
- **`round_cancelled` keys on the league's latest **replaced** round.** Expiry is pure clock
  and stores nothing, so the replacement materialised against the round is the only durable
  record that it ended. It covers a commissioner's cancel too, since that writes its
  replacement in the same transaction. A round cancelled *as a consequence of* the season
  ending has no replacement and is deliberately not announced — `season_ended` is that
  league's notice.
- **`season_ended` keys on the league's latest ended season.**

All three are read at the **league** level, never off the current round or the latest season.
Both of those narrower readings shipped during M9 and both lost an email at a boundary: a
commissioner starting a new season the evening results published, and a commissioner ending a
season two minutes after cancelling a round. See DECISIONS.md.

**`deadline_extended` keys on a comparison, not a record.** Nothing may persist into
`voting_opens_at` or `voting_closes_at` except a commissioner (see § Data model), and the tick
persists into `submission_closes_at` only the value the automatic rule already derived. A
stored deadline strictly *above* its automatic value therefore has exactly one possible
author. It is still gated to a live phase, so unlike the three above it *can* be lost.

**A phase shorter than the tick interval takes its email with it.** The other eight kinds are
due only *while* the league is in a given phase; a round whose entire `voting` phase opens and
closes inside one five-minute gap sends no "voting opens" mail. That is the price of deriving
mail from state rather than keeping a transition log, it is bounded at the tick interval, and
it cannot reach the three kinds above. See DECISIONS.md.

---

## Edge cases

| Situation | Behaviour |
|---|---|
| Two people pick the same film | Second is blocked at submit time and told which film it is. |
| Film already used in an earlier round | Blocked, league-wide, across all seasons. |
| Pick shares director / lead actor / franchise | Click-through warning naming the overlap; submission allowed. |
| Member ranks a film they never marked watched | Allowed; prompts for the reaction inline. |
| Member marks watched but never votes | Scores 0. Their skips still award 1 point to each other film. |
| Member submits, then withdraws | Allowed only while the round has fewer than 3 submissions. Then treated as no submission: cannot vote, scores 0. |
| Everyone submits before the deadline | Submissions close at once, the lineup is revealed, and watching starts — with its full 21 local days, measured from then. The round finishes early; nobody's watch window is shortened. |
| Everyone votes before the deadline | Voting closes at once, the round finalises and the next one opens. |
| One member never submits, so nothing closes early | Correct. The deadline and the auto-extension govern exactly as they did before. Early advancement speeds up a league that is keeping up and does nothing for one that is not. |
| A member wants to change their pick, but everyone else has submitted | Not possible — the lineup is already revealed. Picks are editable until submissions *close*, which is the earlier of "everyone submitted" and the deadline. |
| A member wants to change a ballot | Not possible. A ballot is final when submitted, which is what makes "everyone has voted" answerable at all. The skip cost is shown before submitting for exactly this reason. |
| The commissioner extended a deadline, then the last ballot arrives | The round ends. The extension bought time for work that has now happened. |
| Round reaches deadline with <3 submissions | Auto-extends, repeatedly, until it has 3. |
| Round stalls in `submitting` | Commissioner cancels, or the 30-day backstop expires it. Neither is possible once the round reaches `watching`. |
| Round stalls in `watching` or `voting` | Only the commissioner extending the deadline moves it. It can never be cancelled. |
| Member withdraws, dropping the round below 3 | Rejected. Withdrawal is blocked once the round has reached 3 submissions. |
| Replacement round after a cancellation | Needs its own prompt. The cancelled round's prompt is offered as a prefilled default. |
| Round cancelled or expired | Doesn't count toward season length; replacement appended. |
| Two members tie in a round | Shared round win; both count for the season tiebreak. |
| Every member scores 0 in a round | No round win is recorded. The round still counts toward season length. |
| Member participates but skips heavily | Score can reach 0, tying a no-show. Intended — see worked example E. |
| Round N+1 has no prompt when N finalises | Season stalls in `scheduled`; commissioner emailed daily until a prompt is set. |
| Ballot submitted with non-contiguous ranks | Rejected at the API. Ranks must be 1..k with no gaps. |
| Ballot submitted ranking nothing at all | Rejected. It would write no rows and so be indistinguishable from never voting, which is the condition the round ends on — and it scores the same 0 either way. |
| Member ranks a film, then wants to say something about it | The inline prompt writes through the same watch route; the ballot does not wait for it. |
| Commissioner tries to end a season mid-round | Rejected while `watching` or `voting`. Allowed while `scheduled`, `submitting` or `expired` (that round is discarded), and while `awaiting finalisation` (that round is finalised first and counts). |
| Commissioner tries to pull a deadline earlier | Rejected. Deadlines only ever move later. |
| Round extends, eating the watch window | Can't happen: watching and voting deadlines are derived from the effective submission close, so the whole chain shifts together. |
| Extension crosses a DST boundary | Deadline stays at 20:00 league-local; durations are added in local calendar days, not fixed hours. |
| Season ends in a points tie | Round wins → highest single round → shared title. |
| Commissioner leaves before round 1 or between seasons | They must name a successor; the UI prompts for one and the API rejects the request without one, so a league can never be left ownerless. If they were the only member, the league is deleted. |
| Commissioner wants to hand over deliberately | `POST /api/leagues/:id/transfer`, same windows as leaving. Never mid-season. |
| An ordinary member wants to leave | Not supported. Ask the commissioner to remove them. |
| A member shares the invite code themselves | Allowed — every member can see and copy it. Only the commissioner can rotate it or kick the arrival. See DECISIONS.md. |
| A kicked member is given the invite code again | They rejoin, if there is room and no season is running. Their row is reactivated as an ordinary member. |
| Someone joins the last seat twice over | The second is rejected. Capacity is a database trigger that locks the league row, so two simultaneous redemptions cannot both succeed. |
| Someone tries to join a full league | Rejected with a clear message. |
| Someone tries to join mid-season | Rejected; roster locked at round 1. |
| TMDB is down | Search returns a clear error; cached film data continues to serve — including a **refresh** of an already-cached film, which falls back to the cached row rather than refusing the pick. Only a cache miss becomes a 503. |
| A cached film's data has moved on | A film cached longer ago than `config.filmCacheDays` is refetched by the next member to pick it. Without this a film is fetched once and never again. |
| Clock skew / scheduler outage | Phase is derived from timestamps, so display stays correct; only email is delayed. |

---

## Out of scope for v1

Explicitly not built, and not to be built without a decision recorded in DECISIONS.md:

- **Round chat threads** — v2. The round view carries a "coming soon" placeholder.
- Push notifications, SMS
- The Expo mobile app (the API is built so it can be added without rework)
- Public or discoverable leagues; anything social beyond the invite link
- Friend graph, follower relationships
- Profiles, avatars, bios
- Statistics beyond the season leaderboard and round wins
- Leagues larger than 5 or smaller than 3
- Multiple concurrent seasons in one league
- Any scoring rule not listed in [Scoring](#scoring)
