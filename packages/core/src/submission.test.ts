import { describe, expect, it } from 'vitest'
import {
  canWithdrawSubmission,
  decideSubmission,
  findOverlaps,
  type FilmFacts,
  type Overlap,
  type SubmissionInput,
} from './submission'

/**
 * SPEC.md § Submit, steps 2 and 3, and the three matching rows of § Edge cases:
 *
 * | Two people pick the same film | Second is blocked at submit time and told which film it is. |
 * | Film already used in an earlier round | Blocked, league-wide, across all seasons. |
 * | Pick shares director / lead actor / franchise | Click-through warning naming the overlap; submission allowed. |
 *
 * Two of those are blocks and the third is not, which is the whole point of the file:
 * an overlap must never become a refusal nobody can get past.
 */
const film = (overrides: Partial<FilmFacts> = {}): FilmFacts => ({
  tmdbId: 949,
  title: 'Heat',
  director: 'Michael Mann',
  leadActor: 'Al Pacino',
  collectionId: null,
  collectionName: null,
  ...overrides,
})

const input = (overrides: Partial<SubmissionInput> = {}): SubmissionInput => ({
  pick: film(),
  others: [],
  playedTmdbIds: [],
  acknowledgedOverlap: false,
  ...overrides,
})

describe('picking a film nobody else has', () => {
  it('is allowed, with no overlaps to warn about', () => {
    const decision = decideSubmission(
      input({
        others: [
          film({
            tmdbId: 238,
            title: 'The Godfather',
            director: 'Francis Ford Coppola',
            leadActor: 'Marlon Brando',
          }),
        ],
      }),
    )

    expect(decision).toEqual({ allowed: true, overlaps: [] })
  })

  it('is allowed when the round is empty', () => {
    expect(decideSubmission(input())).toEqual({ allowed: true, overlaps: [] })
  })
})

describe('the exact-duplicate block, within the round', () => {
  it('refuses a film another member has already submitted', () => {
    const decision = decideSubmission(input({ others: [film()] }))

    expect(decision.allowed).toBe(false)
    expect(decision).toMatchObject({ refusal: 'duplicate_in_round' })
  })

  it('is checked before the already-played block, because SPEC lists it first', () => {
    // SPEC.md § Submit step 2: "blocks the pick if it is already submitted this round,
    // or was used in any earlier round". A film that is both gets the nearer answer --
    // the one the member can do something about by picking again right now.
    const decision = decideSubmission(input({ others: [film()], playedTmdbIds: [949] }))

    expect(decision).toMatchObject({ refusal: 'duplicate_in_round' })
  })

  it('does not fire on a different film by the same director', () => {
    // That film is a warning, not a block -- it comes back as the click-through
    // refusal, never as a duplicate, and acknowledging it is enough.
    const others = [film({ tmdbId: 1598, title: 'Collateral' })]

    expect(decideSubmission(input({ others }))).toMatchObject({
      refusal: 'overlap_unacknowledged',
    })
    expect(decideSubmission(input({ others, acknowledgedOverlap: true })).allowed).toBe(true)
  })
})

describe('the already-played block, league-wide', () => {
  it('refuses a film the league has played before', () => {
    const decision = decideSubmission(input({ playedTmdbIds: [1, 949, 2] }))

    expect(decision.allowed).toBe(false)
    expect(decision).toMatchObject({ refusal: 'already_played' })
  })

  it('allows a film the league has never played', () => {
    expect(decideSubmission(input({ playedTmdbIds: [1, 2, 3] })).allowed).toBe(true)
  })
})

