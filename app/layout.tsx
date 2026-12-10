import type { ReactNode } from "react";
import "./globals.css";

export const metadata = {
  title: "RailIQ (simulation)",
  description:
    "RailIQ — non-production payment orchestration research prototype (synthetic data only)",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
