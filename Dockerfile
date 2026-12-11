# RailIQ public demo image (ADR-045). One instance; see docs/DEPLOYMENT.md.
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Deterministic, seeded model artifacts; the build fails if they differ from the committed hashes.
RUN npm run bootstrap && npm run train && sha256sum -c deploy/model.sha256
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production RAILIQ_DEPLOYMENT=public_demo PORT=8080
COPY --from=build /app/package.json /app/next.config.ts ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/.next ./.next
COPY --from=build /app/data/generated/bootstrap/model.json /app/data/generated/bootstrap/latency-model.json ./data/generated/bootstrap/
USER node
EXPOSE 8080
CMD ["sh", "-c", "exec node_modules/.bin/next start -p ${PORT}"]
