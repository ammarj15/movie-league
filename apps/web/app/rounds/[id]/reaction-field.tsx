'use client'

import { reactionMaxLength } from '@movie-league/core'

/**
 * The reaction field, in the one place both things that collect one can reach it.
 *
 * SPEC.md § Watch step 3 fixes the sentence beside this input word for word, and M6
 * learnt the hard way that where it renders matters as much as what it says. The
 * ballot asks for the same reaction inline when a member ranks a film they never
 * marked watched (SPEC.md § Vote step 2), so without this there would be two copies
 * of a sentence SPEC.md quotes exactly -- and the second copy is the one that drifts.
 */

/** Code points after normalising, which is the unit `validateReaction` counts in. */
export const reactionLength = (reaction: string): number =>
  [...reaction.trim().replace(/\s+/gu, ' ')].length

export function ReactionField({
  submissionId,
  value,
  onChange,
  label,
  autoFocus = false,
}: {
  submissionId: string
  value: string
  onChange: (value: string) => void
  label: string
  autoFocus?: boolean
}) {
  const written = reactionLength(value)
  const over = written - reactionMaxLength

  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm opacity-70">{label}</span>
      {/*
        No `maxLength`. HTML counts UTF-16 code units and `validateReaction` counts
        code points, deliberately -- an emoji is one character to the person typing
        it. Capping the field at 140 units would stop them at 70 emoji while core's
        own test asserts 140 are fine. The count below is the server's rule, and the
        button is what refuses.
      */}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        autoFocus={autoFocus}
        aria-describedby={`reaction-hint-${submissionId}`}
        placeholder="watched"
        className="border-ink/20 min-h-12 rounded-lg border px-3 text-base"
      />
      {/*
        SPEC.md § Watch step 3 fixes this sentence, and it is a HINT rather than the
        placeholder because at 375px the placeholder is cut off at "even just
        'watche" -- and the half that goes missing is the half that tells a member how
        to say they have not seen the film.
      */}
      <span id={`reaction-hint-${submissionId}`} className="text-xs opacity-60">
        One line is plenty — even just &lsquo;watched&rsquo;. If you haven&rsquo;t seen it, leave
        this blank.
      </span>
      {over > 0 && (
        <span role="alert" className="text-xs text-red-600 dark:text-red-400">
          {over} character{over === 1 ? '' : 's'} too long.
        </span>
      )}
    </label>
  )
}
