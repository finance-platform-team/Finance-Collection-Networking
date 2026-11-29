import { useState, type ReactNode } from 'react';
import { useTheme } from '../lib/useTheme';
import { hasStoredRegionChoice, type Region } from '../lib/useRegion';
import { VISITS_ONLY, PAGE_ENABLED } from '../lib/featureFlags';
import Icon from './Icon';
import './Layout.css';

export type PageKey =
  | 'collection-plan'
  | 'weekly-targets'
  | 'daily-collection'
  | 'dispute-management'
  | 'high-risk-companies'
  | 'sla'
  | 'accounts'
  | 'agents'
  | 'visits'
  | 'visit-plan'
  | 'visit-audit'
  | 'activity-communication'
  | 'approvals';

interface NavItem {
  key: PageKey;
  icon: string;
  label: string;
}

interface NavGroup {
  title: string;
  items: NavItem[];
}

// Every page's route/component/sidebar link is declared here; VISITS_ONLY and
// PAGE_ENABLED (featureFlags.ts) decide which groups/items actually show.
const ALL_NAV_GROUPS: NavGroup[] = [
  {
    title: 'Collection Plan',
    items: [
      { key: 'collection-plan', icon: 'fa-chart-line', label: 'Collection Plan' },
      { key: 'daily-collection', icon: 'fa-hand-holding-dollar', label: 'Daily Collection' },
      { key: 'weekly-targets', icon: 'fa-calendar-week', label: 'Weekly Targets & Ach' },
    ],
  },
  {
    // Day-to-day work: plan → log → talk about it.
    title: 'Field Activities',
    items: [
      { key: 'visit-plan', icon: 'fa-bullseye', label: 'Planned & Actual' },
      { key: 'visits', icon: 'fa-location-dot', label: 'Activities Log' },
      { key: 'activity-communication', icon: 'fa-comment', label: 'Activity Communication' },
    ],
  },
  {
    // Supervisor work: decisions waiting + checking quality.
    title: 'Review',
    items: [
      { key: 'approvals', icon: 'fa-bell', label: 'Approvals' },
      { key: 'visit-audit', icon: 'fa-magnifying-glass-chart', label: 'Activity Audit' },
    ],
  },
  {
    // Reference data the activities are built on.
    title: 'Master Data',
    items: [
      { key: 'accounts', icon: 'fa-building-shield', label: 'Accounts' },
      { key: 'agents', icon: 'fa-user-tie', label: 'Agents' },
    ],
  },
  {
    title: 'Management',
    items: [
      { key: 'dispute-management', icon: 'fa-scale-balanced', label: 'Dispute Management' },
      { key: 'sla', icon: 'fa-file-contract', label: 'SLA' },
      { key: 'high-risk-companies', icon: 'fa-triangle-exclamation', label: 'High Risk Companies' },
    ],
  },
];

const NAV_GROUPS: NavGroup[] = ALL_NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => PAGE_ENABLED[i.key]) })).filter(
  (g) => g.items.length > 0,
);

/** Groups that make up the field-activities app (what VISITS_ONLY keeps). */
const FIELD_GROUPS = new Set(['Field Activities', 'Review', 'Master Data']);

/** First page the sidebar shows — the app's landing page. */
export const DEFAULT_PAGE: PageKey = NAV_GROUPS[0]?.items[0]?.key ?? 'visits';

const REGION_OPTIONS: { code: Region; name: string; hint: string }[] = [
  { code: 'EG', name: 'Egypt', hint: 'Everything outside the KSA business units' },
  { code: 'KSA', name: 'Saudi Arabia', hint: 'AFW, AHJ, AKW, ALW, LCH, MKR, ADC, SNB' },
];

interface LayoutProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  region: Region | null;
  onRegionChange: (region: Region | null) => void;
  /** Per-page "waiting on you" counts, shown as a quiet pill on the nav link. */
  badges?: Partial<Record<PageKey, number>>;
  children: ReactNode;
}

