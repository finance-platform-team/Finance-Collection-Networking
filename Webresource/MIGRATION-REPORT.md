# Web resource migration report: Collection

Generated: 2026-12-01 · Source: Power Apps Code App · Output: `Webresource/index.html` (3,617 KB, single file; 1,688 KB gzipped)

## Result
⚠️ **Ready to upload, with limitations.** All Dataverse features were transferred. Three features call outside services (document storage, address search, map tiles). They are carried over unchanged, but they depend on network and policy settings in the hosting environment. See "Behaviour differences to check".

## How to upload
1. In the environment that holds the Collection tables (the Code App's home environment, `environmentId` in `power.config.json`), open **Solutions → your solution → New → More → Web resource**.
2. Display name: `Collection`. Name: `<prefix>_/collection/index.html` (any name ending in `.html`).
3. Type: **Webpage (HTML)**. Upload `Webresource/index.html`. Save, then **Publish**.
4. Open it directly at `https://<org>.crm*.dynamics.com/WebResources/<name>`, or add it to a model-driven app's site map (Subarea → Web resource).

At 3.62 MB the file is under the default 5 MB web resource limit. If upload is refused, ask an admin to check **Settings → Email → Maximum file size** (this setting also controls the web resource size limit).

## Cross-environment calls
No cross-environment calls were found, so nothing was changed for this. The app reads and writes the tables of the environment that hosts the web resource.

## What was converted
| Code App piece | In the web resource |
|---|---|
| `@microsoft/power-apps/data`: the 28 generated table services plus direct `getClient().updateRecordAsync` calls in `src/lib/accountLocation.ts`, `src/lib/activityComm.ts`, `src/pages/Accounts.tsx`, `Agents.tsx`, `VisitPlan.tsx`, `Visits.tsx` (lookup binds with `@odata.bind`) | Dataverse Web API (`/api/data/v9.2/…`) in the same environment, using the signed-in user's session |
| `@microsoft/power-apps/app` `getContext()`: used in `src/lib/useCurrentUser.ts:52`, `src/lib/collectionRoles.ts:50` and `src/pages/DailyCollection.tsx:733` to find the current user (Entra object id → `systemusers`) | `WhoAmI` + `systemusers` lookup (fullName, objectId, UPN). The current user, roles, location-admin check and Daily Collection "entered by" work as before |
| `@microsoft/power-apps/data/metadata/dataverse` | Type-only import in the generated services. Removed at build time. No app code calls `getMetadata`, so nothing is lost |
| Google Fonts `<link>` in `index.html` (Outfit 400–700, Inter 400–600, JetBrains Mono 500, Plus Jakarta Sans 400–700) | The same font files are embedded in the HTML as data URIs (latin + latin-ext subsets, 253 KB). They load with no call to `fonts.googleapis.com`, so the design is identical even where the org's CSP or a firewall blocks Google. The files are kept in `Webresource/kit/fonts/`. If you change the fonts in `index.html`, refresh them with `node Webresource/kit/fonts/fetch-fonts.mjs` |
| Font Awesome CSS/fonts, inline SVG icons, Leaflet CSS | Bundled into the single HTML file |

## Could not transfer
Nothing. Every feature was transferred.

## Behaviour differences to check
- **Security roles.** The Code App worked through a connection. The web resource acts as the signed-in Dataverse user, so every user needs a security role that grants access to all tables the app touches: the `cr301_*`, `cfm_*`, `hr_employees`, `ar_disputemanagements`, `pm_kpiachievments`, `stf_kpiachievmentbreakdowns`, `strategy_kpises` tables, plus read access to `systemuser`, `role` and `businessunit`. The location-admin check (`collectionRoles.ts`) reads `systemuserroles_association`, which needs read access to Security Roles.
- **Documents (Daily Collection, Dispute Management):** `src/lib/docs.ts:7` posts to a Power Automate HTTP-trigger flow (`CFM_CollectionDocs`) for SharePoint list, upload and delete. The call is unchanged and does not depend on the hosting environment. HTTP-trigger flows send CORS headers, so it should work as it did in the Code App. Check one upload after deployment. The flow URL carries its SAS signature and is embedded in the HTML, just as it was in the Code App bundle.
- **Address search** in the location picker (`src/components/LocationPicker.tsx:51`) calls `nominatim.openstreetmap.org`, and the **map** (`src/components/MapPin.tsx:43`) loads tiles from `tile.openstreetmap.org`. Both are external hosts. If the org or a firewall blocks them, the app already falls back to its own messages ("Search isn't available right now…" and the tile-error notice). The SVG radar has no external dependency.
- **Check In GPS inside a model-driven app.** The web resource runs in an iframe on the same origin as the app, so geolocation is normally allowed. In the Power Apps mobile app, the user may need to grant location permission to the Power Apps app itself. `accountLocation.ts` already detects a blocked permission and shows a message.
- **Navigation.** All Google Maps links use `target="_blank"` and open in a new tab. The "Reload" menu item (`Layout.tsx:317`) reloads only the web resource frame, which is the intended behaviour.
- **Query parameters** reach the app only through `?data=…`. The app does not currently read any.

## Files written
Everything is in one folder, `Webresource/`:
- `Webresource/index.html`: the web resource (upload this one file)
- `Webresource/MIGRATION-REPORT.md`: this report
- `Webresource/kit/`: build kit (shims + Vite config). Rebuild any time with `npm run build:webresource`.

Outside the folder only `package.json` (and its lockfile) changed: a `build:webresource` script and the `vite-plugin-singlefile` dev dependency.

## Checks run
- Build: ok. One output file, `Webresource/index.html`, 3,617 kB.
- Fonts (all network outside the org blocked): Outfit, Inter, JetBrains Mono, Plus Jakarta Sans and Font Awesome all reported `loaded`. Headings compute to Outfit and body text to Inter, as in the Code App.
- Page tour: Daily Collection, Planned & Actual, Activity Communication, Approvals and Accounts opened, plus dark mode, with 0 console or page errors.
- Smoke test (headless browser, mocked Dataverse): the app rendered (sidebar, Collection Plan, region prompt, signed-in user from `WhoAmI`). 0 console errors, 0 page errors, 0 calls to other orgs, 0 external calls on load, 0 separate files referenced. On startup it made 14 Dataverse Web API calls, all relative to the hosting org.
