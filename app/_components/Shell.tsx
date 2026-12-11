import Link from "next/link";
import type { ReactNode } from "react";
import type { Me } from "../../server/ui-api.ts";
import { SignOut } from "./SignOut.tsx";

const NAV: Array<{ href: string; label: string; key: string; soon?: string }> = [
  { href: "/", label: "Overview", key: "overview" },
  { href: "/transactions", label: "Transactions", key: "transactions" },
  { href: "/processors", label: "Processors", key: "processors" },
  { href: "/routing", label: "Routing", key: "routing" },
  { href: "/analytics", label: "Analytics", key: "analytics" },
  { href: "/experiments", label: "Experiments", key: "experiments" },
  { href: "/simulator", label: "Simulator", key: "simulator" },
  { href: "#", label: "Copilot", key: "copilot", soon: "planned" },
  { href: "/developers", label: "Developers", key: "developers" },
  { href: "#", label: "Settings", key: "settings", soon: "later" },
];

export function Logo() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="4" cy="12" r="2.6" fill="#43D6B5" />
      <circle cx="20" cy="5" r="2.2" fill="#fff" />
      <circle cx="20" cy="12" r="2.2" fill="#fff" />
      <circle cx="20" cy="19" r="2.2" fill="#fff" />
      <path
        d="M6.5 12 C12 12 13 5 17.8 5 M6.5 12 H17.8 M6.5 12 C12 12 13 19 17.8 19"
        stroke="#43D6B5"
        strokeWidth="1.6"
        fill="none"
      />
    </svg>
  );
}

export function Shell({
  me,
  active,
  title,
  context,
  children,
}: {
  me: Me;
  active: string;
  title: string;
  context?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="shell">
      <a className="skip" href="#content">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Main">
        <Link className="brand" href="/">
          <Logo /> RailIQ
        </Link>
        <div className="nav">
          {NAV.map((n) =>
            n.soon ? (
              <span key={n.key} aria-disabled="true" title={`Not yet available (${n.soon})`}>
                {n.label} <small>{n.soon}</small>
              </span>
            ) : (
              <Link key={n.key} href={n.href} aria-current={active === n.key ? "page" : undefined}>
                {n.label}
              </Link>
            ),
          )}
        </div>
        <div className="who">
          <div>{me.user?.display_name ?? "API key"}</div>
          <div className="muted">Role: {me.role}</div>
          <SignOut />
        </div>
      </nav>
      <div className="main">
        <div className="banner" role="note">
          <strong>Simulation</strong> · synthetic data · mock providers (PSP A/B/C are simulated) ·
          not a production system, no real payments
          {me.public_demo ? (
            <>
              {" "}
              · <strong>Public demo:</strong> browse everything and submit simulated payments;
              controls that change shared settings are disabled ·{" "}
              <a href="https://github.com/T-mayne/RailIQ">source on GitHub</a>
            </>
          ) : null}
        </div>
        <header className="topbar">
          <div>
            <h1>{title}</h1>
            <div className="ctx">
              <span>NovaCommerce (synthetic merchant)</span>·
              <span className="badge info">{me.scope.environment}</span>
            </div>
          </div>
          {context}
        </header>
        <main id="content" className="content">
          {children}
        </main>
      </div>
    </div>
  );
}
