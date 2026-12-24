# FocusTask frontend

Vanilla ES-module frontend for the Todo API (`/api/v1`). No build step, no external
resources; it runs under a strict CSP
(`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`).

| File | Purpose |
| --- | --- |
| `index.html` | Markup only: no inline scripts, styles or handlers |
| `styles.css` | Light/dark theme, responsive layout |
| `js/api.js` | API client (`createApiClient`), `ApiError`, query building, error parsing |
| `js/ui.js` | Validation, filters, date formatting, allow-listed DOM builder, todo item renderer |
| `js/app.js` | Controller: state, events, rendering, edit dialog, theme |
| `tests/` | `node:test` unit tests plus static CSP/XSS checks |

Serve the directory from the same origin as the API. The base URL defaults to
`/api/v1`; it can be changed with `<meta name="api-base-url" content="/some/path">`
(only same-origin absolute paths are accepted).

Dynamic content is rendered with `createElement` and `textContent` only. `ui.js#h`
refuses any attribute outside an allow-list (no `on*`, `href`, `src` or `style`).

## Tests

```bash
nix shell nixpkgs#nodejs_22 -c node --test frontend/tests/*.test.mjs
```
