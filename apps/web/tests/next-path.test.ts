import { describe, expect, it } from 'vitest'
import { safeNextPath } from '@/lib/next-path'

describe('safeNextPath', () => {
  it('keeps a path on this site', () => {
    for (const path of ['/leagues', '/join/ABC234', '/leagues/1?tab=members', '/a#b']) {
      expect(safeNextPath(path)).toBe(path)
    }
  })

  it('returns null for nothing at all', () => {
    expect(safeNextPath(null)).toBeNull()
    expect(safeNextPath(undefined)).toBeNull()
    expect(safeNextPath('')).toBeNull()
  })

  it('refuses to send anyone to another origin', () => {
    // The whole point: /sign-in?next=<anything here> must not become a redirector
    // that lends our domain to someone else's landing page.
    for (const hostile of [
      'https://evil.example',
      'http://evil.example',
      '//evil.example',
      '/\\evil.example',
      '//evil.example/leagues',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
    ]) {
      expect(safeNextPath(hostile), hostile).toBeNull()
    }
  })

  it('refuses a bare path with no leading slash, which a browser resolves as relative', () => {
    expect(safeNextPath('leagues')).toBeNull()
    expect(safeNextPath('evil.example')).toBeNull()
  })

  it('refuses control characters and whitespace a browser would strip', () => {
    // A browser parsing a path containing a tab drops the tab and navigates to
    // whatever followed it, so the check has to reject the character rather than run
    // after something else has quietly removed it.
    for (const hostile of [
      '/\thttps://evil.example',
      '/\nhttps://evil.example',
      '\t//evil.example',
      '/ leagues',
      '/leagues ',
    ]) {
      expect(safeNextPath(hostile), JSON.stringify(hostile)).toBeNull()
    }
  })
})
