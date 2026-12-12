import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { ChevronRightIcon } from "./home-icons";

const LINK =
  "athlete:tap flex h-11 items-center justify-center rounded-control border border-border bg-background px-[18px] text-body font-medium active:bg-surface-2";

/** A graph with nothing on it yet: dashed gridlines, so the shape of the thing is there. */
function EmptyGrid() {
  return (
    <div className="relative h-[110px]" aria-hidden>
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="absolute inset-x-0 border-t border-dashed border-border" style={{ top: `${(i / 3) * 100}%` }} />
      ))}
    </div>
  );
}

/** A new athlete: no best lifts and no weigh-ins. One friendly card, two ways in. */
export function EmptyStats() {
  return (
    <section aria-label="Your stats" className="flex flex-col gap-3 rounded-card border border-border bg-surface p-3">
      <h2 className="m-0 text-body font-semibold">Best lifts</h2>
      <EmptyGrid />
      <p className="m-0 text-ui text-muted">
        Nothing to graph yet. Add your best squat, bench and deadlift, or log a first weigh-in, and your progress will show up here.
      </p>
      <div className="flex flex-col gap-2">
        <Link href="/me/stats" className={LINK}>
          Add your best lifts
        </Link>
        <Link href="/bodyweight" className={LINK}>
          Log a first weigh-in
        </Link>
      </div>
    </section>
  );
}

/** One slide with no data of its own while the other has some: its title, a line, a way in. */
export function EmptySlide({
  title,
  href,
  body,
  action,
  actionHref,
}: {
  title: string;
  href: string;
  body: string;
  action: string;
  actionHref: string;
}) {
  return (
    <section aria-label={title} className="flex min-h-[188px] flex-col gap-1">
      <h2 className="m-0 text-body font-semibold">
        <Link href={href} className="athlete:tap -my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
          {title}
          <ChevronRightIcon width={16} height={16} className="text-muted-2" />
        </Link>
      </h2>
      <div className="flex flex-1 flex-col justify-center gap-3">
        <p className="m-0 text-ui text-muted">{body}</p>
        <Link href={actionHref} className={LINK}>
          {action}
        </Link>
      </div>
    </section>
  );
}

/** A read that failed: said plainly, with the page that has its own retry. */
export function FailedSlide({ title, href }: { title: string; href: string }) {
  return (
    <section aria-label={title} className="flex min-h-[188px] flex-col gap-1">
      <h2 className="m-0 text-body font-semibold">
        <Link href={href} className="athlete:tap -my-2.5 inline-flex min-h-[44px] items-center gap-1 pr-3">
          {title}
          <ChevronRightIcon width={16} height={16} className="text-muted-2" />
        </Link>
      </h2>
      <p className="m-0 flex flex-1 items-center text-ui text-muted">Couldn&apos;t load this just now. Your numbers are safe.</p>
    </section>
  );
}

/** Loading: the shape of the page, reserving the height so nothing jumps when it arrives. */
export function StatsSkeleton() {
  return (
    <div aria-busy className="flex h-[236px] flex-col gap-3 rounded-card border border-border bg-surface p-3">
      <Skeleton className="h-5 w-24" />
      <Skeleton className="h-[110px] w-full" />
      <Skeleton className="h-5 w-full" />
    </div>
  );
}

export function TilesSkeleton() {
  return (
    <div aria-busy className="grid grid-cols-3 gap-3">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-[111px] rounded-card" />
      ))}
    </div>
  );
}

export function SessionSkeleton() {
  return (
    <div aria-busy className="flex flex-col gap-4 rounded-card border border-border bg-surface p-4">
      <Skeleton className="h-4 w-28" />
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-3.5 w-24" />
        </div>
      ))}
    </div>
  );
}
