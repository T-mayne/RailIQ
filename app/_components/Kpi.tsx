import Link from "next/link";
import type { ReactNode } from "react";

export function Kpi({
  label,
  value,
  sub,
  href,
  modeled,
  title,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  href?: string;
  modeled?: boolean;
  title?: string;
}) {
  const body = (
    <>
      <span className="label">
        {label}
        {modeled ? <span className="badge modeled">modeled</span> : null}
      </span>
      <span className="value">{value}</span>
      {sub ? <span className="sub">{sub}</span> : null}
    </>
  );
  return href ? (
    <Link className="kpi" href={href} title={title ?? "Open the matching transactions"}>
      {body}
    </Link>
  ) : (
    <div className="kpi" title={title}>
      {body}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="state">{children}</div>;
}
export function ErrorState({ children }: { children: ReactNode }) {
  return (
    <div className="state err" role="alert">
      {children}
    </div>
  );
}
