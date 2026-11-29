import Icon from '../components/Icon';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { getClient } from '@microsoft/power-apps/data';
import { dataSourcesInfo } from '../../.power/schemas/appschemas/dataSourcesInfo';
import { Cr301_accountsService } from '../generated/services/Cr301_accountsService';
import type {
  Cr301_accountsBase,
  Cr301_accountscr301_accounttype,
  Cr301_accountscr301_country,
  Cr301_accountscr603_accountcategory,
} from '../generated/models/Cr301_accountsModel';
import {
  CATEGORY_DIRECT,
  CATEGORY_INSURANCE,
  COLLECTION_ACCOUNTS_FILTER,
  LEGACY_TYPE_DIRECT,
  LEGACY_TYPE_INSURANCE,
} from '../lib/accountCategory';
import { Cr301_accounttypesService } from '../generated/services/Cr301_accounttypesService';
import { Cr301_visitsService } from '../generated/services/Cr301_visitsService';
import { Cr301_agentsService } from '../generated/services/Cr301_agentsService';
import { Cr301_visitscr301_visitstatus, Cr301_visitscr301_visittype } from '../generated/models/Cr301_visitsModel';
import type { Cr301_visitscfm_tagename } from '../generated/models/Cr301_visitsModel';
import { operationErrorMessage } from '../lib/errors';
import { fetchAll } from '../lib/dataverse';
import { visitStatusClass } from '../lib/visitStatus';
import { escapeForCsv, downloadCsv } from '../lib/csvExport';
import type { Region } from '../lib/useRegion';
import { fetchAccountTargetSum, fetchVisitPlanTargetSum } from '../lib/targetComparison';
import TargetFlagCard from '../components/TargetFlagCard';
import StakeholdersDrawer from '../components/StakeholdersDrawer';
import { fetchStakeholdersByAccount, initials, type Stakeholder } from '../lib/stakeholders';
import { useCurrentUser } from '../lib/useCurrentUser';
import { fetchMyAdminStatus, type MyAdminStatus } from '../lib/collectionRoles';
import {
  type EffectiveLocation,
  type LocationRequest,
  REQUEST_APPROVED,
  REQUEST_PENDING,
  REQUEST_REJECTED,
  REQUEST_TYPE_CHANGE,
  approveLocationRequest,
  effectiveLocationOf,
  fetchLocationRequests,
  fmtCoords,
  fmtDistance,
  mapsUrl,
  pendingByAccount,
  readCurrentPosition,
  rejectLocationRequest,
  submitLocationRequest,
} from '../lib/accountLocation';
import { CHECKIN_MAX_ACCURACY_M, distanceMeters } from '../lib/checkInRules';
import { AccuracyMeter, NavigateLink } from '../components/CheckInSection';
import './Accounts.css';

const NO_STAKEHOLDERS: Stakeholder[] = [];
/** How many avatars the Stakeholders cell shows before collapsing the rest into "+N". */
const AVATAR_LIMIT = 3;

/** cr603_accountcategory — the Account form only offers these two. */
const ACCOUNT_CATEGORY_OPTIONS: { value: Cr301_accountscr603_accountcategory; label: string }[] = [
  { value: CATEGORY_INSURANCE, label: 'Insurance' },
  { value: CATEGORY_DIRECT, label: 'Direct' },
];

/** cr301_accounttype's global option set, minus Insurance/Direct (those now live on
 * Account Category). Labels are the option set's own display names. */
const ACCOUNT_TYPE_OPTIONS: { value: Cr301_accountscr301_accounttype; label: string }[] = [
  { value: 983080000, label: 'Community' },
  { value: 983080001, label: 'Medical' },
  { value: 989230001, label: 'Academy' },
  { value: 989230002, label: 'Africa' },
  { value: 989230003, label: 'Investment' },
  { value: 989230004, label: 'Finance' },
  { value: 989230005, label: 'AHC' },
  { value: 989230006, label: 'Home Care' },
  { value: 989230007, label: 'VD' },
  { value: 989230008, label: 'Ventures' },
  { value: 124700001, label: 'Community Cash Card' },
  { value: 124700002, label: 'Community Cash Account' },
  { value: 124700003, label: 'Egypt Medical Tourism' },
  { value: 124700004, label: 'Medical Tourism' },
  { value: 124700005, label: 'Corporate Sales Check-up' },
  { value: 124700006, label: 'Community Cash Offers' },
  { value: 124700007, label: 'Cash deals' },
  { value: 124700008, label: 'Cash' },
  { value: 124700009, label: 'Home Care Cash' },
  { value: 124700010, label: 'Credit' },
  { value: 124700011, label: 'Cash Account' },
  { value: 124700012, label: 'Other' },
  { value: 124700013, label: 'KSA · District BD' },
  { value: 983080003, label: 'Industry' },
  { value: 983080004, label: 'Managerial' },
];

function isLegacyCategoryType(v: number | null | undefined): boolean {
  return v === LEGACY_TYPE_INSURANCE || v === LEGACY_TYPE_DIRECT;
}

const REGION_EGYPT: Cr301_accountscr301_country = 983080000;
const REGION_KSA: Cr301_accountscr301_country = 983080001;
/** The business only operates Egypt / KSA accounts — cr301_country carries more
 * legacy picklist values, but the Account form and column only ever show these two. */
const REGION_OPTIONS: { value: Cr301_accountscr301_country; label: string }[] = [
  { value: REGION_EGYPT, label: 'Egypt' },
  { value: REGION_KSA, label: 'KSA' },
];

/** cr301_visits' cfm_tagename ("Tag Name") picklist also carries AR/AP/Mediation Request/Cash
 * Flow/Not Discharge values shared with other modules — the per-account expanded visit list on
 * this Collection app only ever shows the "Collection" tagged ones. */
const VISIT_TAG_COLLECTION: Cr301_visitscfm_tagename = 766340000;

/**
 * Classification is the _cr301_accountclassification_value LOOKUP → cr301_accounttype
 * (logical name; entity set "cr301_accounttypes"). Id field cr301_accounttypeid,
 * label field cr301_newcolumn (holds A/B/C).
 */
const CLASS_LOOKUP_TABLE = 'cr301_accounttypes';
const CLASS_VALUE_FIELD = '_cr301_accountclassification_value';
const CLASS_NAV = 'cr301_AccountClassification';
const ACCOUNTS_TABLE = 'cr301_accounts';

interface RawAccountType {
  cr301_accounttypeid: string;
  cr301_newcolumn?: string;
}

interface ClassOption {
  id: string;
  label: string;
}

interface AccountRow {
  id: string;
  name: string;
  code: string;
  clsId: string;
  cls: string;
  /** cr301_accounttype; null when unset or still a legacy Insurance/Direct value. */
  type: number | null;
  typeName: string;
  category: number;
  categoryName: string;
  region: number | null;
  regionName: string;
  target: number;
  actual: number;
  /** Approved ("effective") location used for Check In. */
  location: EffectiveLocation | null;
}

type LocationFilter = '' | 'approved' | 'required' | 'pending';

function fmtDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

function parseCoord(raw: string, max: number): number | null {
  const v = Number(raw.trim());
  return raw.trim() !== '' && Number.isFinite(v) && Math.abs(v) <= max ? v : null;
}

interface AccountVisitRow {
  id: string;
  refId: string;
  agentName: string;
  date: string;
  statusLabel: string;
  typeLabel: string;
  notes: string;
}

/** yyyy-mm-dd bounds of the current calendar month, for the visits date-range filter's default. */
function currentMonthRange(): { from: string; to: string } {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
  const fmt = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return { from: fmt(first), to: fmt(last) };
}

