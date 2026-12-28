/**
 * The films the end-to-end suite plays with.
 *
 * Invented, not borrowed. Real TMDB rows would make every assertion hostage to somebody
 * else's database -- a re-cut runtime, a corrected director credit, a title localised
 * differently next quarter -- and the suite would then fail for a reason that has
 * nothing to do with this app. These are ours, so "the lineup reads Anvil Light, Brass
 * Harvest, Cold Signal" is a sentence that stays true.
 *
 * Three properties the specs depend on, and which must survive any edit here:
 *
 * 1. **Titles are alphabetically distinct and ordered by their first letter.** SPEC.md
 *    § Visibility rule 2 serves the lineup alphabetically by title precisely so that
 *    arrival order leaks nothing, and the test that proves it needs an expected order.
 * 2. **`overlapping` is the only overlap in the catalogue.** A shared director, lead
 *    actor or collection makes `PUT /submission` answer 409 `overlap_warning`, so every
 *    film in `plain` has a director, a lead and a collection shared with nothing else.
 *    A season of six rounds picking from `plain` is never interrupted by a warning it
 *    did not ask for.
 * 3. **There are at least `3 members x 8 rounds` plain films.** A film cannot be used
 *    twice in one league, ever, across seasons -- so the longest season this suite can
 *    drive sets the floor on how many are needed.
 */

export interface CatalogueFilm {
  readonly tmdbId: number
  readonly title: string
  readonly year: number
  readonly runtime: number
  readonly director: string
  readonly cast: readonly string[]
  readonly collection: { readonly id: number; readonly name: string } | null
}

const film = (
  tmdbId: number,
  title: string,
  director: string,
  lead: string,
  extra: Partial<CatalogueFilm> = {},
): CatalogueFilm => ({
  tmdbId,
  title,
  year: 2000 + (tmdbId % 25),
  // Varied on purpose: the film card prints a runtime, and a column of identical
  // numbers would hide a card rendering the wrong film's.
  runtime: 84 + (tmdbId % 7) * 11,
  director,
  // Supporting names are per-film rather than shared filler: a card rendering the
  // wrong film's cast is invisible when every film's cast reads the same.
  cast: [lead, `Second Billing ${tmdbId}`, `Third Billing ${tmdbId}`, `Fourth Billing ${tmdbId}`],
  collection: null,
  ...extra,
})

/**
 * Films that overlap with nothing, for every flow that is not about the warning.
 *
 * Twenty-four of them: three members submitting into each of the eight rounds a season
 * can be stretched to. Director and lead are unique per row.
 */
export const plain: readonly CatalogueFilm[] = [
  film(100001, 'Anvil Light', 'Mira Vance', 'Tomas Reeve'),
  film(100002, 'Brass Harvest', 'Juno Albrecht', 'Delia Mphuru'),
  film(100003, 'Cold Signal', 'Petra Sandoval', 'Ines Okafor'),
  film(100004, 'Driftwood County', 'Cal Hennessey', 'Hugo Lindqvist'),
  film(100005, 'Ember Road', 'Yusuf Adeyemi', 'Nadia Brennan'),
  film(100006, 'Fathom', 'Rina Tsuda', 'Owen Mbeki'),
  film(100007, 'Glasshouse Winter', 'Lev Kowalczyk', 'Sofia Marchetti'),
  film(100008, 'Harbour Lights', 'Ana Beaulieu', 'Kiran Deshpande'),
  film(100009, 'Ironwood', 'Soren Dahl', 'Amara Nwosu'),
  film(100010, 'Jackdaw Season', 'Elena Rossi', 'Felix Baptiste'),
  film(100011, 'Kettle Black', 'Omar Haddad', 'Greta Lindholm'),
  film(100012, 'Lantern Street', 'Priya Raghunathan', 'Milo Tanaka'),
  film(100013, 'Marrow', 'Dieter Falk', 'Rosalind Achebe'),
  film(100014, 'Nightjar', 'Camille Bouchard', 'Viktor Horvath'),
  film(100015, 'Orchard Hush', 'Thandiwe Moyo', 'Jonas Pettersson'),
  film(100016, 'Pale Fathoms', 'Hector Villalobos', 'Mei Lin Chau'),
  film(100017, 'Quarry Road', 'Astrid Lund', 'Benicio Ferraro'),
  film(100018, 'Rust Belt Sonata', 'Ngozi Eze', 'Clara Dubois'),
  film(100019, 'Saltwater Choir', 'Ivan Petrov', 'Hana Yoshida'),
  film(100020, 'Tidewrack', 'Noor Farouk', 'Lucas Webb'),
  film(100021, 'Undertow Bay', 'Siobhan Kelly', 'Ravi Chandran'),
  film(100022, 'Vesper Hill', 'Mateo Aguilar', 'Esme Fontaine'),
  film(100023, 'Winterline', 'Agnes Holm', 'Dmitri Volkov'),
  film(100024, 'Yardbird Hotel', 'Luca Benedetti', 'Paloma Reyes'),
]

/**
 * The three pairs the overlap warning exists for, one signal each.
 *
 * One signal each on purpose: SPEC.md § Visibility rule 8 says the warning "names the
 * shared director, actor or collection, never the film and never the member", so a test
 * has to be able to say *which* of the three it expected to be named.
 *
 * Every name in here is absent from `plain`, including the halves that are not the
 * shared one. A pair that happened to share a director with `Anvil Light` would make
 * the warning fire in a round that was not about warnings at all.
 */
type Pair = readonly [CatalogueFilm, CatalogueFilm]

export const sameDirector: Pair = [
  film(100101, 'Copper Wake', 'Odile Thorne', 'Astrid Nakamura'),
  film(100102, 'Copper Wake: Low Tide', 'Odile Thorne', 'Theo Marchand'),
]

export const sameLeadActor: Pair = [
  film(100103, 'Dust Almanac', 'Fergus O’Leary', 'Casper Lindgren'),
  film(100104, 'Dust Almanac: Reprise', 'Hilde Brauer', 'Casper Lindgren'),
]

export const sameCollection: Pair = [
  film(100105, 'Equinox Station', 'Yara Haddadi', 'Jude Castellan', {
    collection: { id: 900, name: 'The Equinox Cycle' },
  }),
  film(100106, 'Equinox Station: Far Side', 'Bo Kristensen', 'Nell Fairweather', {
    collection: { id: 900, name: 'The Equinox Cycle' },
  }),
]

/**
 * The three films one round is played with.
 *
 * Taken in blocks of three so that no two rounds of a season can draw the same film --
 * SPEC.md blocks a pick the league has played before, in any earlier round of any
 * season, and a spec that tripped over that rule would be failing for a reason it was
 * not written to be about.
 *
 * Returns a tuple rather than a slice: `noUncheckedIndexedAccess` is on, and three
 * definite films is what a caller wants to write `films[0]` against.
 */
export function filmsForRound(
  index: number,
): readonly [CatalogueFilm, CatalogueFilm, CatalogueFilm] {
  const [first, second, third] = plain.slice(index * 3, index * 3 + 3)

  if (!first || !second || !third) {
    throw new Error(
      `the catalogue has ${plain.length} plain films, which is not enough for round ${index + 1}`,
    )
  }

  return [first, second, third]
}

/** The first round's three, named, for the specs that only ever play one round. */
export const [anvilLight, brassHarvest, coldSignal] = filmsForRound(0)

export const everyFilm: readonly CatalogueFilm[] = [
  ...plain,
  ...sameDirector,
  ...sameLeadActor,
  ...sameCollection,
]

export const filmByTmdbId = new Map(everyFilm.map((entry) => [entry.tmdbId, entry]))
