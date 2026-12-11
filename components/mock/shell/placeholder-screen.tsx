import Link from "next/link";

/** A labelled stand-in for a screen that is not part of the mock-up. */
export function PlaceholderScreen({ title, note }: { title: string; note?: string }) {
  return (
    <div className="pt-8 flex flex-1 flex-col gap-3 pb-6">
      <h1 className="m-0 text-display font-semibold">{title}</h1>
      <p className="m-0 text-body text-muted">Not part of this mock-up.</p>
      {note ? <p className="m-0 text-ui text-muted-2">{note}</p> : null}
      <Link
        href="/mock/today"
        className="athlete:tap mt-2 flex h-11 w-fit items-center rounded-control border border-border bg-surface px-[18px] text-body font-medium"
      >
        Back to Home
      </Link>
    </div>
  );
}