describe('the overlap warning', () => {
  const godfather = film({
    tmdbId: 238,
    title: 'The Godfather',
    director: 'Francis Ford Coppola',
    leadActor: 'Marlon Brando',
    collectionId: 230,
    collectionName: 'The Godfather Collection',
  })

  it('names a shared director', () => {
    const overlaps = findOverlaps(film(), [
      film({ tmdbId: 1598, title: 'Collateral', leadActor: 'Tom Cruise' }),
    ])

    expect(overlaps).toEqual<Overlap[]>([{ kind: 'director', value: 'Michael Mann' }])
  })

  it('names a shared top-billed actor', () => {
    const overlaps = findOverlaps(film(), [
      film({ tmdbId: 240, title: 'The Godfather Part II', director: 'Francis Ford Coppola' }),
    ])

    expect(overlaps).toEqual<Overlap[]>([{ kind: 'lead_actor', value: 'Al Pacino' }])
  })

  it('names a shared collection', () => {
    const overlaps = findOverlaps(godfather, [
      film({
        tmdbId: 240,
        title: 'The Godfather Part II',
        director: 'Someone Else',
        leadActor: 'Robert De Niro',
        collectionId: 230,
        collectionName: 'The Godfather Collection',
      }),
    ])

    expect(overlaps).toEqual<Overlap[]>([{ kind: 'collection', value: 'The Godfather Collection' }])
  })

  it('reports each shared thing once, however many films share it', () => {
    const overlaps = findOverlaps(film(), [
      film({ tmdbId: 1598, title: 'Collateral', leadActor: 'Tom Cruise' }),
      film({ tmdbId: 1443, title: 'The Insider', leadActor: 'Russell Crowe' }),
    ])

    expect(overlaps).toEqual<Overlap[]>([{ kind: 'director', value: 'Michael Mann' }])
  })

  it('reports every kind of overlap a pick has', () => {
    const overlaps = findOverlaps(film({ collectionId: 7, collectionName: 'Heat Collection' }), [
      film({ tmdbId: 1598, title: 'Collateral', leadActor: 'Tom Cruise' }),
      film({ tmdbId: 240, title: 'Sea of Love', director: 'Harold Becker' }),
      film({
        tmdbId: 3,
        title: 'Heat 2',
        director: 'Nobody',
        leadActor: 'Nobody',
        collectionId: 7,
        collectionName: 'Heat Collection',
      }),
    ])

    expect(overlaps).toEqual<Overlap[]>([
      { kind: 'director', value: 'Michael Mann' },
      { kind: 'lead_actor', value: 'Al Pacino' },
      { kind: 'collection', value: 'Heat Collection' },
    ])
  })

  it('treats a missing director or actor as no overlap at all, not as a match', () => {
    // Two documentaries TMDB has no director for must not be reported as sharing one.
    const unknown = film({ director: null, leadActor: null })
    const alsoUnknown = film({
      tmdbId: 2,
      title: 'Something Else',
      director: null,
      leadActor: null,
    })

    expect(findOverlaps(unknown, [alsoUnknown])).toEqual([])
  })

  it('treats a missing collection as no overlap', () => {
    expect(
      findOverlaps(film(), [film({ tmdbId: 2, title: 'Other', director: 'A', leadActor: 'B' })]),
    ).toEqual([])
  })
})

describe('the click-through', () => {
  const sameDirector = [film({ tmdbId: 1598, title: 'Collateral', leadActor: 'Tom Cruise' })]

  it('refuses an unacknowledged overlap, and says what it is', () => {
    // Not a block -- SPEC.md: "Click-through warning naming the overlap; submission
    // allowed." The refusal exists so the member sees the warning before the write,
    // and it carries the overlaps so the UI has something to show.
    const decision = decideSubmission(input({ others: sameDirector }))

    expect(decision).toEqual({
      allowed: false,
      refusal: 'overlap_unacknowledged',
      overlaps: [{ kind: 'director', value: 'Michael Mann' }],
    })
  })

  it('allows the same pick once it has been acknowledged', () => {
    const decision = decideSubmission(input({ others: sameDirector, acknowledgedOverlap: true }))

    expect(decision).toEqual({
      allowed: true,
      overlaps: [{ kind: 'director', value: 'Michael Mann' }],
    })
  })

  it('cannot be used to click through a real block', () => {
    // Acknowledging a warning must never buy past a duplicate or a replay. The two
    // are refusals of the pick itself, not of the member's attention.
    expect(decideSubmission(input({ others: [film()], acknowledgedOverlap: true }))).toMatchObject({
      refusal: 'duplicate_in_round',
    })
    expect(
      decideSubmission(input({ playedTmdbIds: [949], acknowledgedOverlap: true })),
    ).toMatchObject({ refusal: 'already_played' })
  })
})

describe('withdrawing a pick', () => {
  // SPEC.md § Edge cases: "Member withdraws, dropping the round below 3 | Rejected.
  // Withdrawal is blocked once the round has reached 3 submissions." The count includes
  // the withdrawer's own film: three is the smallest round that can run, and letting it
  // fall to two would strand everybody else's work.
  const config = { minSubmissionsPerRound: 3 }

  it('is allowed while the round is still short', () => {
    expect(canWithdrawSubmission(0, config)).toBe(true)
    expect(canWithdrawSubmission(1, config)).toBe(true)
    expect(canWithdrawSubmission(2, config)).toBe(true)
  })

  it('is refused from the third film onwards', () => {
    expect(canWithdrawSubmission(3, config)).toBe(false)
    expect(canWithdrawSubmission(4, config)).toBe(false)
    expect(canWithdrawSubmission(5, config)).toBe(false)
  })

  it('reads the minimum from config rather than a literal', () => {
    expect(canWithdrawSubmission(3)).toBe(false)
    expect(canWithdrawSubmission(2)).toBe(true)
    // And moves with it, so a different minimum needs no second edit here.
    expect(canWithdrawSubmission(3, { minSubmissionsPerRound: 4 })).toBe(true)
  })
})
