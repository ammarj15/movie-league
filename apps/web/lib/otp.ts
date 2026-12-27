/**
 * How long a sign-in code is.
 *
 * Supabase lets a project choose any length from 6 to 10 digits, and the setting lives in
 * a dashboard nobody reading this code can see. Hardcoding 6 -- which SPEC.md names, and
 * which is the default -- made a project configured for 8 unusable: the API rejected
 * every real code, and the input would not even let one be typed.
 *
 * So the range is accepted rather than a single length. This check exists only to reject
 * obvious rubbish before spending a network call; Supabase is the authority on whether a
 * code is actually right, and it does not need our help to say no.
 *
 * No server imports here on purpose -- the sign-in page is a client component and must be
 * able to import these without dragging `next/headers` into the browser bundle.
 */

export const otpMinLength = 6
export const otpMaxLength = 10

const pattern = new RegExp(`^\\d{${otpMinLength},${otpMaxLength}}$`, 'u')

export const isOtp = (value: string): boolean => pattern.test(value)
