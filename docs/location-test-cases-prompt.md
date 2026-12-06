You are a senior QA engineer. Write the most complete set of test cases you can for the **Location / Check In feature** of a Power Apps Code App (React, runs inside the Power Apps player iframe, data in Dataverse) used by a Collection team. Aim for **at least 250 test cases**. Do not stop early or summarize ("and similar cases…"). Write every case out in full.

## Output format

Output one table per area (areas are listed below) with these columns:
`ID | Area | Title | Role | Device/Browser | Preconditions | Steps | Test data | Expected result | Type | Priority`

- **ID** format: `LOC-<area code>-<number>`, for example `LOC-CI-001`.
- **Type**: Positive, Negative, Boundary, Permission, Error handling, Concurrency, Data integrity, UI/UX, Regression.
- **Priority**: P1 (blocks field work or corrupts data), P2 (wrong result or flag), P3 (cosmetic).
- After the tables, list any gaps or ambiguous behaviors you noticed as open questions.

## Roles

- **Agent**: an active collection agent record (`cr301_agents`) linked to their user or employee. Logs activities and proposes locations.
- **Collection Supervisor**: holds the "Collection - Supervisor" security role. Reviews location requests but **cannot review a request they submitted themselves**.
- **Admin**: holds "Collection - Admin" or System Administrator. Can review any request, **including their own**.
- **Unlinked user**: not linked to any agent and not a manager. Gets no access.

## Data model

**Approved location** is stored on the account (`cr301_accounts`) as `cr18c_latitude`, `cr18c_longitude` and `cfm_locationversion`. If either coordinate is empty, the account has no location. A missing version counts as 1.

**Location requests** (`cfm_accountlocationrequests`) have these fields:
- `cfm_name`: the source. One of "Device GPS", "Google Maps link", "Picked on map" or "Entered by hand". Older rows with no name count as GPS if they have an accuracy value, otherwise as manual.
- Coordinates: lat and lng.
- `cfm_accuracy`: stored only when the source is GPS, rounded to whole metres.
- `cfm_requesttype`: Initial or Change. Change applies when the account already has a location.
- `cfm_status`: Pending (0), Approved (1) or Rejected (2).
- `cfm_rejectreason`, `cfm_reviewedby`, `cfm_reviewedon`.
- `cfm_sourcevisit`: the activity the request was proposed from.

Rules for requests:
- Requests are never deleted, so they also serve as the account's history.
- **Only one Pending request per account.** The server is re-checked before a new request is created. If one is already pending, submission fails with "A location request for this account is already pending approval."

**Approve** runs in this order:
1. Read the account.
2. Write the new lat/lng to the account, with version = previous version + 1 (the first location gets version 1).
3. Mark the request Approved and set the reviewed-on time.
4. Bind the reviewer as a separate, best-effort step.

If step 2 fails, the request stays Pending. If step 2 succeeds but step 3 fails, the error is "The account location was updated, but the request could not be closed."

**Reject** sets status Rejected, the reason and the reviewed-on time. The account keeps its current location.

**Saved on the activity** (`cr301_visits`):

| Field | What it holds |
|---|---|
| `cfm_checkintime` | When the agent confirmed the Check In |
| `cr18c_completionlatitude` / `cr18c_completionlongitude` | Agent's GPS position (empty if no location) |
| `cfm_checkinaccuracy` | GPS accuracy, rounded to metres |
| `cfm_checkinproximity` | Matched 766340000 / Within 766340001 / Away 766340002 / First location 766340003 / empty |
| `cr18c_distance` | Distance from the account, rounded to metres |
| `cfm_checkinreason` | The reason the agent gave, if any |
| `cfm_checkinaccountlatitude` / `cfm_checkinaccountlongitude` / `cfm_checkinlocationversion` | Snapshot of the account's approved location at Check In |

Changing an account's location later must **never** change past activities.

## Thresholds (fixed in code)

- **Matched**: distance ≤ 50 m.
- **Within range**: distance > 50 m and ≤ 500 m.
- **Away**: distance > 500 m. A reason is required.
- **Low accuracy (Check In)**: accuracy > 500 m. A reason is required. Proximity is **not** judged, because the distance can't be trusted.
- **Registering a location from GPS** needs accuracy ≤ 100 m. Above that the Propose / Send button is hidden or disabled, and only "Link or map" is offered.
- **Distance**: haversine formula with Earth diameter 12,742,000 m. Displayed as "123 m" under 1000 m and "1.2 km" from 1000 m.
- **Accuracy meter** levels:

  | Accuracy | Level | Label |
  |---|---|---|
  | ≤ 20 m | 4 | Excellent |
  | ≤ 50 m | 3 | Good |
  | ≤ 500 m | 2 | Fair |
  | > 500 m | 1 | Poor |

  Accuracy of 1000 m or more is displayed in km.

## Reasons

