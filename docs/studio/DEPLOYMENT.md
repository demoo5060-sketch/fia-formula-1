# Deployment

Owner: Platform Engineer.

## Public URL

https://fia-formula-1-nl7y8g-preview.freebuff.site

The preview environment is published and is the public link. It serves the static Vite build.

## Build

```
npm ci
npm test
npm run build
```

Output: `dist/` with `index.html` and hashed assets.

## Hosting files

| File | Purpose |
| --- | --- |
| `deploy.json` | Sites manifest: `worker.mjs` module, `dist` assets, SPA fallback |
| `worker.mjs` | Serves `env.ASSETS` |
| `site-id.txt` | Sites site id |

## Deploy

1. Build with `npm run build`.
2. Deploy `deploy.json` to the preview environment with a new request id.
3. Load the public URL on a phone-sized browser and check the menu and a race weekend.
4. Publish the preview.

## Rules

- Deploy only a green build.
- Never commit keys.
- Test the deployed URL, not only the dev server.
