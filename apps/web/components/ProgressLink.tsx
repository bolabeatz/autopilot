"use client";

import { useEffect } from "react";
import Link, { useLinkStatus } from "next/link";
import { setLoading } from "@/lib/loading";

function LinkPending({ id }: { id: string }) {
  const { pending } = useLinkStatus();
  useEffect(() => {
    setLoading(id, pending);
    return () => setLoading(id, false);
  }, [id, pending]);
  return null;
}

/** Next.js Link that drives the top loading bar while the next page loads. */
export default function ProgressLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Link href={href} className={className}>
      {children}
      <LinkPending id={`nav:${href}`} />
    </Link>
  );
}
