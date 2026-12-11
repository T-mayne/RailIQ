# Deploying the public demo

The hosted demo runs as one Heroku web dyno against a Supabase Postgres database. Design and
trade-offs: [ADR-045](DECISIONS.md). A [`Dockerfile`](../Dockerfile) builds an equivalent image
for other hosts.

## What public demo mode changes

Setting `RAILIQ_DEPLOYMENT=public_demo`:

- Every role can read, export and submit simulated payments. Outage controls, policy drafts and
  activation, new lab experiments and recovery runs are refused by the server and shown as
  disabled in the UI.
- Simulated payments are limited to 20 per visitor address every 10 minutes and 1,000 per day
  for the whole site.
- `DATABASE_URL` may point to a hosted database, but only with `sslmode=require`. All server
  secrets and `RAILIQ_PUBLIC_ORIGIN` (the site's https address) must be set, or the server
  refuses to start. Session cookies are marked `Secure`.

It is still a shared, synthetic world without passwords. Visitors' simulated payments are
visible to everyone.

## Steps

1. **Database.** Create a Supabase project. Copy its **session pooler** connection string
   (Connect → Session pooler) and append `?sslmode=require`. The session pooler is needed
   because the server uses prepared statements.
2. **Load the data** from a seeded local database (`npm run db:start`, `db:reset`, `db:seed`,
   `populate`, `experiment -- run all`), in your own terminal:

   ```bash
   TARGET_DATABASE_URL='postgresql://...?sslmode=require' npm run db:publish
   ```

   This applies the migrations to the empty target and copies the data, without lab
   experiments, API keys or the audit log. It refuses a non-empty target.

3. **App.** In the Heroku dashboard, create an app. Under **Deploy**, connect this GitHub
   repository and deploy the `main` branch. The Node.js buildpack runs `heroku-postbuild`
   (regenerates the models, checks their hashes, builds) and starts the `Procfile` web process.
   Keep the web dyno count at **1**.
4. **Config vars** (Settings → Reveal config vars):

   | Key                                                                        | Value                                                                              |
   | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
   | `RAILIQ_DEPLOYMENT`                                                        | `public_demo`                                                                      |
   | `RAILIQ_PUBLIC_ORIGIN`                                                     | the app's URL without a trailing slash, e.g. `https://railiq-1a2b3c.herokuapp.com` |
   | `DATABASE_URL`                                                             | the Supabase URL from step 1                                                       |
   | `RAILIQ_SESSION_SECRET`, `RAILIQ_ADMIN_TOKEN`, `RAILIQ_SIM_WEBHOOK_SECRET` | from `npm run secrets:generate` (run locally)                                      |

   Changing config vars restarts the dyno.

5. **Check** the live site: sign in, open a payment trace, submit a simulated payment, and
   confirm that the outage controls show as disabled. If a page shows an error, the app log
   (More → View logs) names any missing or invalid setting without printing its value.

## Operating notes

- **One dyno only.** The simulated world, circuit breakers, background worker and jobs live in
  memory. Scaling out would give each dyno its own world.
- A restart (including Heroku's daily restart) clears breaker history and the in-memory
  rate-limit counters.
- The server uses about 300 MB of memory idle, which fits a 512 MB dyno.
- Eco dynos sleep after 30 minutes without traffic; the first visit then waits for the dyno to
  start. Basic dynos stay up.
- Supabase's free tier pauses a project after a week without activity; resume it from the
  dashboard.