export default function Layout({ active, onNavigate, region, onRegionChange, badges, children }: LayoutProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useTheme();
  // Groups default to expanded — a title only lands in this set once the user
  // collapses it.
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  function toggleGroup(title: string) {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(title)) next.delete(title);
      else next.add(title);
      return next;
    });
  }
  // The sidebar is off-canvas on phones, so the menu button carries the total.
  const badgeTotal = Object.entries(badges || {}).reduce((sum, [key, n]) => (PAGE_ENABLED[key as PageKey] ? sum + (n || 0) : sum), 0);
  const [regionModalOpen, setRegionModalOpen] = useState(() => !region && !hasStoredRegionChoice());

  function chooseRegion(code: Region | null) {
    onRegionChange(code);
    setRegionModalOpen(false);
  }

  function navigate(page: PageKey) {
    onNavigate(page);
    setMobileOpen(false);
  }

  // Below 760px the sidebar is an off-canvas overlay (opened via the floating
  // hamburger button) and the CSS forces it back to full width regardless of
  // `collapsed` — so toggling `collapsed` there is a no-op the user can't see.
  // Close the overlay instead; only actually collapse-to-rail on desktop widths.
  function toggleSidebarButton() {
    if (window.matchMedia('(max-width: 760px)').matches) {
      setMobileOpen(false);
    } else {
      setCollapsed((v) => !v);
    }
  }

  return (
    <div className="acc-shell">
      <div className={`acc-scrim-mobile${mobileOpen ? ' on' : ''}`} onClick={() => setMobileOpen(false)}></div>

      <aside className={`acc-sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}>
        <div className="acc-sb-brand">
          <div className="acc-logo">
            <Icon className="fa-solid fa-network-wired" />
            <span>
              Collection
              <br />
              Networking
            </span>
          </div>
          <button className="acc-sb-toggle" title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={toggleSidebarButton}>
            <Icon className={`fa-solid ${collapsed ? 'fa-angles-right' : 'fa-bars'}`} />
          </button>
        </div>
        <nav className="acc-sb-nav">
          {(VISITS_ONLY ? NAV_GROUPS.filter((g) => FIELD_GROUPS.has(g.title)) : NAV_GROUPS).map((group) => {
            const items = group.items;
            if (items.length === 0) return null;
            const isCollapsed = collapsedGroups.has(group.title);
            return (
              <div className="acc-sb-group" key={group.title}>
                <button type="button" className="acc-sb-group-hdr" onClick={() => toggleGroup(group.title)}>
                  <span className="acc-sb-label">{group.title}</span>
                  <Icon className={`fa-solid fa-chevron-down acc-sb-group-caret${isCollapsed ? '' : ' open'}`} />
                </button>
                {/* Icon-rail mode hides group headers entirely (no room, no toggle
                    affordance) — always show items there regardless of a group's
                    own collapsed state, so it never strands hidden icons. */}
                {(!isCollapsed || collapsed) && (
                  <ul className="acc-sb-group-items">
                    {items.map((item) => {
                      const badge = badges?.[item.key] || 0;
                      return (
                      <li key={item.key}>
                        <a
                          href="#"
                          className={item.key === active ? 'active' : ''}
                          title={badge ? `${item.label} — ${badge} waiting on you` : item.label}
                          onClick={(e) => {
                            e.preventDefault();
                            navigate(item.key);
                          }}
                        >
                          <Icon className={`fa-solid ${item.icon}`} />
                          <span className="acc-sb-label">{item.label}</span>
                          {badge > 0 && <span className="acc-sb-badge">{badge > 99 ? '99+' : badge}</span>}
                        </a>
                      </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
        <div className="acc-sb-foot">
          <button className="acc-sb-region-btn" title="Change region" onClick={() => setRegionModalOpen(true)}>
            <Icon className="fa-solid fa-earth-americas" />
            <span className="acc-sb-label">{region ? `Region: ${region}` : 'Region: All'}</span>
          </button>
          <div className="theme-switch" role="group" aria-label="Theme">
            <button className={`theme-btn${theme === 'light' ? ' active' : ''}`} title="Light theme" onClick={() => setTheme('light')}>
              <Icon className="fa-solid fa-sun" />
              <span className="theme-btn-label">Light</span>
            </button>
            <button className={`theme-btn${theme === 'dark' ? ' active' : ''}`} title="Dark theme" onClick={() => setTheme('dark')}>
              <Icon className="fa-solid fa-moon" />
              <span className="theme-btn-label">Dark</span>
            </button>
          </div>
        </div>
      </aside>

      <button
        className="acc-mobile-menu-btn"
        title={badgeTotal ? `Open menu — ${badgeTotal} waiting on you` : 'Open menu'}
        onClick={() => setMobileOpen(true)}
      >
        <Icon className="fa-solid fa-bars" />
        {badgeTotal > 0 && <span className="apv-menu-dot">{badgeTotal > 99 ? '99+' : badgeTotal}</span>}
      </button>

      <div className="acc-content-col">
        <main className="acc-main">{children}</main>
      </div>

      {regionModalOpen && (
        <div className="region-scrim" onClick={() => setRegionModalOpen(false)}>
          <div className="region-modal" onClick={(e) => e.stopPropagation()}>
            <div className="region-modal-icon">
              <Icon className="fa-solid fa-earth-americas" />
            </div>
            <h2>Select Your Region</h2>
            <p>This sets your default region across the app. You can change it anytime from the sidebar.</p>
            <div className="region-options">
              {REGION_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  className={`region-opt${region === opt.code ? ' sel' : ''}`}
                  onClick={() => chooseRegion(opt.code)}
                >
                  <span className="region-opt-code">{opt.code}</span>
                  <span className="region-opt-text">
                    <b>{opt.name}</b>
                    <small>{opt.hint}</small>
                  </span>
                </button>
              ))}
            </div>
            <button className="region-skip" onClick={() => chooseRegion(null)}>
              Skip — show everything, no region filter
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
