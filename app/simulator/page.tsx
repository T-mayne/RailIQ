import { ErrorState } from "../_components/Kpi.tsx";
import { Shell } from "../_components/Shell.tsx";
import { SIMULATOR_SCENARIOS } from "../../lib/api/ops-api.ts";
import { apiGet, getMe, UiApiError } from "../../server/ui-api.ts";
import { DecisionPlayground } from "./DecisionPlayground.tsx";
import { SimulatorLab, type SimCredential } from "./SimulatorLab.tsx";

export const dynamic = "force-dynamic";

export default async function Simulator() {
  const me = await getMe();
  try {
    const [active, expired] = await Promise.all([
      apiGet<{ data: SimCredential[] }>("/credentials", { status: "active", limit: "80" }),
      apiGet<{ data: SimCredential[] }>("/credentials", { status: "expired", limit: "5" }),
    ]);
    return (
      <Shell
        me={me}
        active="simulator"
        title="Payment simulator"
        context={<span className="muted small">Submits through the real payments API</span>}
      >
        <SimulatorLab
          credentials={[...active.data, ...expired.data]}
          scenarios={[...SIMULATOR_SCENARIOS]}
          canSimulate={me.permissions.includes("simulate")}
        />
        <DecisionPlayground />
      </Shell>
    );
  } catch (e) {
    if (!(e instanceof UiApiError)) throw e;
    return (
      <Shell me={me} active="simulator" title="Payment simulator">
        <ErrorState>{e.message}</ErrorState>
      </Shell>
    );
  }
}
