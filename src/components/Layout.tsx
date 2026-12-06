import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useTheme } from '../lib/useTheme';
import { hasStoredRegionChoice, type Region } from '../lib/useRegion';
import { useCurrentUser } from '../lib/useCurrentUser';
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

/** Groups that make up the field-activities app (what VISITS_ONLY keeps). */
const FIELD_GROUPS = new Set(['Field Activities', 'Review', 'Master Data']);

/** Every page this build offers, grouped — before the user's own sidebar hiding. */
const NAV_GROUPS: NavGroup[] = ALL_NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => PAGE_ENABLED[i.key]) })).filter(
  (g) => g.items.length > 0 && (!VISITS_ONLY || FIELD_GROUPS.has(g.title)),
);
const ALL_ITEMS = NAV_GROUPS.flatMap((g) => g.items.map((i) => ({ ...i, group: g.title })));

/** First page the sidebar shows — the app's landing page. */
export const DEFAULT_PAGE: PageKey = NAV_GROUPS[0]?.items[0]?.key ?? 'visits';

const REGION_OPTIONS: { code: Region; name: string; hint: string }[] = [
  { code: 'EG', name: 'Egypt', hint: 'Everything outside the KSA business units' },
  { code: 'KSA', name: 'Saudi Arabia', hint: 'AFW, AHJ, AKW, ALW, LCH, MKR, ADC, SNB' },
];

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD_KEY = IS_MAC ? '⌘' : 'Ctrl';

// ---- sidebar preferences (per browser, like Injaz) --------------------------
const HIDDEN_KEY = 'collection.sidebar.hidden.v1';
const COLLAPSED_KEY = 'collection.sidebar.collapsed.v1';

function readHidden(): Set<PageKey> {
  try {
    const raw = localStorage.getItem(HIDDEN_KEY);
    return new Set(raw ? (JSON.parse(raw) as PageKey[]) : []);
  } catch {
    return new Set();
  }
}
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked (private window) — the choice lasts for this session */
  }
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));

/** A "needs your attention" item in the top bar's bell. */
export interface ShellNotification {
  id: string;
  title: string;
  detail: string;
  page: PageKey;
}

interface LayoutProps {
  active: PageKey;
  onNavigate: (page: PageKey) => void;
  region: Region | null;
  onRegionChange: (region: Region | null) => void;
  /** Per-page "waiting on you" counts, shown as a quiet pill on the nav link. */
  badges?: Partial<Record<PageKey, number>>;
  notifications?: ShellNotification[];
  children: ReactNode;
}

