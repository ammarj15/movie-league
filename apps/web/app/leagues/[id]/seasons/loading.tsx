import { PageShell } from '@/app/shell'
import { Bar, HeadingSkeleton, SkeletonPage } from '@/app/skeleton'

/** The archive, which builds one standings table per season this league has played. */
export default function LoadingSeasons() {
  return (
    <PageShell>
      <SkeletonPage>
        <HeadingSkeleton />
        {[0, 1].map((season) => (
          <div key={season} className="flex flex-col gap-3">
            <Bar className="h-5 w-36" />
            {[0, 1, 2].map((row) => (
              <Bar key={row} className="h-6 w-full" />
            ))}
          </div>
        ))}
      </SkeletonPage>
    </PageShell>
  )
}
