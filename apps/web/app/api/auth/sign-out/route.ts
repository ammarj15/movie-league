import { createSupabaseServerClient } from '@/lib/supabase/server'
import { ok } from '@/lib/api/respond'

/**
 * End this session.
 *
 * Missing until beta, when the first person to sign in discovered there was no way back
 * out -- not a broken button, no button at all. `proxy.ts` refreshes the token on every
 * request, so without this a session renews itself indefinitely and the only way to
 * leave is to clear site data by hand.
 *
 * **`scope: 'local'`, not Supabase's default of `'global'`.** The default revokes every
 * refresh token the user holds, which signs them out of their phone because they signed
 * out on a laptop. Nobody pressing "Sign out" is asking for that; the member who is --
 * because a device was lost -- is asking for something this app does not offer yet, and
 * quietly doing it to everyone else is not the way to offer it.
 *
 * A POST rather than a GET, because a GET that changes state is followed by link
 * prefetchers and would sign people out for hovering. It takes no body and reads
 * nothing from the request, so the worst a cross-site form can do here is log somebody
 * out -- which is the one state change in this app that costs a member nothing to undo
 * and gives an attacker nothing to take.
 *
 * Answers 200 whether or not there was a session. "You are signed out" is true either
 * way, and a client that has just lost its cookies should not be handed an error for
 * asking to lose them.
 */
export async function POST(): Promise<Response> {
  const supabase = await createSupabaseServerClient()
  await supabase.auth.signOut({ scope: 'local' })

  return ok({ signedOut: true })
}