function fmtDate(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * The generated model advertises "cr301_accounttypename" / "cr301_accountclassificationname"
 * as if selectable, but Dataverse rejects them. The display text lives on the base
 * attribute's own `@OData.Community.Display.V1.FormattedValue` annotation — read it directly.
 */
function formattedValue(record: unknown, attribute: string): string {
  const raw = (record as Record<string, unknown>)[`${attribute}@OData.Community.Display.V1.FormattedValue`];
  return typeof raw === 'string' ? raw : '';
}

function classBadgeClass(cls: string): string {
  if (cls === 'A') return 'acc-cls-A';
  if (cls === 'B') return 'acc-cls-B';
  if (cls === 'C') return 'acc-cls-C';
  return 'acc-cls-none';
}

/** Actual >= Target is "ok", within reach (50%+) is "warn", otherwise "bad". */
function achievementTier(pct: number, target: number): 'ok' | 'warn' | 'bad' | 'none' {
  if (target <= 0) return 'none';
  if (pct >= 100) return 'ok';
  if (pct >= 50) return 'warn';
  return 'bad';
}

/** Target Visit is capped at 5 digits (max 99999) — strip anything past that as it's typed. */
function clampTargetInput(raw: string): string {
  return raw.slice(0, 5);
}

interface AccountsPageProps {
  region: Region | null;
}

export default function AccountsPage({ region }: AccountsPageProps) {
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [classes, setClasses] = useState<ClassOption[]>([]);
  const [classesLoadFailed, setClassesLoadFailed] = useState(false);
  const [agentNames, setAgentNames] = useState<Map<string, string>>(new Map());

  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [visitsByAccount, setVisitsByAccount] = useState<Record<string, AccountVisitRow[] | 'loading' | 'error'>>({});

  const [query, setQuery] = useState('');
  const [clsFilter, setClsFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [visitDateFrom, setVisitDateFrom] = useState(() => currentMonthRange().from);
  const [visitDateTo, setVisitDateTo] = useState(() => currentMonthRange().to);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [formName, setFormName] = useState('');
  const [formCode, setFormCode] = useState('');
  const [formClsId, setFormClsId] = useState('');
  const [formAccountType, setFormAccountType] = useState('');
  const [formCategory, setFormCategory] = useState(String(CATEGORY_INSURANCE));
  const [formRegion, setFormRegion] = useState(String(REGION_KSA));
  const [formTarget, setFormTarget] = useState('2');
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDrawerOpen, setBulkDrawerOpen] = useState(false);
  const [bulkTarget, setBulkTarget] = useState('');
  const [bulkError, setBulkError] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);

  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [stakeholdersByAccount, setStakeholdersByAccount] = useState<Map<string, Stakeholder[]>>(new Map());
  const [stakeholdersState, setStakeholdersState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [stakeholdersError, setStakeholdersError] = useState('');
  const [shFilter, setShFilter] = useState<'' | 'with' | 'missing'>('');
  const [shAccountId, setShAccountId] = useState<string | null>(null);
  const [shAddMode, setShAddMode] = useState(false);

  // Location approval — only a Collection Supervisor / Admin role holder reviews or
  // submits here, and never their own request (agents propose from Check In).
  const userCtx = useCurrentUser();
  // Collection - Admin / System Administrator review any request, even their own.
  const [adminStatus, setAdminStatus] = useState<MyAdminStatus>({ systemUserId: '', isAdmin: false });
  const isAdmin = adminStatus.isAdmin;
  const isSupervisor = isAdmin || (!!userCtx.user && userCtx.user.visibleEmployeeIds === null);
  const mySystemUserId = userCtx.user?.systemUserId || adminStatus.systemUserId;
  const [locationRequests, setLocationRequests] = useState<LocationRequest[]>([]);
  const [locFilter, setLocFilter] = useState<LocationFilter>('');
  const [locAccountId, setLocAccountId] = useState<string | null>(null);
  const [locLat, setLocLat] = useState('');
  const [locLng, setLocLng] = useState('');
  const [locAccuracy, setLocAccuracy] = useState<number | null>(null);
  const [locReading, setLocReading] = useState(false);
  const [locRejecting, setLocRejecting] = useState(false);
  const [locRejectReason, setLocRejectReason] = useState('');
  const [locBusy, setLocBusy] = useState(false);
  const [locError, setLocError] = useState('');

  const [flagLoading, setFlagLoading] = useState(true);
  const [flagAccountTarget, setFlagAccountTarget] = useState<number | null>(null);
  const [flagVisitPlanTarget, setFlagVisitPlanTarget] = useState<number | null>(null);

  function showToast(msg: string, durationMs = 2200) {
    setToastMsg(msg);
    setToastOn(true);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastOn(false), durationMs);
  }

  async function loadClasses() {
    try {
      const result = await Cr301_accounttypesService.getAll({
        select: ['cr301_accounttypeid', 'cr301_newcolumn'],
      });
      if (!result.success) {
        throw new Error(operationErrorMessage(result.error, 'Could not load classifications.'));
      }
      // cr301_accounttypes is meant to hold exactly the A/B/C classifications, but
      // in practice carries extra stray/blank/duplicate rows — keep only a single
      // record per each of A, B and C so the picker never shows more than those 3.
      const seen = new Set<string>();
      const rows: ClassOption[] = ((result.data || []) as unknown as RawAccountType[])
        .map((c) => ({ id: c.cr301_accounttypeid, label: (c.cr301_newcolumn || '').trim() }))
        .filter((c) => c.id && /^[ABC]$/i.test(c.label))
        .map((c) => ({ ...c, label: c.label.toUpperCase() }))
        .filter((c) => (seen.has(c.label) ? false : (seen.add(c.label), true)))
        .sort((a, b) => a.label.localeCompare(b.label));
      setClasses(rows);
      setClassesLoadFailed(false);
    } catch {
      setClasses([]);
      setClassesLoadFailed(true);
    }
  }

  async function loadAgents() {
    try {
      const result = await Cr301_agentsService.getAll({ select: ['cr301_agentid', 'cr301_newcolumn'] });
      if (!result.success) return;
      setAgentNames(new Map((result.data || []).map((a) => [a.cr301_agentid, a.cr301_newcolumn || '(agent)'])));
    } catch {
      /* agent names are a display nicety — a failure here shouldn't block the page */
    }
  }

  /** Returns the load error message, or '' on success. */
  async function loadStakeholders(): Promise<string> {
    try {
      setStakeholdersByAccount(await fetchStakeholdersByAccount());
      setStakeholdersState('ready');
      setStakeholdersError('');
      return '';
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setStakeholdersError(msg);
      setStakeholdersState('error');
      return msg;
    }
  }

  async function loadLocationRequests() {
    try {
      setLocationRequests(await fetchLocationRequests());
    } catch {
      setLocationRequests([]);
    }
  }

  function openLocation(accountId: string) {
    setDrawerOpen(false);
    setBulkDrawerOpen(false);
    setShAccountId(null);
    setLocLat('');
    setLocLng('');
    setLocAccuracy(null);
    setLocRejecting(false);
    setLocRejectReason('');
    setLocError('');
    setLocAccountId(accountId);
  }

  async function fillMyLocation() {
    setLocReading(true);
    setLocError('');
    try {
      const gps = await readCurrentPosition();
      setLocLat(gps.lat.toFixed(6));
      setLocLng(gps.lng.toFixed(6));
      setLocAccuracy(gps.accuracy);
    } catch (e) {
      setLocError(e instanceof Error ? e.message : String(e));
    } finally {
      setLocReading(false);
    }
  }

  /** Runs one location action, then reloads requests + accounts so every column reflects it. */
  async function runLocationAction(action: () => Promise<string>) {
    setLocBusy(true);
    setLocError('');
    try {
      const message = await action();
      setLocRejecting(false);
      setLocRejectReason('');
      setLocLat('');
      setLocLng('');
      setLocAccuracy(null);
      showToast(message, 3500);
      await Promise.all([loadLocationRequests(), load()]);
    } catch (e) {
      setLocError(e instanceof Error ? e.message : String(e));
    } finally {
      setLocBusy(false);
    }
  }

  function submitLocation(account: AccountRow) {
    const lat = parseCoord(locLat, 90);
    const lng = parseCoord(locLng, 180);
    if (lat == null || lng == null) {
      setLocError('Enter a valid latitude (−90 to 90) and longitude (−180 to 180), or use your current location.');
      return;
    }
    if (locAccuracy != null && locAccuracy > CHECKIN_MAX_ACCURACY_M) {
      setLocError(`Your current location is too rough to register (±${locAccuracy} m — needs ±${CHECKIN_MAX_ACCURACY_M} m or better). Turn on GPS and read again, or type the coordinates from a map.`);
      return;
    }
    runLocationAction(async () => {
      await submitLocationRequest({ accountId: account.id, lat, lng, accuracy: locAccuracy, isChange: !!account.location });
      return `Location submitted for approval — ${account.name}`;
    });
  }

  function openStakeholders(accountId: string) {
    setDrawerOpen(false);
    setBulkDrawerOpen(false);
    setLocAccountId(null);
    setShAddMode(!(stakeholdersByAccount.get(accountId)?.length));
    setShAccountId(accountId);
  }

  async function handleStakeholdersChanged(message: string) {
    const err = await loadStakeholders();
    showToast(err ? `${message}, but the list could not reload: ${err}` : message);
  }

  async function loadVisitsFor(accountId: string) {
    setVisitsByAccount((prev) => ({ ...prev, [accountId]: 'loading' }));
    try {
      const result = await Cr301_visitsService.getAll({
        select: [
          'cr301_visitid',
          'cr301_newcolumn',
          'cr301_visitdate',
          'cr301_visitstatus',
          'cr301_visittype',
          'cr301_notes',
          '_cr301_agent_value',
        ],
        filter: `_cr301_account_value eq ${accountId} and cfm_tagename eq ${VISIT_TAG_COLLECTION}`,
        orderBy: ['cr301_visitdate desc'],
      });
      if (!result.success) throw new Error(operationErrorMessage(result.error, 'Could not load visits.'));
      const rows: AccountVisitRow[] = (result.data || []).map((v) => ({
        id: v.cr301_visitid,
        refId: v.cr301_newcolumn || '—',
        agentName: agentNames.get(v._cr301_agent_value || '') || '—',
        date: v.cr301_visitdate || '',
        statusLabel: v.cr301_visitstatus != null ? Cr301_visitscr301_visitstatus[v.cr301_visitstatus] : '—',
        typeLabel: v.cr301_visittype != null ? Cr301_visitscr301_visittype[v.cr301_visittype] : '—',
        notes: v.cr301_notes || '',
      }));
      setVisitsByAccount((prev) => ({ ...prev, [accountId]: rows }));
    } catch {
      setVisitsByAccount((prev) => ({ ...prev, [accountId]: 'error' }));
    }
  }

  function toggleExpand(accountId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(accountId)) next.delete(accountId);
      else next.add(accountId);
      return next;
    });
    if (!visitsByAccount[accountId]) loadVisitsFor(accountId);
  }

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      // Both lists are paged through fetchAll — a single page silently dropped
      // accounts (and their visit counts) once the data grew.
      const [accountRows, visitRows] = await Promise.all([
        fetchAll((skipToken) => Cr301_accountsService.getAll({
          select: [
            'cr301_accountid',
            'cr301_acccountname',
            'cr301_accountcode',
            'cr301_accounttype',
            'cr603_accountcategory',
            'cr301_country',
            'cfm_visittargetcollection',
            '_cr301_accountclassification_value',
            'cr18c_latitude',
            'cr18c_longitude',
            'cfm_locationversion',
          ],
          filter: COLLECTION_ACCOUNTS_FILTER,
          orderBy: ['createdon desc'],
          maxPageSize: 5000,
          skipToken,
        }), 'Could not load accounts.'),
        fetchAll((skipToken) => Cr301_visitsService.getAll({
          select: ['cr301_visitid', '_cr301_account_value'],
          maxPageSize: 5000,
          skipToken,
        }), 'Could not load visits.').catch(() => []),
      ]);
      // Actual visits = count of ALL of this account's visit records, regardless
      // of status (Open/Completed/Cancelled) — the account's own
      // cr301_monthactualvisits rollup only covers the current month and
      // refreshes on Dataverse's own schedule, so it isn't a live number.
      const actualByAccount = new Map<string, number>();
      visitRows.forEach((v) => {
        const accId = v._cr301_account_value;
        if (!accId) return;
        actualByAccount.set(accId, (actualByAccount.get(accId) || 0) + 1);
      });
      const rows: AccountRow[] = accountRows.map((r) => {
        // Older accounts may still carry Insurance/Direct on cr301_accounttype —
        // treat that as the type not chosen yet.
        const rawType = r.cr301_accounttype ?? null;
        const legacy = isLegacyCategoryType(rawType);
        const category = r.cr603_accountcategory ?? CATEGORY_INSURANCE;
        return {
          id: r.cr301_accountid,
          name: r.cr301_acccountname || '—',
          code: r.cr301_accountcode || '—',
          clsId: r._cr301_accountclassification_value || '',
          cls: formattedValue(r, '_cr301_accountclassification_value').trim().toUpperCase().charAt(0),
          type: legacy ? null : rawType,
          typeName: legacy ? '' : formattedValue(r, 'cr301_accounttype').trim(),
          category,
          categoryName: ACCOUNT_CATEGORY_OPTIONS.find((c) => c.value === category)?.label || '',
          region: r.cr301_country ?? null,
          regionName: formattedValue(r, 'cr301_country').trim(),
          target: r.cfm_visittargetcollection ?? 0,
          actual: actualByAccount.get(r.cr301_accountid) || 0,
          location: effectiveLocationOf(r),
        };
      });
      setAccounts(rows);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    // Independent loads: a classification-load failure never blocks the grid.
    loadClasses();
    loadAgents();
    loadStakeholders();
    loadLocationRequests();
    fetchMyAdminStatus()
      .then(setAdminStatus)
      .catch(() => {});
    load();
  }, []);

  useEffect(() => {
    let cancelled = false;
    setFlagLoading(true);
    Promise.all([fetchAccountTargetSum(region), fetchVisitPlanTargetSum(region)])
      .then(([accountSum, planSum]) => {
        if (cancelled) return;
        setFlagAccountTarget(accountSum);
        setFlagVisitPlanTarget(planSum);
      })
      .catch(() => {
        if (cancelled) return;
        setFlagAccountTarget(null);
        setFlagVisitPlanTarget(null);
      })
      .finally(() => {
        if (!cancelled) setFlagLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [region]);

  // Explicit match only — an account with no cr301_country set (or some other
  // legacy value) shows under neither Egypt nor KSA, only under "All". Unlike
  // most of the rest of the app, "not KSA" no longer counts as Egypt here.
  const regionRows = useMemo(() => {
    if (!region) return accounts;
    return accounts.filter((a) => (region === 'KSA' ? a.region === REGION_KSA : a.region === REGION_EGYPT));
  }, [accounts, region]);

  const pendingRequests = useMemo(() => pendingByAccount(locationRequests), [locationRequests]);
  const latestRequestByAccount = useMemo(() => {
    const map = new Map<string, LocationRequest>();
    locationRequests.forEach((r) => {
      if (r.accountId && !map.has(r.accountId)) map.set(r.accountId, r);
    });
    return map;
  }, [locationRequests]);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    return regionRows.filter((a) => {
      if (q && !`${a.name} ${a.code}`.toLowerCase().includes(q)) return false;
      if (clsFilter && a.cls !== clsFilter) return false;
      if (typeFilter && String(a.type) !== typeFilter) return false;
      if (categoryFilter && String(a.category) !== categoryFilter) return false;
      if (shFilter) {
        const has = (stakeholdersByAccount.get(a.id)?.length || 0) > 0;
        if (shFilter === 'with' ? !has : has) return false;
      }
      if (locFilter === 'approved' && !a.location) return false;
      if (locFilter === 'required' && a.location) return false;
      if (locFilter === 'pending' && !pendingRequests.has(a.id)) return false;
      return true;
    });
  }, [regionRows, query, clsFilter, typeFilter, categoryFilter, shFilter, stakeholdersByAccount, locFilter, pendingRequests]);

  useEffect(() => {
    setPage(1);
  }, [query, clsFilter, typeFilter, categoryFilter, shFilter, locFilter, region]);

  // Coverage is measured over the region's accounts (not the stakeholder filter's
  // own result), so clicking the KPI to filter doesn't change the number it shows.
  const missingStakeholders = useMemo(
    () => regionRows.filter((a) => !(stakeholdersByAccount.get(a.id)?.length)).length,
    [regionRows, stakeholdersByAccount]
  );

  const shAccount = shAccountId ? accounts.find((a) => a.id === shAccountId) || null : null;
  const locAccount = locAccountId ? accounts.find((a) => a.id === locAccountId) || null : null;
  const locPending = locAccountId ? pendingRequests.get(locAccountId) || null : null;
  const locHistory = useMemo(
    () => (locAccountId ? locationRequests.filter((r) => r.accountId === locAccountId) : []),
    [locationRequests, locAccountId]
  );
  const locLastApproved = locHistory.find((r) => r.status === REQUEST_APPROVED) || null;
  const locIsOwnRequest = !isAdmin && !!locPending && !!mySystemUserId && locPending.createdById.toLowerCase() === mySystemUserId.toLowerCase();

  const totalPages = Math.max(1, Math.ceil(view.length / pageSize));
  const clampedPage = Math.min(page, totalPages);
  const pageRows = view.slice((clampedPage - 1) * pageSize, (clampedPage - 1) * pageSize + pageSize);

  const kpis = useMemo(() => {
    let targetSum = 0;
    let actualSum = 0;
    view.forEach((a) => {
      targetSum += a.target;
      actualSum += a.actual;
    });
    return { total: view.length, targetSum, actualSum };
  }, [view]);

  const allViewSelected = view.length > 0 && view.every((a) => selectedIds.has(a.id));

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAllView() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allViewSelected) {
        view.forEach((a) => next.delete(a.id));
      } else {
        view.forEach((a) => next.add(a.id));
      }
      return next;
    });
  }

  function clearSelection() {
    setSelectedIds(new Set());
  }

  function openBulkDrawer() {
    setBulkError('');
    setBulkTarget('');
    setDrawerOpen(false);
    setShAccountId(null);
    setLocAccountId(null);
    setBulkDrawerOpen(true);
  }

  function closeBulkDrawer() {
    setBulkDrawerOpen(false);
  }

  async function handleBulkSave() {
    const value = parseInt(bulkTarget, 10);
    if (bulkTarget.trim() === '' || Number.isNaN(value) || value < 0) {
      setBulkError('Enter a Target Visit number of 0 or more.');
      return;
    }
    setBulkSaving(true);
    setBulkError('');
    try {
      const ids = Array.from(selectedIds);
      const results = await Promise.all(
        ids.map((id) =>
          Cr301_accountsService.update(id, { cfm_visittargetcollection: value })
        )
      );
      const rejectedByApi = results.filter((r) => !r.success).length;
      const accepted = ids.length - rejectedByApi;

      // A 200/204 is not proof the value stuck (Field Security / plugin can silently
      // discard one attribute). Re-read the real server value before reporting success.
      let confirmedCount = accepted;
      let verifyFailed = false;
      if (accepted > 0) {
        try {
          const guidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
          const idList = ids.filter((id) => guidPattern.test(id)).join(',');
          const verify = await Cr301_accountsService.getAll({
            select: ['cr301_accountid', 'cfm_visittargetcollection'],
            filter: `Microsoft.Dynamics.CRM.In(PropertyName='cr301_accountid',PropertyValues=[${idList}])`,
          });
          if (verify.success) {
            confirmedCount = (verify.data || []).filter((r) => r.cfm_visittargetcollection === value).length;
          } else {
            verifyFailed = true;
          }
        } catch {
          verifyFailed = true;
        }
      }

      setBulkDrawerOpen(false);
      setSelectedIds(new Set());

      const silentlyRejected = accepted - confirmedCount;
      if (verifyFailed) {
        showToast(
          rejectedByApi === 0
            ? `Target Visit sent for ${accepted} account${accepted !== 1 ? 's' : ''} (could not verify)`
            : `${accepted} sent, ${rejectedByApi} failed (could not verify)`
        );
      } else if (silentlyRejected > 0) {
        showToast(
          `${confirmedCount} actually updated, ${silentlyRejected} rejected by the server` +
            (rejectedByApi > 0 ? `, ${rejectedByApi} failed` : '') +
            ' — check Field Security / a plugin on cfm_visittargetcollection',
          5000
        );
      } else {
        showToast(
          rejectedByApi === 0
            ? `Target Visit updated for ${confirmedCount} account${confirmedCount !== 1 ? 's' : ''}`
            : `${confirmedCount} updated, ${rejectedByApi} failed`
        );
      }
      await load();
    } catch (e) {
      setBulkError(e instanceof Error ? e.message : String(e));
    } finally {
      setBulkSaving(false);
    }
  }

  function openDrawer(row?: AccountRow) {
    setFormError('');
    setBulkDrawerOpen(false);
    setShAccountId(null);
    setLocAccountId(null);
    if (row) {
      setEditId(row.id);
      setFormName(row.name === '—' ? '' : row.name);
      setFormCode(row.code === '—' ? '' : row.code);
      setFormClsId(row.clsId || '');
      setFormAccountType(row.type != null ? String(row.type) : '');
      setFormCategory(String(row.category));
      setFormRegion(String(row.region || REGION_KSA));
      setFormTarget(String(row.target || 0));
    } else {
      setEditId(null);
      setFormName('');
      setFormCode('');
      setFormClsId('');
      setFormAccountType('');
      setFormCategory(String(CATEGORY_INSURANCE));
      setFormRegion(String(region === 'EG' ? REGION_EGYPT : REGION_KSA));
      setFormTarget('2');
    }
    setDrawerOpen(true);
  }

  function closeDrawer() {
    setDrawerOpen(false);
  }

  /**
   * Bind the classification lookup via the generic Dataverse client using the
   * nav-property @odata.bind form. The generated service's typed update silently
   * dropped the whole PATCH when a bind key was mixed into its payload, so the
   * lookup is set separately through the raw client, which honors @odata.bind.
   * Returns true on success.
   */
  async function setClassificationViaClient(id: string, classId: string | null): Promise<boolean> {
    try {
      const client = getClient(dataSourcesInfo);
      const body: Record<string, unknown> = {};
      if (classId) {
        body[`${CLASS_NAV}@odata.bind`] = `/${CLASS_LOOKUP_TABLE}(${classId})`;
      } else {
        // Disassociate: set the single-valued nav property to null.
        body[`${CLASS_NAV}@odata.bind`] = null;
      }
      const res = await client.updateRecordAsync(ACCOUNTS_TABLE, id, body);
      return !!res.success;
    } catch {
      return false;
    }
  }

  /** Re-read one account's classification value to confirm a write actually persisted. */
  async function readClassification(id: string): Promise<string> {
    try {
      const res = await Cr301_accountsService.get(id, { select: [CLASS_VALUE_FIELD] });
      if (res.success && res.data) {
        return ((res.data as unknown as Record<string, unknown>)[CLASS_VALUE_FIELD] as string) || '';
      }
    } catch {
      /* ignore */
    }
    return '';
  }

  async function handleSave() {
    const name = formName.trim();
    const code = formCode.trim();
    if (!name) {
      setFormError('Account Name is required.');
      return;
    }
    if (!code) {
      setFormError('Account Code is required.');
      return;
    }
    if (!formAccountType) {
      setFormError('Account Type is required.');
      return;
    }
    if (!formCategory) {
      setFormError('Account Category is required.');
      return;
    }
    const target = parseInt(formTarget, 10);
    if (!Number.isFinite(target) || target < 0) {
      setFormError('Account Target Visit must be 0 or more.');
      return;
    }
    setSaving(true);
    setFormError('');
    try {
      // 1) Write the plain (non-lookup) fields through the generated service.
      //    cr301_monthactualvisits is never written — it's auto-counted from the Visits Log.
      const body: Partial<Omit<Cr301_accountsBase, 'cr301_accountid'>> = {
        cr301_acccountname: name,
        cr301_accountcode: code,
        cr301_accounttype: parseInt(formAccountType, 10) as Cr301_accountscr301_accounttype,
        cr603_accountcategory: (parseInt(formCategory, 10) || CATEGORY_INSURANCE) as Cr301_accountscr603_accountcategory,
        cr301_country: (parseInt(formRegion, 10) || REGION_KSA) as Cr301_accountscr301_country,
        cfm_visittargetcollection: target,
      } as Partial<Omit<Cr301_accountsBase, 'cr301_accountid'>>;

      let recordId = editId;
      let result;
      if (editId) {
        result = await Cr301_accountsService.update(editId, body);
      } else {
        result = await Cr301_accountsService.create(body as unknown as Omit<Cr301_accountsBase, 'cr301_accountid'>);
      }
      if (!result.success) {
        throw new Error(operationErrorMessage(result.error, 'Save failed.'));
      }
      if (!recordId) {
        recordId = ((result.data as unknown as Record<string, unknown>)?.cr301_accountid as string) || null;
      }

      // 2) The lookup can't be written through the typed service — Dataverse rejects
      //    a direct write to the read-only "_value" field (and rejects the whole
      //    request, not just that field). Set it via the raw client's @odata.bind
      //    form instead, then verify it actually persisted.
      if (recordId) {
        const desired = formClsId || '';
        const ok = await setClassificationViaClient(recordId, formClsId || null);
        const stored = ok ? await readClassification(recordId) : '';
        if (stored !== desired) {
          // Save the record but be honest that the lookup didn't take.
          setDrawerOpen(false);
          showToast(
            editId
              ? 'Account saved, but Classification could not be set — check field permissions / a plugin'
              : 'Account created, but Classification could not be set — check field permissions / a plugin',
            5000
          );
          await load();
          return;
        }
      }

      setDrawerOpen(false);
      showToast(editId ? 'Account updated' : 'Account created');
      await load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  function exportCsv() {
    const header = ['Account Name', 'Account Code', 'Classification', 'Category', 'Type', 'Region', 'Location', 'Location Request', 'Stakeholders', 'Target Visit', 'Actual Visits'];
    const rows = view.map((a) => [
      a.name,
      a.code === '—' ? '0' : a.code,
      a.cls,
      a.categoryName,
      a.typeName || '—',
      a.regionName || '—',
      a.location ? `${a.location.lat}, ${a.location.lng} (v${a.location.version})` : 'Registration required',
      pendingRequests.has(a.id) ? 'Pending approval' : '',
      (stakeholdersByAccount.get(a.id) || NO_STAKEHOLDERS).map((s) => s.name).join('; '),
      a.target,
      a.actual,
    ]);
    downloadCsv('accounts.csv', [header, ...rows].map((r) => r.map(escapeForCsv).join(',')));
  }

  function pagerButtons() {
    const pages: (number | 'ellipsis')[] = [];
    for (let p = 1; p <= totalPages; p++) {
      if (p === 1 || p === totalPages || Math.abs(p - clampedPage) <= 1) {
        pages.push(p);
      } else if (Math.abs(p - clampedPage) === 2) {
        pages.push('ellipsis');
      }
    }
    return pages;
  }

  return (
    <>
      <div className="acc-wrap">
        <div className="acc-head">
          <div>
            <h1 className="acc-title">Accounts</h1>
            <div className="acc-sub">Insurance &amp; Direct account master — classification, type and visit coverage</div>
          </div>
          <div className="acc-actions">
            <button className="acc-btn" onClick={exportCsv}>
              <Icon className="fa-solid fa-download" /> Export
            </button>
            <button className="acc-btn acc-btn-primary" onClick={() => openDrawer()}>
              <Icon className="fa-solid fa-plus" /> Add Account
            </button>
          </div>
        </div>

        <TargetFlagCard loading={flagLoading} accountTarget={flagAccountTarget} visitPlanTarget={flagVisitPlanTarget} />

        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-gold">
                <Icon className="fa-solid fa-building-shield" />
              </span>
              <span className="kpi-label">Total accounts</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.total}</div>
            <div className="kpi-context">&nbsp;</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-gold">
                <Icon className="fa-solid fa-bullseye" />
              </span>
              <span className="kpi-label">Target visits</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.targetSum}</div>
            <div className="kpi-context">&nbsp;</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-gold">
                <Icon className="fa-solid fa-chart-simple" />
              </span>
              <span className="kpi-label">Actual visits</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.actualSum}</div>
            <div className="kpi-context">
              {loading ? <>&nbsp;</> : `${kpis.targetSum > 0 ? Math.round((kpis.actualSum / kpis.targetSum) * 100) : 0}% of target`}
            </div>
          </div>
          <div
            className={`kpi-card kpi-clickable${!loading && stakeholdersState === 'ready' && missingStakeholders > 0 ? ' kpi-warn' : ''}${shFilter === 'missing' ? ' sh-kpi-active' : ''}`}
            role="button"
            tabIndex={0}
            title={shFilter === 'missing' ? 'Show all accounts' : 'Show only accounts with no stakeholders'}
            onClick={() => setShFilter((f) => (f === 'missing' ? '' : 'missing'))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setShFilter((f) => (f === 'missing' ? '' : 'missing'));
              }
            }}
          >
            <div className="kpi-top">
              <span className={`kpi-icon ${missingStakeholders > 0 ? 'kpi-icon-warn' : 'kpi-icon-ok'}`}>
                <Icon className="fa-solid fa-address-book" />
              </span>
              <span className="kpi-label">Missing stakeholders</span>
            </div>
            <div className="kpi-value">{loading || stakeholdersState === 'loading' ? '—' : stakeholdersState === 'error' ? '!' : missingStakeholders}</div>
            <div className="kpi-context">
              {loading || stakeholdersState === 'loading'
                ? ' '
                : stakeholdersState === 'error'
                  ? `Could not load stakeholders: ${stakeholdersError}`
                  : shFilter === 'missing'
                    ? 'Filtered — click to clear'
                    : `${regionRows.length - missingStakeholders} of ${regionRows.length} accounts covered`}
            </div>
          </div>
        </div>

        {selectedIds.size > 0 && (
          <div className="acc-bulkbar">
            <span>
              <strong>{selectedIds.size}</strong> account{selectedIds.size !== 1 ? 's' : ''} selected
            </span>
            <div className="acc-bulkbar-actions">
              <button className="acc-btn" onClick={clearSelection}>
                Clear
              </button>
              <button className="acc-btn acc-btn-primary" onClick={openBulkDrawer}>
                <Icon className="fa-solid fa-bullseye" /> Bulk Update Target
              </button>
            </div>
          </div>
        )}

        <div className="tbl-shell">
          <div className="tbl-hdr">
            <div className="acc-search">
              <Icon className="fa-solid fa-magnifying-glass" />
              <input placeholder="Search name or code…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <select className="acc-f" value={clsFilter} onChange={(e) => setClsFilter(e.target.value)}>
              <option value="">All Classifications</option>
              <option value="A">Class A</option>
              <option value="B">Class B</option>
              <option value="C">Class C</option>
            </select>
            <select className="acc-f" value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
              <option value="">All Categories</option>
              {ACCOUNT_CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            <select className="acc-f" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
              <option value="">All Types</option>
              {ACCOUNT_TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            <select className="acc-f" value={shFilter} onChange={(e) => setShFilter(e.target.value as '' | 'with' | 'missing')}>
              <option value="">All Stakeholders</option>
              <option value="with">With stakeholders</option>
              <option value="missing">Missing stakeholders</option>
            </select>
            <select className="acc-f" value={locFilter} onChange={(e) => setLocFilter(e.target.value as LocationFilter)}>
              <option value="">All Locations</option>
              <option value="approved">Location approved</option>
              <option value="required">Registration required</option>
              <option value="pending">Pending approval{pendingRequests.size ? ` (${pendingRequests.size})` : ''}</option>
            </select>
            <div className="acc-date-range">
              <input
                type="date"
                className="acc-f"
                value={visitDateFrom}
                onChange={(e) => setVisitDateFrom(e.target.value)}
                title="Visit date from (filters the visits panel per account)"
              />
              <span>–</span>
              <input
                type="date"
                className="acc-f"
                value={visitDateTo}
                onChange={(e) => setVisitDateTo(e.target.value)}
                title="Visit date to (filters the visits panel per account)"
              />
            </div>
          </div>

          <div className="acc-tablewrap">
          <table>
            <thead>
              <tr>
                <th className="acc-expand"></th>
                <th className="acc-check">
                  <input type="checkbox" checked={allViewSelected} onChange={toggleSelectAllView} aria-label="Select all" />
                </th>
                <th>Account Name</th>
                <th>Account Code</th>
                <th>Classification</th>
                <th>Category</th>
                <th>Type</th>
                <th>Region</th>
                <th>Location</th>
                <th>Stakeholders</th>
                <th>Target vs Actual</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i}>
                    {Array.from({ length: 11 }).map((__, j) => (
                      <td key={j}>
                        <div className="acc-skel"></div>
                      </td>
                    ))}
                  </tr>
                ))
              ) : loadError ? (
                <tr>
                  <td colSpan={11}>
                    <div className="acc-state">
                      <Icon className="fa-solid fa-triangle-exclamation" />
                      Could not load accounts.
                      <br />
                      <small>{loadError}</small>
                    </div>
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={11}>
                    <div className="acc-state">
                      <Icon className="fa-solid fa-inbox" />
                      No accounts match your filters.
                    </div>
                  </td>
                </tr>
              ) : (
                pageRows.map((a) => {
                  const expanded = expandedIds.has(a.id);
                  const visitState = visitsByAccount[a.id];
                  const visitRows: AccountVisitRow[] = Array.isArray(visitState)
                    ? visitState.filter((v) => {
                        const d = v.date ? v.date.slice(0, 10) : '';
                        if (visitDateFrom && (!d || d < visitDateFrom)) return false;
                        if (visitDateTo && (!d || d > visitDateTo)) return false;
                        return true;
                      })
                    : [];
                  return (
                    <Fragment key={a.id}>
                      <tr className="acc-row" onClick={() => openDrawer(a)}>
                        <td className="acc-expand" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            className="acc-expand-btn"
                            title={expanded ? 'Hide visits' : 'Show all visits on this account'}
                            onClick={() => toggleExpand(a.id)}
                          >
                            <Icon className={`fa-solid ${expanded ? 'fa-chevron-down' : 'fa-chevron-right'}`} />
                          </button>
                        </td>
                        <td className="acc-check" onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={selectedIds.has(a.id)} onChange={() => toggleSelect(a.id)} aria-label={`Select ${a.name}`} />
                        </td>
                        <td className="acc-name">{a.name}</td>
                        <td className="acc-code">{a.code}</td>
                        <td>
                          <span className={`acc-cls ${classBadgeClass(a.cls)}`}>{a.cls || '–'}</span>
                        </td>
                        <td>
                          <span className="acc-typ">
                            <Icon className="fa-solid fa-shield-heart" style={{ color: 'var(--gold)', fontSize: 12 }} />
                            {a.categoryName}
                          </span>
                        </td>
                        <td>{a.typeName || '—'}</td>
                        <td>{a.regionName || '—'}</td>
                        <td className="acc-loc-cell" onClick={(e) => e.stopPropagation()}>
                          {(() => {
                            const pending = pendingRequests.get(a.id);
                            const latest = latestRequestByAccount.get(a.id);
                            return (
                              <button type="button" className="acc-loc-btn" onClick={() => openLocation(a.id)} title="Location & approval history">
                                {a.location ? (
                                  <span className="ci-badge ci-ok">
                                    <Icon className="fa-solid fa-location-dot" /> Located · v{a.location.version}
                                  </span>
                                ) : (
                                  <span className="ci-badge acc-loc-missing">
                                    <Icon className="fa-solid fa-map-pin" /> Add location
                                  </span>
                                )}
                                {pending ? (
                                  <span className="acc-loc-sub acc-loc-pending">
                                    <span className="acc-loc-dot" /> Awaiting approval
                                  </span>
                                ) : latest?.status === REQUEST_REJECTED ? (
                                  <span className="acc-loc-sub acc-loc-rejected">
                                    <Icon className="fa-solid fa-xmark" /> Last request rejected
                                  </span>
                                ) : null}
                              </button>
                            );
                          })()}
                        </td>
                        <td className="sh-cell" onClick={(e) => e.stopPropagation()}>
                          {stakeholdersState === 'loading' ? (
                            <div className="acc-skel" style={{ width: 70 }}></div>
                          ) : stakeholdersState === 'error' ? (
                            <span className="sh-cell-na">—</span>
                          ) : (() => {
                            const list = stakeholdersByAccount.get(a.id) || NO_STAKEHOLDERS;
                            if (list.length === 0) {
                              return (
                                <button type="button" className="sh-add-chip" onClick={() => openStakeholders(a.id)} title="This account has no stakeholders — add one">
                                  <Icon className="fa-solid fa-user-plus" /> Add
                                </button>
                              );
                            }
                            return (
                              <button
                                type="button"
                                className="sh-stack"
                                onClick={() => openStakeholders(a.id)}
                                title={list.map((s) => `${s.name}${s.roleLabel ? ` — ${s.roleLabel}` : ''}`).join('\n')}
                              >
                                <span className="sh-stack-avatars">
                                  {list.slice(0, AVATAR_LIMIT).map((s) => (
                                    <span key={s.id} className="sh-mini-avatar">
                                      {initials(s.name)}
                                    </span>
                                  ))}
                                  {list.length > AVATAR_LIMIT && <span className="sh-mini-avatar sh-mini-more">+{list.length - AVATAR_LIMIT}</span>}
                                </span>
                                <span className="sh-stack-count">{list.length}</span>
                              </button>
                            );
                          })()}
                        </td>
                        <td className="acc-ta">
                          {(() => {
                            const rawPct = a.target > 0 ? Math.round((a.actual / a.target) * 100) : 0;
                            const barPct = a.target > 0 ? Math.min(100, (a.actual / a.target) * 100) : 0;
                            const tier = achievementTier(rawPct, a.target);
                            return (
                              <>
                                <div className="acc-ta-top">
                                  <span className="acc-ta-actual">{a.actual}</span>
                                  <span className="acc-ta-sep">/</span>
                                  <span className="acc-ta-target">{a.target}</span>
                                  <span
                                    className={`acc-ta-pct acc-ta-pct-${tier}`}
                                    title={a.target > 0 ? `${rawPct}% of target` : 'No target set'}
                                  >
                                    {a.target > 0 ? `${rawPct}%` : '—'}
                                  </span>
                                </div>
                                <div className="acc-ta-bar">
                                  <span className={`acc-ta-fill-${tier}`} style={{ width: `${barPct}%` }}></span>
                                </div>
                              </>
                            );
                          })()}
                        </td>
                      </tr>
                      {expanded && (
                        <tr className="acc-expand-row">
                          <td colSpan={11}>
                            {visitState === 'loading' ? (
                              <div className="acc-state">
                                <Icon className="fa-solid fa-spinner fa-spin" /> Loading visits…
                              </div>
                            ) : visitState === 'error' ? (
                              <div className="acc-state">
                                <Icon className="fa-solid fa-triangle-exclamation" /> Could not load visits.
                              </div>
                            ) : !visitRows || visitRows.length === 0 ? (
                              <div className="acc-state">
                                <Icon className="fa-solid fa-inbox" />
                                {visitDateFrom || visitDateTo
                                  ? 'No Collection-tagged visits in that date range for this account.'
                                  : 'No Collection-tagged visits recorded for this account.'}
                              </div>
                            ) : (
                              <table className="acc-visits-table">
                                <thead>
                                  <tr>
                                    <th>Visit ID</th>
                                    <th>Agent</th>
                                    <th>Visit Date</th>
                                    <th>Visit Status</th>
                                    <th>Visit Type</th>
                                    <th>Comments</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {visitRows.map((v) => (
                                    <tr key={v.id}>
                                      <td>{v.refId}</td>
                                      <td>{v.agentName}</td>
                                      <td>{v.date ? fmtDate(v.date) : '—'}</td>
                                      <td>
                                        <span className={`acc-visit-status ${visitStatusClass(v.statusLabel)}`}>{v.statusLabel}</span>
                                      </td>
                                      <td>{v.typeLabel}</td>
                                      <td>{v.notes || '—'}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
          <div className="acc-foot">
            <span>
              {view.length} account{view.length !== 1 ? 's' : ''}
            </span>
            <div className="acc-pg">
              <button disabled={clampedPage <= 1} onClick={() => setPage(clampedPage - 1)}>
                ‹
              </button>
              {pagerButtons().map((p, i) =>
                p === 'ellipsis' ? (
                  <span key={`e${i}`} style={{ padding: '0 4px' }}>
                    …
                  </span>
                ) : (
                  <button key={p} className={p === clampedPage ? 'active' : ''} onClick={() => setPage(p)}>
                    {p}
                  </button>
                )
              )}
              <button disabled={clampedPage >= totalPages} onClick={() => setPage(clampedPage + 1)}>
                ›
              </button>
            </div>
            <select
              className="acc-f"
              style={{ minWidth: 90 }}
              value={pageSize}
              onChange={(e) => {
                setPageSize(parseInt(e.target.value, 10));
                setPage(1);
              }}
            >
              <option value={10}>10</option>
              <option value={15}>15</option>
              <option value={20}>20</option>
            </select>
          </div>
        </div>
        </div>
      </div>

      <div
        className={`acc-scrim${drawerOpen || bulkDrawerOpen || shAccountId || locAccountId ? ' on' : ''}`}
        onClick={() => {
          closeDrawer();
          closeBulkDrawer();
          setShAccountId(null);
          setLocAccountId(null);
        }}
      ></div>
      <aside className={`acc-drawer acc-loc-drawer${locAccount ? ' on' : ''}`}>
        <div className="acc-dhead">
          <div className="loc-dhead">
            <h2>
              <Icon className="fa-solid fa-map-location-dot" style={{ color: 'var(--gold)', fontSize: 17 }} /> {locAccount?.name || ''}
            </h2>
            <div className="loc-dsub">
              {locAccount?.code && locAccount.code !== '—' ? `${locAccount.code} · ` : ''}Location &amp; approvals
            </div>
          </div>
          <button className="acc-dclose" onClick={() => setLocAccountId(null)} aria-label="Close">
            <Icon className="fa-solid fa-xmark" />
          </button>
        </div>
        {locAccount && (
          <div className="acc-dbody loc-dbody">
            <div className={`acc-err${locError ? ' on' : ''}`}>{locError}</div>

            {/* Approved location — what Check In compares against */}
            <section className={`loc-hero ${locAccount.location ? 'loc-hero-ok' : 'loc-hero-warn'}`}>
              <div className="loc-hero-top">
                <span className="loc-hero-icon">
                  <Icon className={`fa-solid ${locAccount.location ? 'fa-location-dot' : 'fa-map-pin'}`} />
                </span>
                <div className="loc-hero-body">
                  <div className="loc-eyebrow">Approved location · used for Check In</div>
                  {locAccount.location ? (
                    <>
                      <div className="loc-hero-title">{fmtCoords(locAccount.location.lat, locAccount.location.lng)}</div>
                      <div className="loc-hero-sub">
                        Version {locAccount.location.version}
                        {locLastApproved && ` · approved ${fmtDateTime(locLastApproved.reviewedOn || locLastApproved.createdOn)}${locLastApproved.reviewedBy ? ` by ${locLastApproved.reviewedBy}` : ''}`}
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="loc-hero-title">No location yet</div>
                      <div className="loc-hero-sub">Check-ins can&apos;t be matched to this account until a location is approved.</div>
                    </>
                  )}
                </div>
              </div>
              {locAccount.location && (
                <div className="loc-hero-actions">
                  <NavigateLink location={locAccount.location} />
                  <a className="ci-nav" href={mapsUrl(locAccount.location.lat, locAccount.location.lng)} target="_blank" rel="noreferrer">
                    <Icon className="fa-solid fa-map-location-dot" /> Open map
                  </a>
                </div>
              )}
            </section>

            {/* Pending request + review */}
            {locPending && (
              <section className="loc-card loc-pending">
                <div className="loc-card-head">
                  <span className="ci-badge ci-warn">
                    <Icon className="fa-solid fa-hourglass-half" /> Pending approval
                  </span>
                  <span className="loc-card-kind">{locPending.type === REQUEST_TYPE_CHANGE ? 'Location change' : 'First location'}</span>
                </div>
                <div className="loc-compare">
                  {locAccount.location && (
                    <div className="loc-compare-row">
                      <span className="loc-compare-label">Current</span>
                      <a href={mapsUrl(locAccount.location.lat, locAccount.location.lng)} target="_blank" rel="noreferrer">
                        {fmtCoords(locAccount.location.lat, locAccount.location.lng)}
                      </a>
                    </div>
                  )}
                  <div className="loc-compare-row loc-compare-new">
                    <span className="loc-compare-label">Proposed</span>
                    <a href={mapsUrl(locPending.lat, locPending.lng)} target="_blank" rel="noreferrer">
                      {fmtCoords(locPending.lat, locPending.lng)}
                    </a>
                  </div>
                </div>
                <div className="loc-meta">
                  <span>
                    <Icon className="fa-solid fa-user" /> {locPending.createdBy || '—'}
                  </span>
                  <span>
                    <Icon className="fa-solid fa-clock" /> {fmtDateTime(locPending.createdOn)}
                  </span>
                  {locAccount.location && (
                    <span>
                      <Icon className="fa-solid fa-route" /> moves {fmtDistance(distanceMeters(locPending, locAccount.location))}
                    </span>
                  )}
                  {locPending.accuracy != null && <AccuracyMeter accuracy={locPending.accuracy} />}
                </div>
                {locAccount.location && <div className="loc-help">Version {locAccount.location.version} stays in use until this is approved.</div>}

                {isSupervisor &&
                  (locIsOwnRequest ? (
                    <div className="ci-note">
                      <Icon className="fa-solid fa-user-check" />
                      <span>You submitted this one, so another Collection Supervisor has to review it.</span>
                    </div>
                  ) : locRejecting ? (
                    <div className="loc-reject">
                      <label className="ci-reason-label">
                        Why is this location wrong? <span className="dm-req">*</span>
                      </label>
                      <textarea value={locRejectReason} maxLength={2000} autoFocus onChange={(e) => setLocRejectReason(e.target.value)} placeholder="e.g. The pin is on the building across the street" />
                      <div className="loc-review">
                        <button type="button" className="acc-btn acc-btn-ghost" disabled={locBusy} onClick={() => setLocRejecting(false)}>
                          Back
                        </button>
                        <button
                          type="button"
                          className="acc-btn acc-btn-danger"
                          disabled={locBusy || !locRejectReason.trim()}
                          onClick={() =>
                            runLocationAction(async () => {
                              await rejectLocationRequest(locPending, mySystemUserId, locRejectReason.trim(), isAdmin);
                              return `Location rejected — ${locAccount.name}`;
                            })
                          }
                        >
                          {locBusy ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-ban" />} Reject location
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="loc-review">
                      <button type="button" className="acc-btn" disabled={locBusy} onClick={() => setLocRejecting(true)}>
                        <Icon className="fa-solid fa-xmark" /> Reject
                      </button>
                      <button
                        type="button"
                        className="acc-btn acc-btn-primary"
                        disabled={locBusy}
                        onClick={() =>
                          runLocationAction(async () => {
                            const version = await approveLocationRequest(locPending, mySystemUserId, isAdmin);
                            return `Location approved — ${locAccount.name} (version ${version})`;
                          })
                        }
                      >
                        {locBusy ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-check" />} Approve
                      </button>
                    </div>
                  ))}
                {!isSupervisor && !userCtx.loading && <div className="loc-help">A Collection Supervisor or admin will review it.</div>}
              </section>
            )}

            {/* Anyone can enter a location for any account — it only takes effect once approved. */}
            {!locPending && (
              <section className="loc-card">
                <div className="loc-card-head">
                  <span className="loc-card-title">
                    <Icon className="fa-solid fa-map-pin" /> {locAccount.location ? 'Change location' : 'Set location'}
                  </span>
                </div>
                <div className="loc-help">
                  {isAdmin
                    ? 'Sent as a request — as an admin you can approve it yourself right after.'
                    : isSupervisor
                      ? 'Sent to another Collection Supervisor for approval.'
                      : 'Sent to a Collection Supervisor for approval.'}
                  {locAccount.location ? ` Version ${locAccount.location.version} stays in use until then.` : ''}
                </div>
                <button type="button" className="loc-gps-btn" disabled={locReading || locBusy} onClick={fillMyLocation}>
                  <span className="loc-gps-icon">
                    <Icon className={locReading ? 'fa-solid fa-spinner fa-spin' : 'fa-solid fa-location-crosshairs'} />
                  </span>
                  <span className="loc-gps-text">
                    <b>{locReading ? 'Locating you…' : 'Use my current location'}</b>
                    <small>Best when you&apos;re standing at the account</small>
                  </span>
                  {locAccuracy != null && <AccuracyMeter accuracy={locAccuracy} />}
                </button>
                <div className="ci-divider">
                  <span>or enter coordinates</span>
                </div>
                <div className="dm-fld-row">
                  <div className="acc-fld">
                    <label>Latitude</label>
                    <input inputMode="decimal" placeholder="30.044420" value={locLat} onChange={(e) => { setLocLat(e.target.value); setLocAccuracy(null); }} />
                  </div>
                  <div className="acc-fld">
                    <label>Longitude</label>
                    <input inputMode="decimal" placeholder="31.235712" value={locLng} onChange={(e) => { setLocLng(e.target.value); setLocAccuracy(null); }} />
                  </div>
                </div>
                <div className="loc-review">
                  {parseCoord(locLat, 90) != null && parseCoord(locLng, 180) != null && (
                    <a className="ci-link" href={mapsUrl(Number(locLat), Number(locLng))} target="_blank" rel="noreferrer">
                      <Icon className="fa-solid fa-map-location-dot" /> Check on map
                    </a>
                  )}
                  <button type="button" className="acc-btn acc-btn-primary" disabled={locBusy || !locLat || !locLng} onClick={() => submitLocation(locAccount)}>
                    {locBusy ? <Icon className="fa-solid fa-spinner fa-spin" /> : <Icon className="fa-solid fa-paper-plane" />} Send for approval
                  </button>
                </div>
              </section>
            )}

            {/* History */}
            <section className="loc-history">
              <div className="loc-section-title">
                <Icon className="fa-solid fa-clock-rotate-left" /> Approval history
                {locHistory.length > 0 && <span className="loc-count">{locHistory.length}</span>}
              </div>
              {locHistory.length === 0 ? (
                <div className="loc-empty">No location requests yet.</div>
              ) : (
                <ol className="loc-timeline">
                  {locHistory.map((r) => {
                    const st = r.status === REQUEST_APPROVED ? 'ok' : r.status === REQUEST_REJECTED ? 'bad' : 'warn';
                    return (
                      <li key={r.id} className={`loc-tl loc-tl-${st}`}>
                        <span className="loc-tl-dot" aria-hidden="true" />
                        <div className="loc-tl-head">
                          <span className="loc-tl-title">{r.type === REQUEST_TYPE_CHANGE ? 'Location change' : 'First location'}</span>
                          <span className={`ci-badge ci-${st}`}>{r.status === REQUEST_APPROVED ? 'Approved' : r.status === REQUEST_REJECTED ? 'Rejected' : 'Pending'}</span>
                        </div>
                        <a className="loc-tl-coords" href={mapsUrl(r.lat, r.lng)} target="_blank" rel="noreferrer">
                          {fmtCoords(r.lat, r.lng)}
                        </a>
                        <div className="loc-tl-meta">
                          Submitted by {r.createdBy || '—'} · {fmtDateTime(r.createdOn)}
                        </div>
                        {r.status !== REQUEST_PENDING && (r.reviewedBy || r.reviewedOn) && (
                          <div className="loc-tl-meta">
                            {r.status === REQUEST_APPROVED ? 'Approved' : 'Rejected'} by {r.reviewedBy || '—'}
                            {r.reviewedOn ? ` · ${fmtDateTime(r.reviewedOn)}` : ''}
                          </div>
                        )}
                        {r.rejectReason && <div className="loc-tl-reason">“{r.rejectReason}”</div>}
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          </div>
        )}
      </aside>
      <StakeholdersDrawer
        open={!!shAccountId}
        account={shAccount}
        stakeholders={(shAccountId && stakeholdersByAccount.get(shAccountId)) || NO_STAKEHOLDERS}
        startInAddMode={shAddMode}
        onClose={() => setShAccountId(null)}
        onChanged={handleStakeholdersChanged}
      />
      <aside className={`acc-drawer${drawerOpen ? ' on' : ''}`}>
        <div className="acc-dhead">
          <h2>{editId ? 'Edit Account' : 'Add Account'}</h2>
          <button className="acc-dclose" onClick={closeDrawer}>
            <Icon className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="acc-dbody">
          <div className={`acc-err${formError ? ' on' : ''}`}>{formError}</div>
          <div className="acc-fld">
            <label>
              Account Name <span className="dm-req">*</span>
            </label>
            <input placeholder="e.g. Tawuniya Insurance" value={formName} onChange={(e) => setFormName(e.target.value)} />
          </div>
          <div className="acc-fld">
            <label>
              Account Code <span className="dm-req">*</span>
            </label>
            <input placeholder="e.g. INS-001" value={formCode} onChange={(e) => setFormCode(e.target.value)} />
          </div>
          <div className="acc-fld">
            <label>Account Classification</label>
            <select value={formClsId} onChange={(e) => setFormClsId(e.target.value)}>
              {classesLoadFailed ? (
                <option value="">— (load failed) —</option>
              ) : (
                <>
                  <option value="">—</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label || '(blank)'}
                    </option>
                  ))}
                </>
              )}
            </select>
          </div>
          <div className="acc-fld">
            <label>
              Account Category <span className="dm-req">*</span>
            </label>
            <select value={formCategory} onChange={(e) => setFormCategory(e.target.value)}>
              {ACCOUNT_CATEGORY_OPTIONS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="acc-fld">
            <label>
              Account Type <span className="dm-req">*</span>
            </label>
            <select value={formAccountType} onChange={(e) => setFormAccountType(e.target.value)}>
              <option value="">— Select type —</option>
              {ACCOUNT_TYPE_OPTIONS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div className="acc-fld">
            <label>Region</label>
            <select value={formRegion} onChange={(e) => setFormRegion(e.target.value)}>
              {REGION_OPTIONS.map((r) => (
                <option key={r.value} value={r.value}>
                  {r.label}
                </option>
              ))}
            </select>
          </div>
          <div className="acc-fld">
            <label>Account Target Visit</label>
            <input type="number" min={0} max={99999} maxLength={5} value={formTarget} onChange={(e) => setFormTarget(clampTargetInput(e.target.value))} />
          </div>
        </div>
        <div className="acc-dfoot">
          <button className="acc-btn acc-btn-ghost" onClick={closeDrawer}>
            Cancel
          </button>
          <button className="acc-btn acc-btn-primary" disabled={saving} onClick={handleSave}>
            {saving ? (
              <>
                <Icon className="fa-solid fa-spinner fa-spin" /> Saving…
              </>
            ) : (
              'Save Account'
            )}
          </button>
        </div>
      </aside>

      <aside className={`acc-drawer${bulkDrawerOpen ? ' on' : ''}`}>
        <div className="acc-dhead">
          <h2>
            <Icon className="fa-solid fa-bullseye" style={{ color: 'var(--gold)', fontSize: 16 }} /> Bulk Update Target Visit
          </h2>
          <button className="acc-dclose" onClick={closeBulkDrawer}>
            <Icon className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="acc-dbody">
          <div className={`acc-err${bulkError ? ' on' : ''}`}>{bulkError}</div>
          <div className="acc-hint" style={{ marginBottom: 16 }}>
            This sets <b>Target Visit</b> to the same value for all <b>{selectedIds.size}</b> selected account
            {selectedIds.size !== 1 ? 's' : ''}.
          </div>
          <div className="acc-fld">
            <label>Target Visit</label>
            <input type="number" min={0} max={99999} maxLength={5} placeholder="e.g. 4" value={bulkTarget} onChange={(e) => setBulkTarget(clampTargetInput(e.target.value))} />
          </div>
        </div>
        <div className="acc-dfoot">
          <button className="acc-btn acc-btn-ghost" onClick={closeBulkDrawer}>
            Cancel
          </button>
          <button className="acc-btn acc-btn-primary" disabled={bulkSaving} onClick={handleBulkSave}>
            {bulkSaving ? 'Updating…' : `Apply to ${selectedIds.size}`}
          </button>
        </div>
      </aside>

      <div className={`acc-toast${toastOn ? ' on' : ''}`}>{toastMsg}</div>
    </>
  );
}
