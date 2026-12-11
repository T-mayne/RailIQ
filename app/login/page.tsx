import { DEMO_USERS } from "../../lib/auth/session.ts";
import { Logo } from "../_components/Shell.tsx";
import { SignInButton } from "./SignInButton.tsx";

export const dynamic = "force-dynamic";

const ROLE_TEXT: Record<string, string> = {
  viewer: "Read analytics and transactions, export.",
  analyst: "Viewer, plus run simulated payments and draft policies.",
  admin: "Analyst, plus activate policies, simulation controls and recovery.",
};

export default function LoginPage() {
  const publicDemo = process.env.RAILIQ_DEPLOYMENT === "public_demo";
  return (
    <main className="login">
      <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
        <span
          style={{ background: "var(--navy)", borderRadius: 8, padding: 6, display: "inline-flex" }}
        >
          <Logo />
        </span>
        <h1>{publicDemo ? "RailIQ: public demo" : "RailIQ: local demo sign-in"}</h1>
      </div>
      <p className="banner" role="note" style={{ borderRadius: 8, border: "1px solid #fde68a" }}>
        <strong>Simulation only.</strong> Synthetic merchant, synthetic data and simulated
        providers. These are synthetic demo users without passwords.{" "}
        {publicDemo
          ? "In the public demo every role can browse and submit simulated payments; controls that would change shared settings (outages, policies, new experiments) are disabled."
          : "Real authentication is planned for the hosted demo."}
      </p>
      <div className="card grid">
        <h2>Choose a role</h2>
        {DEMO_USERS.map((u) => (
          <div className="user" key={u.user_id}>
            <div>
              <div>
                <strong>{u.display_name}</strong> <span className="badge">{u.role}</span>
              </div>
              <div className="muted small">{ROLE_TEXT[u.role]}</div>
            </div>
            <SignInButton userId={u.user_id} label={`Sign in as ${u.role}`} />
          </div>
        ))}
      </div>
    </main>
  );
}