- **Away**: "No network coverage", "Location was saved wrong", "Other". Other needs free text up to 500 characters and is saved as "Other: <text>".
- **Low accuracy**: "Using a computer (no GPS)", "Weak GPS signal / indoors", "Other". Saved as "Low accuracy (±N m): <reason>".
- **No location**: "Location permission is blocked", "Device has no GPS / location is off", "Other". Saved as "No location: <reason>".
- Tapping a selected chip unselects it. Choosing "Other" with empty or whitespace-only text counts as no reason.

## GPS reading behavior

**Check In** watches high-accuracy GPS for up to 10 s, keeps the best fix, and stops early when a fix is ≤ 20 m.
**Register** (Propose Location in edit mode) waits up to 20 s and stops early at ≤ 15 m.

If no fix arrives (for example, iOS indoors gives "position unavailable"), the app falls back to normal accuracy: 15 s timeout, and the fix may be up to 60 s old.

Error messages:
- Location not supported: "This device or browser does not support location."
- Permission denied, case 1: the Power Apps host iframe doesn't allow geolocation, so the browser never asks. The message says to open the app from the Power Apps mobile app or ask IT.
- Permission denied, case 2: the browser blocked it. The message says to use the lock icon → Site settings → Location → Allow.
- Permission denied, generic message for other cases.
- Timeout: "Your location could not be read in time…"
- Position unavailable: "Your location is not available right now…"

## Areas to cover (each gets its own table)

### 1. CI: Check In section in New Activity

The Check In section has these states:

| State | What the agent sees |
|---|---|
| No company picked | "Pick a company first" |
| Idle, account has a location | "Location approved · vN" badge, a Navigate link (Google Maps driving directions) and "Check in now" |
| Idle, account has no location | "No location yet" |
| Reading | "Locating you…" |
| Ready | Status, distance, accuracy meter, read-at time, Refresh, and coordinate rows for You and the Account (links to Google Maps) |
| Error | Error message, "Try again", the no-location reason picker and Continue |
| Confirmed | "Checked in · time", a badge, Redo. Flagged style when there is no location, low accuracy or Away |

Rules for the New Activity form:
- Check In is **required** to save a new activity. Saving without it shows "Check In before saving the activity." and scrolls to the section.
- Changing the company clears the confirmed Check In and remounts the section. Redo also clears it and starts a fresh read.
- Confirm is disabled until a required reason is given.
- While a reason is missing, the footer says "Pick a reason to confirm."
- When the account has a location **and** a pending change request, the note "A location change is pending approval — version N is still used" appears, and the comparison still uses the current version.

### 2. FL: First location during Check In (account has no approved location)

Proposing from GPS:
- Shows the Propose button when accuracy is ≤ 100 m. When accuracy is worse, it shows a "too rough" message instead.
- After proposing, the section shows "Location sent for approval". If someone else's request is already pending, it shows "A location is already pending approval" and no buttons.
- The request stays pending **even if the activity is cancelled**.

"Link or map" picker:
- Available in both the Ready and Error states.
- If the activity is saved, the request is linked to it (`cfm_sourcevisit`).

Saved proximity:
- "First location" when there was GPS with accuracy ≤ 500 m and the account had no location.
- Empty otherwise.

### 3. LP: Location Picker

**Paste link tab.** It parses, in this order:

1. The Google Maps place pin `!3dLAT!4dLNG`. It takes precedence over `@LAT,LNG`.
2. A query parameter: `q`, `query`, `ll`, `sll`, `destination`, `daddr`, `center` or `coordinate`. Also supports the `loc:` prefix and a `+` before the longitude.
3. A `/place/`, `/search/` or `/dir/` path segment.
4. `@LAT,LNG`.
5. Degrees-minutes-seconds, for example `30°02'39.9"N 31°14'08.6"E`. S and W make the value negative, and ′ ″ symbols are accepted.
6. A plain pair such as `30.0444, 31.2357`, with an optional `( )`, or `;` / space as the separator.

URL-encoded input is decoded first.

Validation messages:
- Short links (`maps.app.goo.gl`, `goo.gl/maps`, `g.co/kgs`) show a specific hint explaining how to copy the coordinates.
- Invalid input shows "No coordinates found".
- Coordinates are rejected when |lat| > 90, |lng| > 180, the value is not a number, or the point is exactly 0,0.
- A valid result shows the formatted coordinates, for example "30.04440° N, 31.23570° E", linked to Google Maps.

**Pick on map tab.**
- Searches OpenStreetMap Nominatim, limited to Egypt and Saudi Arabia, top 5 results.
- When the search service fails, it shows "Search isn't available right now…". No results shows "Nothing found…".
- Clicking a result drops the pin there. The pin is draggable.
- The map opens at the "near" point at zoom 17, or at Cairo at zoom 11.

