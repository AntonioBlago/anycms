# Monorepo: der Connector wird mitgebaut, Build-Kontext ist die Repo-Wurzel.
# npm ci installiert genau die versionierten Lockfiles, nichts Neueres.
FROM node:22-alpine AS build
WORKDIR /repo

COPY packages/ai-automation-connector/package.json packages/ai-automation-connector/package-lock.json packages/ai-automation-connector/tsconfig.json ./packages/ai-automation-connector/
COPY packages/ai-automation-connector/src ./packages/ai-automation-connector/src
RUN cd packages/ai-automation-connector && npm ci --no-audit --no-fund && npm run build

COPY apps/nextjs/package.json apps/nextjs/package-lock.json ./apps/nextjs/
RUN cd apps/nextjs && npm ci --no-audit --no-fund
COPY apps/nextjs ./apps/nextjs
RUN cd apps/nextjs && npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV CONTENT_DIR=/data/content
# `output: standalone` legt einen fertigen Server samt noetiger Module ab.
# server.js landet in der WURZEL des standalone-Ordners, nicht unter
# apps/nextjs/: dieses Repo ist kein npm-Workspace, also erkennt Next.js keine
# Monorepo-Wurzel. Der E2E-Test faengt es, falls sich das je aendert.
COPY --from=build /repo/apps/nextjs/.next/standalone ./
COPY --from=build /repo/apps/nextjs/.next/static ./.next/static
EXPOSE 8080
CMD ["sh", "-c", "HOSTNAME=0.0.0.0 PORT=${PORT:-8080} node server.js"]
