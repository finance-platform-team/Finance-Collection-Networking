# Collection Networking app: UI/UX review brief

**Purpose:** a UI/UX review of the visible pages, covering what is already fixed and what still needs a decision. Reviewers should comment on both.

## 1. Context

| | |
|---|---|
| Product | Internal app for collection agents and their supervisors at Andalusia Group (Egypt and KSA). Agents log field activities against insurance and direct accounts. Supervisors plan targets, approve account locations and review activity quality. |
| Platform | Power Apps code app (React 19, TypeScript, Vite), with data in Microsoft Dataverse. It runs inside the Power Apps player on desktop and mobile browsers. |
| Users | Field agents, often on a phone, and supervisors and managers, mostly on a laptop. |
| Language | English UI. Users are Arabic and English speakers. |
| Visual language | The app shell follows our internal "Injaz" app. The colors follow our "IPD Finance Tracker" app. |

## 2. Visible pages

| Sidebar group | Page | What it does |
|---|---|---|
| Field Activities | **Planned & Actual** | Targets per task owner by month and week, with achievement %, an expandable owner row and week cards. |
| Field Activities | **Activities Log** | Main list of logged activities, plus a drawer to add or edit one. The drawer has the account, stakeholder, Check In (GPS), objectives and result cards. |
| Field Activities | **Activity Communication** | Weekly objectives agreed with each agent, plus a review and discussion thread for each activity. |
| Review | **Approvals** | Account location requests waiting on the supervisor, with Approve and Reject (reject needs a reason). |
| Review | **Activity Audit** | Data-quality checks: activity date vs. created date, expected week vs. created week, and plan vs. actual. |
| Master Data | **Accounts** | Account list with class, type, target vs. actual, stakeholders and approved location. Supports bulk target updates. |
| Master Data | **Agents** | Agents with their system user and team. |

## 3. App shell (same on every page)

- **Sidebar:**
  - Light background, grouped sections, and an active bar on the current page.
  - Count badges, for example approvals waiting.
  - **Customize** lets users hide pages. **Collapse** shrinks the sidebar to an icon rail. Both are saved per browser.
- **Top bar:**
  - Breadcrumb in the form *Group › Page*.
  - **Search or jump to… (Ctrl+K)** command palette.
  - Region switch (All / EGY / KSA) and a light/dark theme toggle.
  - Notification bell for pending approvals, and a user menu.
- **Mobile (≤760px):**
  - The sidebar becomes an off-canvas drawer, opened from ☰.
  - Drawers go full width, and form inputs use 16px text so iOS doesn't zoom in.

## 4. Design system (tokens)

| Token | Light | Dark | Use |
|---|---|---|---|
| Primary | `#0f5c4b` deep teal | `#3fb593` | Primary buttons, active states |
| Accent | `#1a7560` | `#4cae92` | Links, icons, focus ring |
| Accent background | `#e1f1eb` mint | translucent teal | Selected chips, highlights |
| Canvas | `#eef3f1` | `#0f1715` | Page background |
| Surface | `#ffffff` | `#16211e` | Cards, tables, drawers |
| Text | `#10241e` / muted `#64766e` | `#e3ebe8` / `#8ea19a` | |
| Status | ok `#1f7a4d`, warn `#8a6420`, bad `#a33a3a`, info `#2f5d7d` | lighter versions of the same | Pills, KPI accents |

- **Fonts:**
  - Outfit for headings and numbers.
  - Inter for body text.
  - JetBrains Mono for codes.
- **Shapes:**
  - Cards have a 12px radius.
  - Controls are 36px tall with an 8px radius.
- **Focus:** a visible 2px focus ring for keyboard users only.
- **Motion:** `prefers-reduced-motion` is respected.

## 5. Findings and status

### Fixed in this pass

| # | Area | Problem | Change |
|---|---|---|---|
| 1 | KPI tiles (all pages) | Rows of fully tinted pastel cards (green, amber, red, blue) looked noisy and pulled attention evenly. | Cards now share a neutral surface. Status shows through the icon color and a slim 3px accent bar. Values are larger (24px, semibold) with tabular numbers. |
| 2 | Tables | Some pages used sentence-case headers and others used uppercase. | One header style everywhere: 11px uppercase with 0.05em tracking. Row padding is the same on all pages. |
| 3 | Controls | Buttons, selects, inputs and search fields had different heights (34–40px) and radii (7–9px). | All are 36px tall with an 8px radius. Pagination buttons have at least a 32px hit area. |
| 4 | Small text | Many labels, tags and badges were 10–10.5px. | Minimum text size is now 11px. |
| 5 | Old colors left over | Some beige and brown values from the old palette remained in placeholders, banners, search highlights and empty badges. | Replaced with theme tokens or `color-mix()` of tokens, so they also work in dark mode. |
| 6 | Motion | The Approvals bell icon wiggled forever, and the "pending location" dot in Accounts blinked forever. | Both now play 3 times and stop. Loading spinners and the GPS scan pulse still loop, because they show live work. |
| 7 | Naming | One page had three names: "Planned & Actual" in the sidebar, "Visits — Planned & Actual" as the title and "Create KPI achievement" on the button, plus "New objective" in the wizard. | The title now matches the sidebar ("Planned & Actual"). The button and wizard are both called **New Target**. |
| 8 | Subtitles | Subtitles were dot-separated lists of fields, for example "Activity Date vs. Created On · Expected Week vs. Created Week · …". | Each is now one plain sentence that says what the page is for. Subtitles are hidden on phones. |
| 9 | Form labels | Field labels were brand teal, so they competed with the actual links and actions. | Labels now use the main text color. Teal is kept for things you can act on. |

### Open: reviewer input wanted

1. **Notifications appear in three places.** Pending approvals show in the top-bar bell, in a floating card at the bottom right (once per new request), and as a sidebar badge. Should the floating card stay, or is the bell enough?
2. **Activities Log drawer length.** Adding an activity takes four sections (account, stakeholder, Check In, objectives and results), and each objective has its own result card. Should this be a stepper, a long form with section numbers (current), or a two-column layout on desktop?
3. **Table density.** Rows are about 48px tall. Supervisors scan long lists. Do we need a compact density toggle?
4. **Page width.** Content stretches to the full window, which makes tables very wide on large monitors. Should we cap it at about 1600px?
5. **Bulk and export actions in the page header.** Planned & Actual has *Export*, *Export by Week* and *New Target* side by side. Should exports move into one "Export ▾" menu?
6. **Arabic.** The UI is English-only. Is RTL or Arabic support needed for field agents?

## 6. Known limits of this review

- The review was done on the code (CSS, markup and copy) and checked with a production build. It was not done from screenshots against live data. Please check it visually in both light and dark themes and at phone width.
- The color contrast of the status colors on their light backgrounds should be checked with a contrast tool against WCAG AA (4.5:1 for text).
