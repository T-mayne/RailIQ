/**
 * Prints fresh server secrets for a hosted deployment (ADR-045), in the formats the server
 * validates. Run it in your own terminal and paste the values into the host's secret settings.
 * Nothing is written to disk or sent anywhere.
 */
import { randomBytes } from "node:crypto";

const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

console.log(`RAILIQ_SESSION_SECRET=${secret("sess_sim_")}`);
console.log(`RAILIQ_ADMIN_TOKEN=${secret("adm_test_")}`);
console.log(`RAILIQ_SIM_WEBHOOK_SECRET=${secret("whsec_sim_")}`);
