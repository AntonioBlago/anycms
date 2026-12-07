# anyCMS: Next.js starter

Run it locally (Node 22), from this folder:

```bash
npm ci
npm run prebuild                     # builds the connector in packages/ if its dist is missing
CONTENT_DIR=./.content npm run dev   # http://localhost:3000
```

Webhook path `/api/visibly/webhook`. Deploying, variables and the error table: [root README, Start building](../../README.md#start-building); on Vercel see [No disk at all](../../README.md#no-disk-at-all-commit-to-github-vercel). Tests: `npm run build && node test/e2e.mjs`.
