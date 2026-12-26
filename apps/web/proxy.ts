/**
 * Refreshes the Supabase session on every request.
 *
 * **This file is `proxy.ts`, not `middleware.ts`.** Next 16 renamed the convention and
 * the exported function with it (`middleware` became `proxy`); every Supabase guide
 * still shows the old name, and the old name is simply not picked up. There is a
 * codemod -- `npx @next/codemod@canary middleware-to-proxy .` -- for projects coming the
 * other way.
 *
 * Access tokens are short-lived. Without a refresh here, a member who leaves a tab open
 * is signed out mid-round, and Server Components cannot fix it because they cannot write
 * cookies.
 */

import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function proxy(request: NextRequest): Promise<NextResponse> {
  let response = NextResponse.next({ request })

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY

  // A missing key is a deployment mistake, but failing the request would take the whole
  // site down rather than leaving people signed out. The routes still answer 401.
  if (!supabaseUrl || !publishableKey) return response

  const supabase = createServerClient(supabaseUrl, publishableKey, {
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll: (cookiesToSet) => {
        // Both halves are needed. The request copy is what the rest of this function
        // sees; the response copy is what reaches the browser. Implementing only
        // `getAll` -- which looks like it works -- means a refreshed token is never
        // written back, and the session expires exactly as if nothing ran here.
        for (const { name, value } of cookiesToSet) {
          request.cookies.set(name, value)
        }
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options)
        }
      },
    },
  })

  // The call is the point: it revalidates the token and triggers the refresh. The
  // result is deliberately unused -- authorisation decisions belong in the routes,
  // where the league membership they depend on can actually be checked.
  await supabase.auth.getUser()

  return response
}

export const config = {
  matcher: [
    // Everything except static assets and image files, which carry no session.
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
