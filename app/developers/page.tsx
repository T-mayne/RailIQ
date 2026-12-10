import { Shell } from "../_components/Shell.tsx";
import { getMe } from "../../server/ui-api.ts";

export const dynamic = "force-dynamic";

export default async function Developers() {
  const me = await getMe();
  return (
    <Shell me={me} active="developers" title="Developers">
      <section className="card grid">
        <h2>Merchant API (simulation, test keys only)</h2>
        <p style={{ margin: 0 }}>
          The contract is <code>docs/openapi/openapi.yaml</code> in the repository; the conformance
          test keeps it in sync with the handler. The dashboard reads the same endpoints with your
          session cookie.
        </p>
        <ul>
          <li>
            <code>POST /api/v1/payments</code> — create, route and authorize (Idempotency-Key
            required)
          </li>
          <li>
            <code>GET /api/v1/payments</code> — filtered list, <code>?format=csv</code> export,{" "}
            <code>drill=</code> KPI drill-downs
          </li>
          <li>
            <code>GET /api/v1/payments/&#123;id&#125;/trace</code> — decisions, attempts, events,
            webhooks, captures
          </li>
          <li>
            <code>GET /api/v1/analytics/summary</code>, <code>/breakdown?by=</code>,{" "}
            <code>/definitions</code>
          </li>
          <li>
            <code>POST /api/v1/webhooks/providers/&#123;provider&#125;</code> — signed simulated
            provider events
          </li>
        </ul>
        <p className="muted small" style={{ margin: 0 }}>
          The full developer portal (samples, scenario guide, key management) is later work. Keys
          are created by <code>npm run db:seed</code> into <code>.env.local</code> and are never
          shown in the browser.
        </p>
      </section>
    </Shell>
  );
}
