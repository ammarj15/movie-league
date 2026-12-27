/**
 * Where to send someone after they sign in.
 *
 * The value arrives in a query string, so it is attacker-supplied: an invite link of
 * the form `/sign-in?next=https://evil.example` would otherwise turn our own sign-in
 * page into a redirector that lends the attack our domain. Only a path on this site is
 * ever returned, and anything else becomes null for the caller to replace with a
 * default.
 */
export function safeNextPath(raw: string | null | undefined): string | null {
  if (!raw) return null

  // Control characters and literal whitespace are stripped by browsers when they parse
  // a URL, so a tab between the slash and `https://evil.example` can navigate off-site
  // while still passing a naive startsWith('/'). Rejected rather than stripped: a
  // legitimate path percent-encodes them.
  //
  // Written as a loop rather than a character class because a regex spelling this
  // range trips `no-control-regex`, and the rule is right in general -- a control
  // character in a pattern is almost always a typo. Here it is the subject.
  for (const character of raw) {
    const codePoint = character.codePointAt(0) ?? 0
    if (codePoint <= 0x20 || codePoint === 0x7f) return null
  }

  // A path, not a URL. This rejects `https://evil.example`, `javascript:...` and the
  // bare `evil.example` that a browser would resolve as a relative path on OUR site
  // but that later code might not.
  if (!raw.startsWith('/')) return null

  // `//evil.example` is a scheme-relative URL, and `/\evil.example` is one too once a
  // browser normalises the backslash. Both start with a slash and neither is a path.
  if (/^\/[/\\]/u.test(raw)) return null

  return raw
}