export default function Layout({ active, onNavigate, region, onRegionChange, badges, notifications = [], children }: LayoutProps) {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [hidden, setHidden] = useState<Set<PageKey>>(readHidden);
  const [customizing, setCustomizing] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [menu, setMenu] = useState<'' | 'bell' | 'me'>('');
  const [theme, setTheme] = useTheme();
  const { user } = useCurrentUser();
  const [regionModalOpen, setRegionModalOpen] = useState(() => !region && !hasStoredRegionChoice());

  const groups = NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !hidden.has(i.key) || i.key === active) })).filter(
    (g) => g.items.length > 0,
  );
  const current = ALL_ITEMS.find((i) => i.key === active);
  // The sidebar is off-canvas on phones, so the menu button carries the total.
  const badgeTotal = Object.entries(badges || {}).reduce((sum, [key, n]) => (PAGE_ENABLED[key as PageKey] ? sum + (n || 0) : sum), 0);

  function navigate(page: PageKey) {
    onNavigate(page);
    setMobileOpen(false);
    setMenu('');
  }

  function toggleCollapsed() {
    setCollapsed((c) => {
      store(COLLAPSED_KEY, c ? '0' : '1');
      return !c;
    });
  }

  function setVisible(key: PageKey, visible: boolean) {
    const next = new Set(hidden);
    if (visible) next.delete(key);
    else next.add(key);
    if (ALL_ITEMS.every((i) => next.has(i.key))) return; // never hide everything
    store(HIDDEN_KEY, JSON.stringify([...next]));
    setHidden(next);
  }

  function chooseRegion(code: Region | null) {
    onRegionChange(code);
    setRegionModalOpen(false);
  }

  // Each page starts at the top.
  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [active]);

  // Ctrl/Cmd+K opens "jump to"; "/" focuses the page's own search box when it has one.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((p) => !p);
        return;
      }
      if (e.key === 'Escape') setMenu('');
      if (e.key === '/' && !typing(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const box = document.querySelector<HTMLInputElement>('.acc-main .acc-search input');
        e.preventDefault();
        if (box) box.focus();
        else setPaletteOpen(true);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // First + second name only ("Ahmed Mahmoud AbdElWahed Abdallah" -> "Ahmed Mahmoud").
  const shortName = (user?.name || '').trim().split(/\s+/).slice(0, 2).join(' ');

  return (
    <div className={`acc-shell${collapsed ? ' sb-collapsed' : ''}`}>
      <div className={`acc-scrim-mobile${mobileOpen ? ' on' : ''}`} onClick={() => setMobileOpen(false)}></div>

      <aside className={`acc-sidebar${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`} aria-label="Main navigation">
        <div className="sb-brand">
          <button
            type="button"
            className="sb-logo"
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            onClick={() => (mobileOpen ? setMobileOpen(false) : toggleCollapsed())}
          >
            <Icon className="fa-solid fa-network-wired" />
          </button>
          <span className="sb-brand-text">
            <b>Collection</b>
            <small>Networking</small>
          </span>
        </div>

        <nav className="sb-nav">
          {groups.map((group) => (
            <div className="sb-group" key={group.title}>
              {collapsed ? <div className="sb-sep" /> : <div className="sb-group-label">{group.title}</div>}
              {group.items.map((item) => {
                const on = item.key === active;
                const badge = badges?.[item.key] || 0;
                return (
                  <a
                    key={item.key}
                    href="#"
                    className={`sb-item${on ? ' active' : ''}`}
                    aria-current={on ? 'page' : undefined}
                    title={collapsed ? (badge ? `${item.label} · ${badge} waiting on you` : item.label) : badge ? `${badge} waiting on you` : undefined}
                    onClick={(e) => {
                      e.preventDefault();
                      navigate(item.key);
                    }}
                  >
                    <Icon className={`fa-solid ${item.icon} sb-icon`} />
                    <span className="sb-label">{item.label}</span>
                    {badge > 0 && <span className="sb-count">{badge > 99 ? '99+' : badge}</span>}
                  </a>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="sb-foot">
          <button type="button" className="sb-item" title={collapsed ? 'Customize sidebar' : undefined} onClick={() => setCustomizing(true)}>
            <Icon className="fa-solid fa-sliders sb-icon" />
            <span className="sb-label">Customize</span>
          </button>
          <div className="tb-pop-wrap sb-me-wrap">
            <button
              type="button"
              className="sb-me"
              title={collapsed ? shortName || 'Account' : undefined}
              aria-label="Account menu"
              aria-expanded={menu === 'me'}
              onClick={() => setMenu(menu === 'me' ? '' : 'me')}
            >
              <span className="tb-avatar">{initials(user?.name || '')}</span>
              <span className="sb-me-name">{shortName || 'Signed in'}</span>
              <Icon className="fa-solid fa-ellipsis-vertical sb-me-more" />
            </button>
            {menu === 'me' && (
              <>
                <div className="tb-pop-scrim" onClick={() => setMenu('')} />
                <div className="tb-pop sb-me-pop" role="menu">
                  <div className="tb-me-card">
                    <span className="tb-avatar lg">{initials(user?.name || '')}</span>
                    <span>
                      <b>{shortName || 'Signed in'}</b>
                    </span>
                  </div>
                  <div className="tb-pop-sep" />
                  <button type="button" className="tb-pop-item" role="menuitem" onClick={() => { setMenu(''); setRegionModalOpen(true); }}>
                    <Icon className="fa-solid fa-earth-americas" /> Region: {region === 'EG' ? 'Egypt' : region === 'KSA' ? 'Saudi Arabia' : 'All'}
                  </button>
                  <button type="button" className="tb-pop-item" role="menuitem" onClick={() => { setMenu(''); setTheme(theme === 'dark' ? 'light' : 'dark'); }}>
                    <Icon className={`fa-solid ${theme === 'dark' ? 'fa-sun' : 'fa-moon'}`} /> {theme === 'dark' ? 'Light mode' : 'Dark mode'}
                  </button>
                  <button type="button" className="tb-pop-item" role="menuitem" onClick={() => { setMenu(''); setCustomizing(true); }}>
                    <Icon className="fa-solid fa-sliders" /> Customize sidebar
                  </button>
                  <button type="button" className="tb-pop-item" role="menuitem" onClick={() => window.location.reload()}>
                    <Icon className="fa-solid fa-rotate" /> Refresh data
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </aside>

      <div className="acc-content-col">
        <header className="tb">
          <button
            type="button"
            className="tb-menu"
            aria-label={badgeTotal ? `Open menu — ${badgeTotal} waiting on you` : 'Open menu'}
            onClick={() => setMobileOpen(true)}
          >
            <Icon className="fa-solid fa-bars" />
            {badgeTotal > 0 && <span className="tb-menu-dot" />}
          </button>
          <nav className="tb-crumbs" aria-label="Breadcrumb">
            <span className="tb-crumb">{current?.group || 'Collection'}</span>
            <Icon className="fa-solid fa-chevron-right tb-chev" />
            <span className="tb-title">{current?.label || ''}</span>
          </nav>

          <div className="tb-right">
            <button type="button" className="tb-search" onClick={() => setPaletteOpen(true)}>
              <Icon className="fa-solid fa-magnifying-glass" />
              <span className="tb-search-text">Search or jump to…</span>
              <span className="tb-keys">
                <kbd>{MOD_KEY}</kbd>
                <kbd>K</kbd>
              </span>
            </button>

            <div className="tb-region" role="group" aria-label="Region">
              {([null, 'EG', 'KSA'] as (Region | null)[]).map((code) => (
                <button
                  key={code || 'all'}
                  type="button"
                  className={region === code ? 'on' : ''}
                  aria-pressed={region === code}
                  title={code ? REGION_OPTIONS.find((r) => r.code === code)?.name : 'All regions'}
                  onClick={() => chooseRegion(code)}
                >
                  {code === 'EG' ? 'EGY' : code || 'All'}
                </button>
              ))}
            </div>

            <button
              type="button"
              className="tb-icon-btn"
              title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
              aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              <Icon className={`fa-solid ${theme === 'dark' ? 'fa-sun' : 'fa-moon'}`} />
            </button>

            <div className="tb-pop-wrap">
              <button
                type="button"
                className="tb-icon-btn"
                aria-label={`Notifications${notifications.length ? ` (${notifications.length})` : ''}`}
                aria-expanded={menu === 'bell'}
                onClick={() => setMenu(menu === 'bell' ? '' : 'bell')}
              >
                <Icon className="fa-solid fa-bell" />
                {notifications.length > 0 && <span className="tb-dot" />}
              </button>
              {menu === 'bell' && (
                <>
                  <div className="tb-pop-scrim" onClick={() => setMenu('')} />
                  <div className="tb-pop tb-pop-wide" role="menu">
                    <div className="tb-pop-label">Notifications · {notifications.length}</div>
                    {notifications.length ? (
                      notifications.slice(0, 12).map((n) => (
                        <button key={n.id} type="button" className="tb-pop-item" role="menuitem" onClick={() => navigate(n.page)}>
                          <span className="tb-pop-ico">
                            <Icon className="fa-solid fa-location-dot" />
                          </span>
                          <span className="tb-pop-text">
                            <b>{n.title}</b>
                            <small>{n.detail}</small>
                          </span>
                        </button>
                      ))
                    ) : (
                      <div className="tb-pop-empty">
                        <Icon className="fa-solid fa-circle-check" />
                        <b>All clear</b>
                        <small>Nothing is waiting on you.</small>
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>

          </div>
        </header>

        <main className="acc-main">
          {children}
        </main>
      </div>

      {paletteOpen && (
        <CommandPalette
          active={active}
          badges={badges}
          onPick={(key) => {
            setPaletteOpen(false);
            navigate(key);
          }}
          onClose={() => setPaletteOpen(false)}
        />
      )}

      {customizing && <NavCustomize hidden={hidden} onChange={setVisible} onShowAll={() => { store(HIDDEN_KEY, '[]'); setHidden(new Set()); }} onClose={() => setCustomizing(false)} />}

      {regionModalOpen && (
        <div className="region-scrim" onClick={() => setRegionModalOpen(false)}>
          <div className="region-modal" onClick={(e) => e.stopPropagation()}>
            <div className="region-modal-icon">
              <Icon className="fa-solid fa-earth-americas" />
            </div>
            <h2>Select Your Region</h2>
            <p>This sets your default region across the app. You can change it anytime from the top bar.</p>
            <div className="region-options">
              {REGION_OPTIONS.map((opt) => (
                <button key={opt.code} className={`region-opt${region === opt.code ? ' sel' : ''}`} onClick={() => chooseRegion(opt.code)}>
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

/** Ctrl/Cmd+K "jump to" — every page, including ones hidden from the sidebar. */
function CommandPalette({
  active,
  badges,
  onPick,
  onClose,
}: {
  active: PageKey;
  badges?: Partial<Record<PageKey, number>>;
  onPick: (key: PageKey) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [hi, setHi] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const results = useMemo(() => {
    const query = q.trim().toLowerCase();
    return query ? ALL_ITEMS.filter((i) => `${i.label} ${i.group}`.toLowerCase().includes(query)) : ALL_ITEMS;
  }, [q]);
  const sel = Math.min(hi, Math.max(results.length - 1, 0));

  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-hi="1"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);

  function onKeyDown(e: ReactKeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHi((sel + 1) % Math.max(results.length, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHi((sel - 1 + results.length) % Math.max(results.length, 1));
    } else if (e.key === 'Enter' && results[sel]) {
      e.preventDefault();
      onPick(results[sel].key);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    }
  }

  return (
    <div className="cp-scrim" onClick={onClose}>
      <div className="cp-box" role="dialog" aria-label="Jump to a page" onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="cp-input">
          <Icon className="fa-solid fa-magnifying-glass" />
          <input
            autoFocus
            placeholder="Jump to a page…"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setHi(0);
            }}
          />
          <kbd>Esc</kbd>
        </div>
        <div className="cp-list" ref={listRef}>
          {results.length ? (
            results.map((r, i) => {
              const badge = badges?.[r.key] || 0;
              return (
                <button
                  key={r.key}
                  type="button"
                  className={`cp-item${i === sel ? ' hi' : ''}`}
                  data-hi={i === sel ? '1' : undefined}
                  onMouseMove={() => setHi(i)}
                  onClick={() => onPick(r.key)}
                >
                  <span className="cp-ico">
                    <Icon className={`fa-solid ${r.icon}`} />
                  </span>
                  <span className="cp-text">
                    <b>{r.label}</b>
                    <small>{r.group}</small>
                  </span>
                  {badge > 0 && <span className="sb-count">{badge}</span>}
                  {r.key === active && <span className="cp-here">You are here</span>}
                </button>
              );
            })
          ) : (
            <div className="cp-empty">No page matches “{q}”.</div>
          )}
        </div>
        <div className="cp-foot">
          <span>
            <kbd>
              <Icon className="fa-solid fa-arrow-up" />
            </kbd>
            <kbd>
              <Icon className="fa-solid fa-arrow-down" />
            </kbd>
            to move
          </span>
          <span>
            <kbd>
              <Icon className="fa-solid fa-arrow-turn-down" />
            </kbd>
            to open
          </span>
        </div>
      </div>
    </div>
  );
}

/** Pick which pages appear in the sidebar. Hidden pages stay reachable from Ctrl/Cmd+K. */
function NavCustomize({
  hidden,
  onChange,
  onShowAll,
  onClose,
}: {
  hidden: Set<PageKey>;
  onChange: (key: PageKey, visible: boolean) => void;
  onShowAll: () => void;
  onClose: () => void;
}) {
  const visibleCount = ALL_ITEMS.filter((i) => !hidden.has(i.key)).length;
  return (
    <div className="region-scrim" onClick={onClose}>
      <div className="region-modal sbc-modal" role="dialog" aria-label="Customize sidebar" onClick={(e) => e.stopPropagation()}>
        <h2>Customize sidebar</h2>
        <p>Choose the pages you want to see. Hidden pages are still in search ({MOD_KEY} K).</p>
        <div className="sbc-groups">
          {NAV_GROUPS.map((g) => (
            <div key={g.title} className="sbc-group">
              <div className="sb-group-label">{g.title}</div>
              {g.items.map((i) => {
                const on = !hidden.has(i.key);
                const last = on && visibleCount === 1;
                return (
                  <label key={i.key} className={`sbc-item${last ? ' disabled' : ''}`}>
                    <input type="checkbox" checked={on} disabled={last} onChange={(e) => onChange(i.key, e.target.checked)} />
                    <Icon className={`fa-solid ${i.icon}`} />
                    <span>{i.label}</span>
                  </label>
                );
              })}
            </div>
          ))}
        </div>
        <div className="sbc-foot">
          <button type="button" className="acc-btn" onClick={onShowAll} disabled={!hidden.size}>
            Show all
          </button>
          <button type="button" className="acc-btn acc-btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
