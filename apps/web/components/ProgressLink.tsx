"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

/**
 * Next.js Link that warms the next route on hover, focus or touch, so the route
 * loading screen covers real data preparation on the server.
 */
export default function ProgressLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const warm = () => router.prefetch(href);
  return (
    <Link
      href={href}
      className={className}
      prefetch
      onMouseEnter={warm}
      onFocus={warm}
      onTouchStart={warm}
    >
      {children}
    </Link>
  );
}