**Submit button.**
- "Send for approval" is disabled until a point exists or while a request is busy. Cancel closes the picker.
- Source is saved as "Google Maps link" or "Picked on map", with accuracy empty.

### 4. PL: Propose Location from an already-saved activity (edit mode)

- Title is "Register …" or "Update …", depending on whether the account has a location.
- Buttons: "Use my location", then "Read again", "Link or map" and "Send for approval".
- Send for approval is disabled when accuracy > 100 m.
- The request type is Change when the account already has a location.
- When a request is already pending, the section shows only the pending message.

### 5. ED: Editing a saved activity

- The saved Check In is read-only.
- "Update check-in location" or "Check in now" opens a re-check. The new Check In replaces the saved one only on Save, and the toast says "Activity updated — check-in location updated".
- Cancelling the re-check keeps the saved one.

### 6. AP: Approvals page and Accounts → Location drawer

Approvals page tabs:
- **Waiting on me**: supervisors only, and the default tab for them.
- **My requests**: everyone.
- **History**: supervisors only.

Other Approvals page behavior:
- KPI counts for approved and rejected requests in the last 30 days.
- A sidebar badge with the count of requests waiting on the current user.

Accounts → Location drawer:
- Shows the current approved location and version, with Navigate and Open map.
- Shows the pending request: type (First location / Location change), source tag, "moves X" distance between the old and new point, and approve/reject for supervisors.
- Shows the full request history: submitted by/on, approved/rejected by/on and the reason.
- A supervisor can submit a location through the picker there.

Review rules:
- Rejecting needs a non-empty reason, up to 2000 characters.
- A supervisor reviewing their own request gets "You cannot review your own submission — another Collection Supervisor has to review it." An admin is allowed.
- After a decision, both the requests and the accounts are reloaded.

Accounts list:
- Location column: "Located · vN" or "Add location".
- Filter: All, Location approved, Registration required, Pending.
- CSV export includes Location ("lat, lng (vN)" or "Registration required") and Location Request.

### 7. VL: Activities list, badges and export

Badges on the activities list:
- No location
- Low accuracy
- Matched
- Within range
- Away, with the reason shown
- First location
- "—" when there is nothing to show

"N away" distance text appears under the badge.

CSV export has check-in status, distance and reason columns.

Old activities that have no Check In still display correctly.

### 8. DI: Data integrity and concurrency

- Two agents propose for the same account at the same moment.
- Two supervisors approve or reject the same request at the same time.
- An approval while an agent is mid-Check In against the old version: the activity keeps the old snapshot and version.
- Version increments correctly over several approvals: 1 → 2 → 3.
- A rejected request leaves the account unchanged.
- A partial failure during approve.
- Linking the request to the activity fails. The request must still stand.
- The reviewer bind fails. The decision still succeeds.
- Network drops in the middle of save.
- Paging of more than 5000 requests or accounts.

### 9. PE: Permissions and roles

Test each role against each screen and action:
- Unlinked user sees the no-access message.
- Agent cannot see approve or reject.
- Supervisor cannot review their own request.
- Admin can review their own request.
- The role arrives after the first render. The Approvals tab must switch to the supervisor queue once the role is known.

### 10. DV: Devices and environments

Test on:
- Power Apps mobile app on Android and on iOS.
- Safari on iOS.
- Chrome on Android.
- Desktop Chrome or Edge with no GPS (expect low accuracy or a Wi-Fi fix).
- Location off.
- Permission denied, then allowed and reloaded.
- Iframe permission policy blocking geolocation.
- Airplane mode.
- Indoors vs outdoors.
- A slow fix that improves over 10 s.
- Mock or fake GPS.
- Dark mode.
- Phone width, 360 px.
- RTL and Arabic text in the reason.

### 11. BV: Boundary values (make these explicit, one row each)

- **Distance**: 0, 49.9, 50, 50.1, 499.9, 500, 500.1, 999, 1000 and 25,000 m. Include both the proximity result and the display format.
- **Check In accuracy**: 20, 21, 50, 51, 100, 101, 500, 501, 999, 1000 and 1500 m. Cover the meter level, low-accuracy handling, whether Propose is allowed, and the km display.
- **Coordinates**: lat ±90 / ±90.0001, lng ±180 / ±180.0001, the 0,0 point, negative values, and more than 6 decimals.
- **Text length**: "Other" text at 0, 1, 500 and 501 characters, and whitespace only. Reject reason at 1 and 2000 characters.

### 12. SEC: Security and abuse

- Spoofed or mock GPS.
- Pasting a link that contains script or HTML.
- Very long pasted text.
- Editing a request through the API to approve your own request.
- Agent trying to write the account's location directly.
- Note: the app shows "GPS indicates, it doesn't prove, presence". Cover how flagged check-ins surface to supervisors.

Make every expected result specific: exact badge, exact message text where given above, the exact Dataverse field values written, and what must NOT change.
