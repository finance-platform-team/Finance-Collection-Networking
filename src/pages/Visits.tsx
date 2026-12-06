import Icon from '../components/Icon';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { getClient } from '@microsoft/power-apps/data';
import { dataSourcesInfo } from '../../.power/schemas/appschemas/dataSourcesInfo';
import { Cr301_visitsService } from '../generated/services/Cr301_visitsService';
import { Cr301_accountsService } from '../generated/services/Cr301_accountsService';
import { Cr301_agentsService } from '../generated/services/Cr301_agentsService';
import { Stf_kpiachievmentbreakdownsService } from '../generated/services/Stf_kpiachievmentbreakdownsService';
import { Cfm_collectionplanweeksService } from '../generated/services/Cfm_collectionplanweeksService';
import { Pm_kpiachievmentsService } from '../generated/services/Pm_kpiachievmentsService';
import { Strategy_kpisesService } from '../generated/services/Strategy_kpisesService';
import { Cfm_activityobjectivesService } from '../generated/services/Cfm_activityobjectivesService';
import type { Cfm_activityobjectivesBase } from '../generated/models/Cfm_activityobjectivesModel';
import { Cr301_visitscfm_checkinproximity, Cr301_visitscr301_visitstatus } from '../generated/models/Cr301_visitsModel';
import type { Cr301_visitsBase, Cr301_visitscr301_visittype, Cr301_visitscfm_action } from '../generated/models/Cr301_visitsModel';
import type { Cfm_collectionplanweeks } from '../generated/models/Cfm_collectionplanweeksModel';
import type { Strategy_kpises } from '../generated/models/Strategy_kpisesModel';
import { operationErrorMessage } from '../lib/errors';
import { fetchAll } from '../lib/dataverse';
import { COLLECTION_ACCOUNTS_FILTER } from '../lib/accountCategory';
import { visitStatusClass } from '../lib/visitStatus';
import { escapeForCsv, downloadCsv } from '../lib/csvExport';
import {
  DEPARTMENT_OPTIONS,
  EMAIL_PATTERN,
  PHONE_PATTERN,
  ROLE_OPTIONS,
  createStakeholder,
  fetchStakeholdersByAccount,
  initials,
} from '../lib/stakeholders';
import type { Stakeholder } from '../lib/stakeholders';
import { OBJECTIVE_OPTIONS, OUTCOME_OPTIONS, optionLabel, optionLabels, parseMultiChoice, toMultiChoice } from '../lib/activityOptions';
import { KSA_BU_CODES, type Region } from '../lib/useRegion';
import { useCurrentUser } from '../lib/useCurrentUser';
import { Cfm_aragingsService } from '../generated/services/Cfm_aragingsService';
import {
  type EffectiveLocation,
  type LocationRequest,
  effectiveLocationOf,
  fetchLocationRequests,
  fmtCoords,
  fmtDistance,
  mapsUrl,
  linkRequestToVisit,
  pendingByAccount,
} from '../lib/accountLocation';
import { CHECKIN_MAX_ACCURACY_M, PROXIMITY_FIRST_LOCATION, PROXIMITY_VALUE } from '../lib/checkInRules';
import CheckInSection, { AccuracyMeter, CheckInBadge, type CheckInResult } from '../components/CheckInSection';
import ProposeLocation from '../components/ProposeLocation';
import './Visits.css';

const VISIT_KPI_NAME = 'No. of Visits';
// Same cr18c_area choice on cr301_agents / same Egypt-vs-KSA mapping as
// Agents.tsx and VisitPlan.tsx (KSA = the real KSA choice value, Egypt =
// everything else, including unset).
const AREA_KSA = 989230004;
// Same cr301_country KSA value used on Accounts.tsx.
const ACCOUNT_REGION_KSA = 983080001;

// Same Function/Department pinning VisitPlan.tsx uses to disambiguate which
// "No. of Visits" strategy_kpises row is the real one (more than one can
// exist across different Function/Department combos).
const DEFAULT_KPI_FUNCTION = 'Collection/Finance';
const DEFAULT_KPI_DEPARTMENT = 'Finance';
// Function/Department are lookups with no separate name column to filter on
// server-side — the display text comes from the @OData FormattedValue
// annotation, same as VisitPlan.tsx's formattedValue().
function fmtVal(record: unknown, attribute: string): string {
  const raw = (record as Record<string, unknown>)[`${attribute}@OData.Community.Display.V1.FormattedValue`];
  return typeof raw === 'string' ? raw : '';
}
function isVisitsKpi(k: { strategy_newcolumn?: string }): boolean {
  if ((k.strategy_newcolumn || '').trim().toLowerCase() !== VISIT_KPI_NAME.toLowerCase()) return false;
  const fn = fmtVal(k, '_strategy_function_value').trim().toLowerCase();
  const dept = fmtVal(k, '_strategy_department_value').trim().toLowerCase();
  return fn === DEFAULT_KPI_FUNCTION.toLowerCase() && dept === DEFAULT_KPI_DEPARTMENT.toLowerCase();
}

type AdjustOutcome =
  | { status: 'ok'; weekNumber?: number }
  | { status: 'no-employee' | 'bad-date' | 'no-week'; agentName: string }
  | { status: 'no-kpi'; agentName: string }
  | { status: 'no-achievement'; agentName: string; month: number; year: number }
  | { status: 'no-breakdown'; agentName: string; month: number; year: number }
  | { status: 'error'; agentName: string; message: string };

// Same fixed calendar-day buckets VisitPlan.tsx uses when creating weeks
// (1-10, 11-18, 19-25, 26-end-of-month) — must stay in sync with
// MONTH_WEEK_BOUNDS there, since this is how a visit's date resolves to a
// cfm_weeknumber to adjust.
function monthDayBucket(day: number): number {
  if (day <= 10) return 1;
  if (day <= 18) return 2;
  if (day <= 25) return 3;
  return 4;
}

/**
 * For an agent's linked employee (cr301_agents.cfm_employee, a real Dataverse
 * lookup — no more matching hr_employees by name) + a reference date (the
 * Visit's createdon system timestamp — NOT the user-entered Visit Date), find
 * that employee's active "No. of Visits" KPI achievement breakdown for that
 * DATE'S OWN MONTH+YEAR (not just year — a September visit must land on the
 * September achievement, never fall back to August's), and the Collection
 * Plan Week under that breakdown whose cfm_weeknumber matches the reference
 * date's day-of-month bucket (day 1-10 -> week 1, 11-18 -> week 2, 19-25 ->
 * week 3, 26-end-of-month -> week 4) — then adjust that week's cfm_actual by
 * `delta` (+1 for a created/moved-in visit, -1 for a removed/moved-out one,
 * clamped at 0).
 *
 * Resolves the breakdown the same way VisitPlan.tsx does: find the "No. of
 * Visits" strategy_kpises row (pinned by Function/Department, since more than
 * one KPI can share that name), find its achievement(s) for this exact
 * pm_month/pm_year, then find this employee's breakdown whose
 * _stf_total_value points at one of those achievements. Deliberately does NOT
 * filter breakdowns on pms_kpinamefx — that's a formula/rollup column that
 * stays null on a freshly created breakdown until Dataverse's async
 * calculation job runs, so it made brand-new plans invisible to this lookup.
 *
 * Deliberately does NOT compare against cfm_weekfrom/cfm_weekto: matching by
 * cfm_weeknumber is the one plan-week-count-agnostic anchor both this code
 * and the plan's own week cards agree on, and doesn't require the two pages
 * to agree on exact date-range formatting.
 *
 * Mirrors what a Power Automate flow on cr301_visits would do, run inline
 * instead. Returns which step it stopped at rather than throwing, so the
 * caller can tell the user exactly why nothing was adjusted instead of
 * failing silently.
 */
async function adjustVisitPlanActual(agentName: string, employeeId: string, referenceDateIso: string, delta: 1 | -1): Promise<AdjustOutcome> {
  try {
    // No cfm_employee link on this agent (never saved with one, or saved
    // before Agents.tsx started binding it) — nothing to join the KPI side
    // to, so this has to stop here rather than guess by name.
    if (!employeeId) return { status: 'no-employee', agentName };

    const referenceDate = new Date(referenceDateIso);
    if (Number.isNaN(referenceDate.getTime())) return { status: 'bad-date', agentName };
    // Local calendar date, not UTC: pm_month/pm_year on the achievement (set from
    // `new Date().getMonth()` in VisitPlan.tsx) and the 1-10/11-18/19-25/26-31
    // day buckets are both defined in local wall-clock terms. Reading UTC here
    // instead disagreed near midnight in UTC+2/UTC+3 — a visit at 00:30 local on
    // the 1st is still the last day of the prior month in UTC, so it missed the
    // new month's achievement entirely ("no active KPI plan found").
    const year = referenceDate.getFullYear();
    const month = referenceDate.getMonth() + 1;
    const weekNumber = monthDayBucket(referenceDate.getDate());

    // pms_kpinamefx is a formula/rollup column that stays null on a freshly
    // created breakdown until Dataverse's async calculation job runs, so
    // filtering on it misses brand-new plans entirely. Resolve the breakdown
    // the same way VisitPlan.tsx does instead: KPI -> its month/year
    // achievements -> this employee's breakdown under one of them.
    const kpiRows = await fetchAll<Strategy_kpises>(
      (skipToken) =>
        Strategy_kpisesService.getAll({
          select: ['strategy_kpisid', 'strategy_newcolumn', '_strategy_function_value', '_strategy_department_value'],
          filter: 'statecode eq 0',
          maxPageSize: 5000,
          skipToken,
        }),
      'Could not load KPIs.'
    );
    // More than one active row can pass isVisitsKpi, and this list is unordered
    // while VisitPlan.tsx picks the newest — so a plain .find() could land on a
    // different KPI than the plan was created under. Search all of them.
    const visitsKpis = kpiRows.filter(isVisitsKpi);
    if (!visitsKpis.length) return { status: 'no-kpi', agentName };
    const kpiFilter = visitsKpis.map((k) => `_pm_kpi_value eq ${k.strategy_kpisid}`).join(' or ');

    const achievements = await Pm_kpiachievmentsService.getAll({
      select: ['pm_kpiachievmentid'],
      filter: `(${kpiFilter}) and pm_month eq ${month} and pm_year eq ${year} and statecode eq 0`,
      maxPageSize: 5000,
    });
    const achIds = new Set((achievements.success ? achievements.data : undefined)?.map((a) => a.pm_kpiachievmentid) || []);
    if (!achIds.size) return { status: 'no-achievement', agentName, month, year };

    const employeeBreakdowns = await Stf_kpiachievmentbreakdownsService.getAll({
      select: ['stf_kpiachievmentbreakdownid', '_stf_total_value'],
      filter: `_stf_employee_value eq ${employeeId} and statecode eq 0`,
      maxPageSize: 5000,
    });
    const candidates = (employeeBreakdowns.success ? employeeBreakdowns.data : undefined) || [];
    const breakdownId = candidates.find((b) => b._stf_total_value && achIds.has(b._stf_total_value))?.stf_kpiachievmentbreakdownid;
    if (!breakdownId) return { status: 'no-breakdown', agentName, month, year };

    const weeks = await fetchAll<Cfm_collectionplanweeks>(
      (skipToken) =>
        Cfm_collectionplanweeksService.getAll({
          select: ['cfm_collectionplanweekid', 'cfm_weeknumber', 'cfm_actual'],
          filter: `_cfm_kpiachievementbreakdown_value eq ${breakdownId} and statecode eq 0`,
          maxPageSize: 5000,
          skipToken,
        }),
      'Could not load collection plan weeks.'
    );
    const target = weeks.find((w) => Number(w.cfm_weeknumber) === weekNumber);
    if (!target) return { status: 'no-week', agentName };

    const nextActual = Math.max(0, (Number(target.cfm_actual) || 0) + delta);
    const weekResult = await Cfm_collectionplanweeksService.update(target.cfm_collectionplanweekid, { cfm_actual: nextActual });
    if (!weekResult.success) return { status: 'error', agentName, message: operationErrorMessage(weekResult.error, 'Could not update the week.') };

    // Recompute the breakdown's total from a fresh read of every week — see the
    // same reasoning in VisitPlan.tsx's commitActual: a client-computed running
    // total can undercount if edits race, a fresh read never does.
    const freshWeeks = await fetchAll<Cfm_collectionplanweeks>(
      (skipToken) =>
        Cfm_collectionplanweeksService.getAll({
          select: ['cfm_actual'],
          filter: `_cfm_kpiachievementbreakdown_value eq ${breakdownId} and statecode eq 0`,
          maxPageSize: 5000,
          skipToken,
        }),
      'Could not verify week totals.'
    );
    const totalActual = freshWeeks.reduce((s, w) => s + (Number(w.cfm_actual) || 0), 0);
    await Stf_kpiachievmentbreakdownsService.update(breakdownId, { stf_value: totalActual });
    return { status: 'ok', weekNumber: target.cfm_weeknumber };
  } catch (e) {
    return { status: 'error', agentName, message: e instanceof Error ? e.message : String(e) };
  }
}

function describeAdjustOutcome(o: AdjustOutcome): string | null {
  switch (o.status) {
    case 'ok':
      return null;
    case 'no-employee':
      return `"${o.agentName}" has no linked Employee — open it in Agents and re-select the Employee`;
    case 'no-kpi':
      return `the "No. of Visits" KPI (Collection/Finance) itself wasn't found in Strategy KPIs`;
    case 'no-achievement':
      return `no "No. of Visits" achievement exists for ${o.month}/${o.year} — the KPI plan hasn't been created for that month yet`;
    case 'no-breakdown':
      return `"${o.agentName}" has a "No. of Visits" plan for ${o.month}/${o.year}, but no breakdown row under it linked to this exact employee — check which Employee the plan's owner card was created against`;
    case 'no-week':
      return `no Collection Plan Week found for "${o.agentName}"`;
    case 'bad-date':
      return `invalid activity date`;
    case 'error':
      return `${o.agentName}: ${o.message}`;
  }
}

const VISIT_TYPE_SINGLE: Cr301_visitscr301_visittype = 983080000; // 'Single Visit'
const VISIT_TYPE_DOUBLE: Cr301_visitscr301_visittype = 983080001; // 'Double Visit'

const VISIT_STATUS_OPEN = 983080000;
const VISIT_STATUS_CANCELLED = 983080002;
const VISIT_STATUS_OPTIONS = [
  { value: VISIT_STATUS_OPEN, label: 'Open' },
  { value: 983080001, label: 'Completed' },
  { value: VISIT_STATUS_CANCELLED, label: 'Cancelled' },
  { value: 766340001, label: 'Partially Closed' },
];
// cfm_action — labels as configured in Dataverse.
const ACTION_ACHIEVED: Cr301_visitscfm_action = 766340004;
// cfm_action is a single-select choice, so only one Next Action can be ticked.
const ACTION_OPTIONS: { value: Cr301_visitscfm_action; label: string }[] = [
  { value: 766340003, label: 'Schedule Follow-up' },
  { value: 766340002, label: 'Escalate to Manager' },
  { value: 766340001, label: 'Send Documentation' },
  { value: 766340000, label: 'Await Payment' },
  { value: ACTION_ACHIEVED, label: 'Achieved' },
];
/** Due Date / Owner only apply to a follow-through action — not to none or Achieved. */
function needsFollowThrough(action: string): boolean {
  return action !== '' && Number(action) !== ACTION_ACHIEVED;
}

/**
 * One objective's result for one Business Unit, saved as one
 * cfm_activityobjective row under the activity. An objective can have several
 * cards (one per BU) because the same company can pay one BU and not another.
 * The primary card's outcome / next step are also copied onto the activity
 * itself (cr18c_outcome, cfm_action, cfm_duedatenextaction), so the log,
 * filters and reports keep reading the activity as before.
 */
interface ObjectiveCard {
  /** Stable React key / primary marker — not saved. */
  key: string;
  objective: string;
  buId: string;
  outcomes: string[];
  action: string;
  dueDate: string;
  /** Next step date as it was loaded — an old past date may be kept, a newly picked one must be today or later. */
  savedDueDate?: string;
  /** Existing cfm_activityobjective id; '' for a card not saved yet. */
  savedId: string;
}
let cardSeq = 0;
function newCard(objective: string, buId: string, from?: Pick<ObjectiveCard, 'outcomes' | 'action' | 'dueDate'>): ObjectiveCard {
  return {
    key: `card${++cardSeq}`,
    objective,
    buId,
    outcomes: from ? [...from.outcomes] : [],
    action: from?.action || '',
    dueDate: from?.dueDate || '',
    savedId: '',
  };
}
/** cr18c_outcome / cfm_outcome values that are money received — only these are tied to a BU. */
const PAYMENT_OUTCOMES = ['766340000', '766340001']; // Full Payment, Partial Payment
/** A card is tied to a Business Unit only when it records a payment. */
function cardNeedsBu(card: Pick<ObjectiveCard, 'outcomes'>): boolean {
  return card.outcomes.some((o) => PAYMENT_OUTCOMES.includes(o));
}
/** The BU actually saved for a card ('' when the card has no payment outcome). */
function cardBu(card: ObjectiveCard): string {
  return cardNeedsBu(card) ? card.buId : '';
}

/** Keep the primary card if it's still there, else hand it to the first card. */
function keepPrimary(cards: ObjectiveCard[], primary: string): string {
  return cards.some((c) => c.key === primary) ? primary : cards[0]?.key || '';
}

/** A Business Unit the activity can be logged against (businessunits row). */
interface BuOption {
  id: string;
  name: string;
}
const KSA_BU_SET = new Set(KSA_BU_CODES);
function buInRegion(bu: BuOption, region: Region | null): boolean {
  if (!region) return true;
  const ksa = KSA_BU_SET.has(bu.name.trim().toUpperCase());
  return region === 'KSA' ? ksa : !ksa;
}

/** cfm_isprimary is Yes/No; the generated model types it loosely. */
function isYes(v: unknown): boolean {
  return v === true || v === 1 || v === 'true' || v === '1' || v === 'Yes';
}

// Pill tone per cr18c_outcome — reuses the shared acc-visit-status-* palette.
const OUTCOME_TONE: Record<number, 'ok' | 'info' | 'warn' | 'bad' | 'none'> = {
  766340000: 'ok', // Full Payment
  766340001: 'info', // Partial Payment
  766340002: 'bad', // No Payment
  766340003: 'none', // Just Follow-up
  766340004: 'warn', // Promise to Pay
  766340005: 'warn', // Missing Doc
  766340006: 'bad', // Escalated
};

function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A follow-through Next Action whose due date has already passed. */
function isOverdue(v: { action: number | null; dueDate: string }): boolean {
  return v.action != null && needsFollowThrough(String(v.action)) && !!v.dueDate && v.dueDate.slice(0, 10) < todayIso();
}

interface ChipOption {
  value: number | string;
  label: string;
}

/** Single-choice chip picker used across the Add/Edit Activity form. */
function ChipGroup({
  options,
  value,
  onChange,
  disabled,
  columns,
  allowClear,
}: {
  options: ChipOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  columns?: 2;
  allowClear?: boolean;
}) {
  return (
    <div className={`vis-chips${columns ? ' vis-chips-2' : ''}`} role="radiogroup">
      {options.map((o) => {
        const on = value === String(o.value);
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            className={`vis-chip${on ? ' on' : ''}`}
            onClick={() => onChange(on && allowClear ? '' : String(o.value))}
          >
            <span className="vis-chip-dot">{on && <Icon className="fa-solid fa-check" />}</span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Multi-choice chip picker — for the multi-select choice columns. */
function MultiChipGroup({
  options,
  values,
  onChange,
  columns,
}: {
  options: ChipOption[];
  values: string[];
  onChange: (values: string[]) => void;
  columns?: 2;
}) {
  return (
    <div className={`vis-chips${columns ? ' vis-chips-2' : ''}`} role="group">
      {options.map((o) => {
        const v = String(o.value);
        const on = values.includes(v);
        return (
          <button
            key={o.value}
            type="button"
            role="checkbox"
            aria-checked={on}
            className={`vis-chip${on ? ' on' : ''}`}
            onClick={() => onChange(on ? values.filter((x) => x !== v) : [...values, v])}
          >
            <span className="vis-chip-dot">{on && <Icon className="fa-solid fa-check" />}</span>
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

const VISIT_TYPE_CHIPS: ChipOption[] = [
  { value: 'single', label: 'Single' },
  { value: 'double', label: 'Double' },
];

/** Every status except Cancelled counts toward the KPI Actual. */
function countsTowardActual(status: number): boolean {
  return status !== VISIT_STATUS_CANCELLED;
}

/**
 * cfm_tagename, cfm_revisitdate and cfm_agent2 (Task Owner 2) do not exist
 * anywhere in the generated Cr301_visitsModel — this table's Code App data source was set
 * up without these columns. There is no generic-client fallback for a missing COLUMN the
 * way there was for a whole missing TABLE (Accounts' classification lookup): cr301_visits
 * IS a connected data source, so the SDK's retrieveMultipleRecordsAsync/createRecordAsync
 * will actually forward whatever raw string keys are put in `select`/the write body
 * straight to Dataverse — TypeScript just has no typed knowledge of them. These names are
 * carried over from Ref.html / user confirmation; if any is wrong the request fails fast
 * with a clear 400 rather than silently corrupting data.
 *
 * cfm_agent2's logical (attribute) name is confirmed as "cfm_agent2" — safe to select as
 * `_cfm_agent2_value`, since Dataverse attribute/logical names are always lowercase. The
 * `@odata.bind` nav-property casing is NOT confirmed, though: Dataverse preserves whatever
 * casing the maker originally typed for a lookup's schema name (e.g. cr301_salesteam binds
 * via "cr301_SalesTeam", not "cr301_salesteam"), and that can't be derived mechanically.
 * "cfm_Agent2" is used below as the best-justified guess (single word + suffix, same shape
 * as cr301_agent → cr301_Agent) — if writes to it 400, that casing is the first thing to
 * check.
 */
const TAG_COLLECTION = 766340000; // cfm_tagename — "Collection"
const AGENT2_BIND_NAV = 'cfm_Agent2'; // confirmed by the regenerated model ("cfm_Agent2@odata.bind")
const VISITS_TABLE = 'cr301_visits';
const OBJECTIVE_TABLE = 'cfm_activityobjectives';

/**
 * Bind Task Owner 2 on its own PATCH through the raw client, then re-read
 * _cfm_agent2_value to confirm it stuck. Mixing an extra @odata.bind key into
 * the typed service's create/update body can silently drop it (same issue
 * VisitPlan.tsx's bindLookups works around) — that's how Double visits were
 * ending up saved with no second owner. A 200/204 isn't proof; only the re-read is.
 */
async function bindAgent2(visitId: string, agent2Id: string): Promise<boolean> {
  try {
    const client = getClient(dataSourcesInfo);
    await client.updateRecordAsync(VISITS_TABLE, visitId, { [`${AGENT2_BIND_NAV}@odata.bind`]: `/cr301_agents(${agent2Id})` });
    const check = await Cr301_visitsService.get(visitId, { select: ['_cfm_agent2_value'] });
    return !!check.success && (check.data?._cfm_agent2_value || '').toLowerCase() === agent2Id.toLowerCase();
  } catch {
    return false;
  }
}

// Next Action Owner / Stakeholder Dealt With — nav casing confirmed by the
// regenerated model. Target tables are assumed (agents / contact persons);
// a wrong target makes the bind fail, which the re-read below catches.
const NEXT_ACTION_OWNER_BIND_NAV = 'cfm_NextActionOwner';
const STAKEHOLDER_BIND_NAV = 'cfm_Stakeholderdealtwith';
const LOCATION_REQUEST_BIND_NAV = 'cfm_LocationRequest';

/**
 * Same separate-PATCH-then-re-read approach as bindAgent2, for a lookup that
 * can also be cleared (targetId = '' unlinks it).
 */
async function bindVisitLookup(
  visitId: string,
  nav: string,
  entitySet: string,
  valueField: '_cfm_nextactionowner_value' | '_cfm_stakeholderdealtwith_value' | '_cfm_locationrequest_value',
  targetId: string
): Promise<boolean> {
  try {
    const client = getClient(dataSourcesInfo);
    await client.updateRecordAsync(VISITS_TABLE, visitId, { [`${nav}@odata.bind`]: targetId ? `/${entitySet}(${targetId})` : null });
    const check = await Cr301_visitsService.get(visitId, { select: [valueField] });
    return !!check.success && (check.data?.[valueField] || '').toLowerCase() === targetId.toLowerCase();
  } catch {
    return false;
  }
}

interface UnmappedVisitFields {
  cfm_tagename?: number;
  cfm_revisitdate?: string;
  _cfm_agent2_value?: string;
}

interface AccountOption {
  id: string;
  name: string;
  code: string;
  region: 'EG' | 'KSA' | '';
  active: boolean;
  /** Approved location used for Check In — null until a supervisor approves one. */
  location: EffectiveLocation | null;
}

interface AgentOption {
  id: string;
  name: string;
  region: 'EG' | 'KSA' | '';
  /** cr301_agents.cfm_employee (_cfm_employee_value) — the real hr_employees
   *  link Agents.tsx now binds on save. Empty for an agent that hasn't been
   *  re-saved since (or was saved before that binding existed), in which case
   *  the KPI-actual adjustment below can't be made — see adjustVisitPlanActual. */
  employeeId: string;
}

interface VisitRow {
  id: string;
  accountId: string;
  company: string;
  code: string;
  agentId: string;
  owner: string;
  agent2Id: string;
  owner2: string;
  date: string;
  createdon: string;
  isDouble: boolean;
  status: number;
  statusLabel: string;
  revisit: string;
  notes: string;
  region: 'EG' | 'KSA' | '';
  objectives: number[];
  outcomes: number[];
  action: number | null;
  dueDate: string;
  actionOwnerId: string;
  actionOwner: string;
  stakeholderId: string;
  stakeholder: string;
  /** Saved Check In — null for activities logged before Check In existed. */
  checkIn: SavedCheckIn | null;
}

interface SavedCheckIn {
  time: string;
  lat: number | null;
  lng: number | null;
  accuracy: number | null;
  proximity: number | null;
  distance: number | null;
  reason: string;
  accountLat: number | null;
  accountLng: number | null;
  version: number | null;
}

function numOrNull(v: unknown): number | null {
  return v == null || v === '' ? null : Number(v);
}

type TypeFilter = '' | 'single' | 'double';

function fmtDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

// True once local calendar "today" has moved past the local calendar day the
// visit was created on — a visit is only editable-by-date on its own creation
// day, then Visit Date locks for good. Local day, not UTC, for the same
// midnight-boundary reason as adjustVisitPlanActual's month/year read.
function isPastCreationDay(createdonIso: string): boolean {
  const created = new Date(createdonIso);
  if (Number.isNaN(created.getTime())) return false;
  const now = new Date();
  return (
    created.getFullYear() !== now.getFullYear() ||
    created.getMonth() !== now.getMonth() ||
    created.getDate() !== now.getDate()
  );
}

/** Read-only Check In on an already-saved activity, with the location snapshot used at the time. */
function SavedCheckInView({ ci }: { ci: SavedCheckIn }) {
  const at = ci.time ? new Date(ci.time) : null;
  const located = ci.lat != null && ci.lng != null;
  const flagged = !located || (ci.accuracy != null && ci.accuracy > CHECKIN_MAX_ACCURACY_M) || ci.proximity === PROXIMITY_VALUE.away;
  return (
    <div className={`ci-done${flagged ? ' ci-done-flagged' : ''}`}>
      <span className="ci-done-icon">
        <Icon className={`fa-solid ${flagged ? 'fa-flag' : 'fa-check'}`} />
      </span>
      <div className="ci-done-body">
        <div className="ci-done-title">
          Checked in{at && !Number.isNaN(at.getTime()) ? ` · ${at.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
        </div>
        <div className="ci-done-sub">
          {!located ? 'Saved without a location' : ci.distance != null ? `${fmtDistance(ci.distance)} from the account` : 'First visit with a location'}
        </div>
        <div className="ci-done-meta">
          <CheckInBadge proximity={ci.proximity} accuracy={ci.accuracy} located={located} reason={ci.reason} />
          {ci.accuracy != null && <AccuracyMeter accuracy={ci.accuracy} />}
        </div>
        <dl className="ci-saved">
          <dt>Agent GPS</dt>
          <dd>
            {located ? (
              <a href={mapsUrl(ci.lat!, ci.lng!)} target="_blank" rel="noreferrer">
                {fmtCoords(ci.lat!, ci.lng!)}
              </a>
            ) : (
              '—'
            )}
          </dd>
          <dt>Compared with</dt>
          <dd>
            {ci.accountLat != null && ci.accountLng != null ? (
              <>
                <a href={mapsUrl(ci.accountLat, ci.accountLng)} target="_blank" rel="noreferrer">
                  {fmtCoords(ci.accountLat, ci.accountLng)}
                </a>
                {ci.version != null && ` · v${ci.version}`}
              </>
            ) : (
              'No approved location at the time'
            )}
          </dd>
        </dl>
      </div>
    </div>
  );
}

interface VisitsPageProps {
  region: Region | null;
}

export default function VisitsPage({ region }: VisitsPageProps) {
  const [visits, setVisits] = useState<VisitRow[]>([]);
  const [accounts, setAccounts] = useState<AccountOption[]>([]);
  const [agents, setAgents] = useState<AgentOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('');
  // Defaults to the current month; '' means "All Months".
  const [monthFilter, setMonthFilter] = useState(() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  });
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);

  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  // Snapshot of the row being edited, so a saved date/agent change can decrement
  // the KPI week it's moving out of, not just increment the one it's moving into.
  const [editOriginal, setEditOriginal] = useState<VisitRow | null>(null);
  const [formAccountId, setFormAccountId] = useState('');
  const [companyQuery, setCompanyQuery] = useState('');
  const [companyPickerOpen, setCompanyPickerOpen] = useState(false);
  const [formAgentId, setFormAgentId] = useState('');
  const [agentQuery, setAgentQuery] = useState('');
  const [agentPickerOpen, setAgentPickerOpen] = useState(false);
  // Signed-in user — a new activity starts with them as Task Owner.
  const { user: currentUser } = useCurrentUser();
  // Set when a new-activity drawer opens; cleared once the Task Owner was
  // pre-filled, so clearing the field by hand doesn't refill it.
  const ownerAutoFill = useRef(false);
  const [formDate, setFormDate] = useState('');
  const [formStatus, setFormStatus] = useState(String(VISIT_STATUS_OPEN));
  const [formVisitType, setFormVisitType] = useState<'single' | 'double'>('single');
  const [formAgent2Id, setFormAgent2Id] = useState('');
  const [agent2Query, setAgent2Query] = useState('');
  const [agent2PickerOpen, setAgent2PickerOpen] = useState(false);
  const [formNotes, setFormNotes] = useState('');
  // Picked objectives, in pick order — each gets one result card per Business Unit.
  const [formObjectives, setFormObjectives] = useState<string[]>([]);
  const [objCards, setObjCards] = useState<ObjectiveCard[]>([]);
  const [primaryCard, setPrimaryCard] = useState('');
  // Edit mode: ids of the activity's saved objective rows (updated / deleted on Save).
  const [savedObjIds, setSavedObjIds] = useState<string[]>([]);
  // Business Units: every BU that has AR (cfm_aragings), which BUs each company
  // code has AR with, and which BUs each saved activity was logged against.
  const [businessUnits, setBusinessUnits] = useState<BuOption[]>([]);
  const [busByCompanyCode, setBusByCompanyCode] = useState<Map<string, string[]>>(new Map());
  const [busByVisit, setBusByVisit] = useState<Map<string, string[]>>(new Map());
  const [buFilter, setBuFilter] = useState('');
  const [objLoading, setObjLoading] = useState(false);
  const [objLoadError, setObjLoadError] = useState('');
  const objLoadSeq = useRef(0);
  const [formActionOwnerId, setFormActionOwnerId] = useState('');
  const [formStakeholderId, setFormStakeholderId] = useState('');
  const [stakeholdersByAccount, setStakeholdersByAccount] = useState<Map<string, Stakeholder[]>>(new Map());
  // Inline "add a new contact" panel under Stakeholder Dealt With.
  const [newShOpen, setNewShOpen] = useState(false);
  const [newShName, setNewShName] = useState('');
  const [newShRole, setNewShRole] = useState('');
  const [newShDepartment, setNewShDepartment] = useState('');
  const [newShPhone, setNewShPhone] = useState('');
  const [newShEmail, setNewShEmail] = useState('');
  const [newShError, setNewShError] = useState('');
  const [newShSaving, setNewShSaving] = useState(false);
  // Check In (section 4) — required on a new activity, read-only once saved.
  const [locationRequests, setLocationRequests] = useState<LocationRequest[]>([]);
  const [checkIn, setCheckIn] = useState<CheckInResult | null>(null);
  // Bumped to remount CheckInSection (a fresh GPS read) on Redo or a new drawer.
  const [checkInKey, setCheckInKey] = useState(0);
  // Location request this drawer raised (first location) — linked back to the activity on save.
  const [proposedRequestId, setProposedRequestId] = useState('');
  // Edit mode: the agent chose to re-take the activity's Check In (replaces the saved one on Save).
  const [recheckOpen, setRecheckOpen] = useState(false);
  const [formError, setFormError] = useState('');
  // Per-field validation messages, shown under each field instead of one banner.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  function showToast(msg: string, durationMs = 2200) {
    setToastMsg(msg);
    setToastOn(true);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastOn(false), durationMs);
  }

  async function load() {
    setLoading(true);
    setLoadError(null);
    try {
      // Every list is paged through fetchAll — a single page cut the name-sorted
      // account list off, so only companies whose names sort early (e.g. "A…")
      // could be picked once the data grew.
      const [accRows, agentRows, visitRows] = await Promise.all([
        fetchAll((skipToken) =>
          Cr301_accountsService.getAll({
            select: ['cr301_accountid', 'cr301_acccountname', 'cr301_accountcode', 'cr301_country', 'statecode', 'cr18c_latitude', 'cr18c_longitude', 'cfm_locationversion'],
            filter: COLLECTION_ACCOUNTS_FILTER,
            orderBy: ['cr301_acccountname'],
            maxPageSize: 5000,
            skipToken,
          }),
        'Could not load companies.'),
        fetchAll((skipToken) =>
          Cr301_agentsService.getAll({
            select: ['cr301_agentid', 'cr301_newcolumn', 'cr18c_area', '_cfm_employee_value'],
            filter: 'cfm_iscollection eq true',
            orderBy: ['cr301_newcolumn'],
            maxPageSize: 5000,
            skipToken,
          }),
        'Could not load task owners.'),
        fetchAll((skipToken) => Cr301_visitsService.getAll({
          select: [
            'cr301_visitid',
            'cr301_visitdate',
            'createdon',
            'cr301_visitstatus',
            'cr301_visittype',
            'cr301_notes',
            '_cr301_account_value',
            '_cr301_agent_value',
            // Not in the generated model — see the module comment above.
            'cfm_tagename',
            'cfm_revisitdate',
            '_cfm_agent2_value',
            'cr18c_objective',
            'cr18c_outcome',
            'cfm_action',
            'cfm_duedatenextaction',
            '_cfm_nextactionowner_value',
            '_cfm_stakeholderdealtwith_value',
            'cfm_checkintime',
            'cr18c_completionlatitude',
            'cr18c_completionlongitude',
            'cfm_checkinaccuracy',
            'cfm_checkinproximity',
            'cr18c_distance',
            'cfm_checkinreason',
            'cfm_checkinaccountlatitude',
            'cfm_checkinaccountlongitude',
            'cfm_checkinlocationversion',
          ],
          filter: `cfm_tagename eq ${TAG_COLLECTION}`,
          orderBy: ['cr301_visitdate desc'],
          maxPageSize: 5000,
          skipToken,
        }),
        'Could not load visits.'),
      ]);

      // Stakeholder Dealt With options only — a failure here shouldn't block the log.
      fetchStakeholdersByAccount()
        .then(setStakeholdersByAccount)
        .catch(() => setStakeholdersByAccount(new Map()));
      // Pending location requests only change the Check In wording — never block the log.
      fetchLocationRequests()
        .then(setLocationRequests)
        .catch(() => setLocationRequests([]));
      // Business Units for the objective cards, the BU column and the BU filter.
      loadBusinessUnits();

      const accountOptions: AccountOption[] = accRows.map((a) => ({
        id: a.cr301_accountid,
        name: a.cr301_acccountname || '(no name)',
        code: a.cr301_accountcode || '',
        region: a.cr301_country == null ? '' : Number(a.cr301_country) === ACCOUNT_REGION_KSA ? 'KSA' : 'EG',
        active: Number(a.statecode) === 0,
        location: effectiveLocationOf(a),
      }));
      const agentOptions: AgentOption[] = agentRows.map((a) => {
        const areaValue = a.cr18c_area == null ? null : Number(a.cr18c_area);
        return {
          id: a.cr301_agentid,
          name: a.cr301_newcolumn || '(agent)',
          region: areaValue == null ? '' : areaValue === AREA_KSA ? 'KSA' : 'EG',
          employeeId: a._cfm_employee_value || '',
        };
      });
      const accMap = new Map(accountOptions.map((a) => [a.id, a]));
      const agentMap = new Map(agentOptions.map((a) => [a.id, a]));

      const rows: VisitRow[] = visitRows.map((r) => {
        const extra = r as unknown as UnmappedVisitFields;
        const accountId = r._cr301_account_value || '';
        const agentId = r._cr301_agent_value || '';
        const agent2Id = extra._cfm_agent2_value || '';
        const acc = accMap.get(accountId);
        const agent = agentMap.get(agentId);
        const agent2 = agent2Id ? agentMap.get(agent2Id) : undefined;
        return {
          id: r.cr301_visitid,
          accountId,
          company: acc?.name || '—',
          code: acc?.code || '',
          agentId,
          owner: agent?.name || '—',
          agent2Id,
          // Formatted-value fallback: Task Owner 2 may be an agent outside the
          // collection roster loaded above, which used to show as "—" even though it's saved.
          owner2: agent2?.name || (agent2Id ? fmtVal(r, '_cfm_agent2_value') || '(agent)' : ''),
          date: r.cr301_visitdate || '',
          createdon: r.createdon || '',
          isDouble: r.cr301_visittype === VISIT_TYPE_DOUBLE,
          status: r.cr301_visitstatus ?? VISIT_STATUS_OPEN,
          statusLabel: Cr301_visitscr301_visitstatus[r.cr301_visitstatus ?? VISIT_STATUS_OPEN] || '—',
          revisit: extra.cfm_revisitdate || '',
          notes: r.cr301_notes || '',
          region: agent?.region || '',
          objectives: parseMultiChoice(r.cr18c_objective),
          outcomes: parseMultiChoice(r.cr18c_outcome),
          action: r.cfm_action ?? null,
          dueDate: r.cfm_duedatenextaction || '',
          actionOwnerId: r._cfm_nextactionowner_value || '',
          actionOwner: r._cfm_nextactionowner_value
            ? agentMap.get(r._cfm_nextactionowner_value)?.name || fmtVal(r, '_cfm_nextactionowner_value')
            : '',
          stakeholderId: r._cfm_stakeholderdealtwith_value || '',
          stakeholder: r._cfm_stakeholderdealtwith_value ? fmtVal(r, '_cfm_stakeholderdealtwith_value') : '',
          checkIn:
            r.cfm_checkintime || r.cfm_checkinproximity != null
              ? {
                  time: r.cfm_checkintime || '',
                  lat: numOrNull(r.cr18c_completionlatitude),
                  lng: numOrNull(r.cr18c_completionlongitude),
                  accuracy: numOrNull(r.cfm_checkinaccuracy),
                  proximity: numOrNull(r.cfm_checkinproximity),
                  distance: numOrNull(r.cr18c_distance),
                  reason: r.cfm_checkinreason || '',
                  accountLat: numOrNull(r.cfm_checkinaccountlatitude),
                  accountLng: numOrNull(r.cfm_checkinaccountlongitude),
                  version: numOrNull(r.cfm_checkinlocationversion),
                }
              : null,
        };
      });

      setAccounts(accountOptions);
      setAgents(agentOptions);
      setVisits(rows);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  /**
   * BU picker options come from cfm_aragings: its cfm_type lookup points at
   * businessunits, and each company code has one AR row per BU it deals with —
   * those BUs are offered first on a company's cards. Activity → BU links come
   * from the saved cfm_activityobjective rows. Failures here never block the log.
   */
  function mergeBuNames(names: Map<string, string>) {
    setBusinessUnits((prev) => {
      const missing = Array.from(names.entries()).filter(([id]) => !prev.some((b) => b.id === id));
      if (!missing.length) return prev;
      return [...prev, ...missing.map(([id, name]) => ({ id, name }))].sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  async function loadBusinessUnits() {
    try {
      const arRows = await fetchAll(
        (skipToken) =>
          Cfm_aragingsService.getAll({ select: ['cfm_companycode', '_cfm_type_value'], filter: 'statecode eq 0 and _cfm_type_value ne null', maxPageSize: 5000, skipToken }),
        'Could not load business units.'
      );
      const names = new Map<string, string>();
      const byCode = new Map<string, Set<string>>();
      arRows.forEach((r) => {
        const buId = r._cfm_type_value || '';
        if (!buId) return;
        if (!names.has(buId)) names.set(buId, fmtVal(r, '_cfm_type_value') || '(BU)');
        const code = (r.cfm_companycode || '').trim().toUpperCase();
        if (!code) return;
        const set = byCode.get(code) || new Set<string>();
        set.add(buId);
        byCode.set(code, set);
      });
      setBusinessUnits(
        Array.from(names.entries())
          .map(([id, name]) => ({ id, name }))
          .sort((a, b) => a.name.localeCompare(b.name))
      );
      setBusByCompanyCode(new Map(Array.from(byCode.entries()).map(([k, v]) => [k, Array.from(v)])));
    } catch {
      setBusinessUnits([]);
      setBusByCompanyCode(new Map());
    }
    try {
      const objRows = await fetchAll(
        (skipToken) =>
          Cfm_activityobjectivesService.getAll({
            select: ['_cfm_activity_value', '_cfm_businessunit_value'],
            filter: 'statecode eq 0 and _cfm_businessunit_value ne null',
            maxPageSize: 5000,
            skipToken,
          }),
        'Could not load activity business units.'
      );
      const byVisit = new Map<string, string[]>();
      const seenNames = new Map<string, string>();
      objRows.forEach((r) => {
        const visitId = r._cfm_activity_value || '';
        const buId = r._cfm_businessunit_value || '';
        if (!visitId || !buId) return;
        const list = byVisit.get(visitId) || [];
        if (!list.includes(buId)) list.push(buId);
        byVisit.set(visitId, list);
        if (!seenNames.has(buId)) seenNames.set(buId, fmtVal(r, '_cfm_businessunit_value') || '(BU)');
      });
      setBusByVisit(byVisit);
      // A BU an activity was saved against but that has no AR row any more still needs a name.
      mergeBuNames(seenNames);
    } catch {
      setBusByVisit(new Map());
    }
  }

  useEffect(() => {
    load();
  }, []);

  const monthOptions = useMemo(() => {
    const seen = new Map<string, string>();
    visits.forEach((v) => {
      if (!v.date) return;
      const d = new Date(v.date);
      if (Number.isNaN(d.getTime())) return;
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!seen.has(key)) {
        seen.set(key, d.toLocaleDateString(undefined, { year: 'numeric', month: 'long' }));
      }
    });
    // Always offer the current month so the default selection shows in the dropdown.
    const now = new Date();
    const curKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    if (!seen.has(curKey)) seen.set(curKey, now.toLocaleDateString(undefined, { year: 'numeric', month: 'long' }));
    return Array.from(seen.entries())
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([value, label]) => ({ value, label }));
  }, [visits]);

  const view = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = visits.filter((v) => {
      if (q && !`${v.owner} ${v.owner2} ${v.company} ${v.code} ${v.notes}`.toLowerCase().includes(q)) return false;
      if (statusFilter && String(v.status) !== statusFilter) return false;
      if (typeFilter === 'single' && v.isDouble) return false;
      if (typeFilter === 'double' && !v.isDouble) return false;
      if (monthFilter && v.date.slice(0, 7) !== monthFilter) return false;
      if (buFilter && !(busByVisit.get(v.id) || []).includes(buFilter)) return false;
      if (dateFrom && (!v.date || v.date.slice(0, 10) < dateFrom)) return false;
      if (dateTo && (!v.date || v.date.slice(0, 10) > dateTo)) return false;
      // App-wide Region toggle (Layout header) — unset region on a visit's
      // owner counts as Egypt, same "everything else is Egypt" convention
      // useRegion.ts uses for BUs.
      if (region && (region === 'KSA' ? v.region !== 'KSA' : v.region === 'KSA')) return false;
      return true;
    });
    return [...matches].sort((a, b) => b.createdon.localeCompare(a.createdon));
  }, [visits, query, statusFilter, typeFilter, monthFilter, buFilter, busByVisit, dateFrom, dateTo, region]);

  const buNameById = useMemo(() => new Map(businessUnits.map((b) => [b.id, b.name])), [businessUnits]);
  const regionBuOptions = useMemo(() => businessUnits.filter((b) => buInRegion(b, region)), [businessUnits, region]);
  function buNamesOf(visitId: string): string[] {
    return (busByVisit.get(visitId) || []).map((id) => buNameById.get(id) || '(BU)').sort();
  }
  /** BUs the company has AR with ('' when it has none on record). */
  function companyBuIds(accountId: string): string[] {
    const code = (accounts.find((a) => a.id === accountId)?.code || '').trim().toUpperCase();
    return code ? busByCompanyCode.get(code) || [] : [];
  }
  /** A new card's BU: the company's only BU, else left for the agent to pick. */
  function defaultBuFor(accountId: string): string {
    const ids = companyBuIds(accountId);
    return ids.length === 1 ? ids[0] : '';
  }

  // Add/Edit Visit drawer's Company Name / Task Owner pickers — same App-wide
  // Region toggle convention as the table above (unset region counts as Egypt).
  // Only active accounts can be picked; inactive ones stay in `accounts` so older visits keep their company name.
  const regionAccountOptions = useMemo(
    () =>
      accounts.filter(
        (a) => a.active && (!region || (region === 'KSA' ? a.region === 'KSA' : a.region !== 'KSA'))
      ),
    [accounts, region]
  );
  const regionAgentOptions = useMemo(
    () => (!region ? agents : agents.filter((a) => (region === 'KSA' ? a.region === 'KSA' : a.region !== 'KSA'))),
    [agents, region]
  );

  function resetNewStakeholder() {
    setNewShOpen(false);
    setNewShName('');
    setNewShRole('');
    setNewShDepartment('');
    setNewShPhone('');
    setNewShEmail('');
    setNewShError('');
  }

  /** Creates a contact on the picked company, reloads the list, and selects it. */
  async function handleAddStakeholder() {
    if (!formAccountId) return;
    const name = newShName.trim();
    const phone = newShPhone.trim();
    const email = newShEmail.trim();
    if (!name) return setNewShError('Name is required.');
    if (!newShRole) return setNewShError('Role is required.');
    if (!newShDepartment) return setNewShError('Department is required.');
    if (!phone) return setNewShError('Phone is required.');
    if (!PHONE_PATTERN.test(phone)) return setNewShError('Phone number looks invalid — use digits, spaces, dashes and an optional leading +.');
    if (email && !EMAIL_PATTERN.test(email)) return setNewShError('Email address looks invalid.');
    setNewShSaving(true);
    setNewShError('');
    try {
      const accountId = formAccountId;
      const newId = await createStakeholder(accountId, {
        name,
        role: parseInt(newShRole, 10),
        department: parseInt(newShDepartment, 10),
        phone,
        email,
      });
      const map = await fetchStakeholdersByAccount().catch(() => null);
      if (map) setStakeholdersByAccount(map);
      // Fall back to a name match if the create response didn't carry the id.
      const pickedId = newId || map?.get(accountId)?.find((s) => s.name === name)?.id || '';
      if (pickedId) {
        setFormStakeholderId(pickedId);
        clearFieldError('stakeholder');
      }
      resetNewStakeholder();
      showToast('Contact added');
    } catch (e) {
      setNewShError(e instanceof Error ? e.message : String(e));
    } finally {
      setNewShSaving(false);
    }
  }

  /** Searchable Company Name picker — same style/behavior as Task Owner below. */
  function companyMatches(q: string): AccountOption[] {
    const query = q.trim().toLowerCase();
    if (!query) return regionAccountOptions;
    return regionAccountOptions.filter((a) => `${a.name} ${a.code}`.toLowerCase().includes(query));
  }
  function pickCompany(a: AccountOption) {
    if (a.id !== formAccountId) {
      setFormStakeholderId('');
      resetNewStakeholder();
      setCheckIn(null);
    }
    setFormAccountId(a.id);
    setCompanyQuery(a.name);
    setCompanyPickerOpen(false);
    // A company with a single BU fills it in on any card still waiting for one.
    const onlyBu = defaultBuFor(a.id);
    if (onlyBu) setObjCards((prev) => prev.map((c) => (c.buId ? c : { ...c, buId: onlyBu })));
  }

  /** Searchable Task Owner / Task Owner 2 pickers — shows the full (region-
   * scoped) roster right away, filtering as the user types. */
  function agentMatches(q: string): AgentOption[] {
    const query = q.trim().toLowerCase();
    if (!query) return regionAgentOptions;
    return regionAgentOptions.filter((a) => a.name.toLowerCase().includes(query));
  }
  function pickAgent(a: AgentOption) {
    setFormAgentId(a.id);
    setAgentQuery(a.name);
    setAgentPickerOpen(false);
  }
  // New activity: pre-select the signed-in user's own agent record as Task
  // Owner (prefer one in the current region). Runs again once the user / agent
  // lists finish loading if the drawer was opened before they arrived.
  useEffect(() => {
    if (!drawerOpen || editId || !ownerAutoFill.current || !currentUser || !agents.length) return;
    ownerAutoFill.current = false;
    if (formAgentId || agentQuery) return;
    const mine = currentUser.agentIds;
    const me = regionAgentOptions.find((a) => mine.includes(a.id)) || agents.find((a) => mine.includes(a.id));
    if (me) {
      setFormAgentId(me.id);
      setAgentQuery(me.name);
    }
  }, [drawerOpen, editId, currentUser, agents, regionAgentOptions, formAgentId, agentQuery]);

  function pickAgent2(a: AgentOption) {
    setFormAgent2Id(a.id);
    setAgent2Query(a.name);
    setAgent2PickerOpen(false);
  }

  useEffect(() => {
    setPage(1);
  }, [query, statusFilter, typeFilter, monthFilter, buFilter, dateFrom, dateTo, region]);

  const totalPages = Math.max(1, Math.ceil(view.length / pageSize));
  const clampedPage = Math.min(page, totalPages);
  const pageRows = view.slice((clampedPage - 1) * pageSize, (clampedPage - 1) * pageSize + pageSize);

  const kpis = useMemo(() => {
    const uniqueCompanies = new Set(view.filter((v) => v.accountId).map((v) => v.accountId)).size;
    const open = view.filter((v) => v.status === VISIT_STATUS_OPEN).length;
    const completed = view.filter((v) => v.status === 983080001).length;
    const overdue = view.filter(isOverdue).length;
    return { total: view.length, uniqueCompanies, open, completed, overdue };
  }, [view]);

  const selectedAccount = useMemo(() => accounts.find((a) => a.id === formAccountId) || null, [accounts, formAccountId]);
  const pendingRequests = useMemo(() => pendingByAccount(locationRequests), [locationRequests]);
  const accountStakeholders = useMemo(
    () => (formAccountId ? stakeholdersByAccount.get(formAccountId) || [] : []),
    [stakeholdersByAccount, formAccountId]
  );
  // Visit Date stays editable on the day the visit was created, then locks —
  // never locked for a brand-new (not-yet-saved) visit.
  const visitDateLocked = !!editId && !!editOriginal?.createdon && isPastCreationDay(editOriginal.createdon);
  // Task Owner 2 locks once saved, but stays pickable on a Double visit that
  // was saved without one, so those records can be repaired.
  const agent2Locked = !!editId && !!editOriginal?.agent2Id;

  function openDrawer(row?: VisitRow) {
    setFormError('');
    setFieldErrors({});
    setEditOriginal(row || null);
    if (row) {
      ownerAutoFill.current = false;
      setEditId(row.id);
      setFormAccountId(row.accountId);
      setCompanyQuery(row.company);
      setFormAgentId(row.agentId);
      setAgentQuery(row.owner);
      setFormDate(row.date ? row.date.substring(0, 10) : '');
      setFormStatus(String(row.status));
      setFormVisitType(row.isDouble ? 'double' : 'single');
      setFormAgent2Id(row.agent2Id);
      setAgent2Query(row.owner2);
      setFormNotes(row.notes);
      // Activities logged before per-objective results existed: every objective
      // starts from the activity's one shared outcome / next step (BU still to
      // pick). Replaced by the saved rows (if any) once loadActivityObjectives returns.
      const shared = {
        outcomes: row.outcomes.map(String),
        action: row.action == null ? '' : String(row.action),
        dueDate: row.dueDate ? row.dueDate.substring(0, 10) : '',
      };
      const objectives = row.objectives.map(String);
      const buId = defaultBuFor(row.accountId);
      const cards = objectives.map((o) => ({ ...newCard(o, buId, shared), savedDueDate: shared.dueDate }));
      setFormObjectives(objectives);
      setObjCards(cards);
      setPrimaryCard(cards[0]?.key || '');
      setSavedObjIds([]);
      loadActivityObjectives(row.id);
      setFormActionOwnerId(row.actionOwnerId);
      setFormStakeholderId(row.stakeholderId);
    } else {
      setEditId(null);
      setFormAccountId('');
      setCompanyQuery('');
      setFormAgentId('');
      setAgentQuery('');
      ownerAutoFill.current = true;
      setFormDate(new Date().toISOString().substring(0, 10));
      setFormStatus(String(VISIT_STATUS_OPEN));
      setFormVisitType('single');
      setFormAgent2Id('');
      setAgent2Query('');
      setFormNotes('');
      objLoadSeq.current++;
      setObjLoading(false);
      setObjLoadError('');
      setFormObjectives([]);
      setObjCards([]);
      setPrimaryCard('');
      setSavedObjIds([]);
      setFormActionOwnerId('');
      setFormStakeholderId('');
    }
    resetNewStakeholder();
    setCheckIn(null);
    setCheckInKey((k) => k + 1);
    setProposedRequestId('');
    setRecheckOpen(false);
    setCompanyPickerOpen(false);
    setAgentPickerOpen(false);
    setAgent2PickerOpen(false);
    setDrawerOpen(true);
  }

  function closeDrawer() {
    setDrawerOpen(false);
  }

  /** Load the edited activity's cfm_activityobjective rows into the form. */
  async function loadActivityObjectives(visitId: string) {
    const seq = ++objLoadSeq.current;
    setObjLoading(true);
    setObjLoadError('');
    try {
      const res = await Cfm_activityobjectivesService.getAll({
        select: [
          'cfm_activityobjectiveid',
          'cfm_objective',
          '_cfm_businessunit_value',
          'cfm_outcome',
          'cfm_nextaction',
          'cfm_nextactiondate',
          'cfm_isprimary',
        ],
        filter: `_cfm_activity_value eq ${visitId} and statecode eq 0`,
      });
      if (seq !== objLoadSeq.current) return;
      if (!res.success) throw new Error(operationErrorMessage(res.error, 'Could not load this activity’s objectives.'));
      const rows = res.data || [];
      setSavedObjIds(rows.map((r) => r.cfm_activityobjectiveid));
      if (!rows.length) return; // logged before per-objective results — keep the shared values
      const names = new Map<string, string>();
      rows.forEach((r) => {
        if (r._cfm_businessunit_value) names.set(r._cfm_businessunit_value, fmtVal(r, '_cfm_businessunit_value') || '(BU)');
      });
      mergeBuNames(names);
      const order = OBJECTIVE_OPTIONS.map((o) => String(o.value));
      // cfm_objective is multi-select (read back as "1"); each row holds one objective.
      const objectiveOf = (r: { cfm_objective?: unknown }) => String(parseMultiChoice(r.cfm_objective)[0] ?? '');
      const sorted = rows
        .filter((r) => objectiveOf(r) !== '')
        .sort(
          (a, b) =>
            order.indexOf(objectiveOf(a)) - order.indexOf(objectiveOf(b)) ||
            (names.get(a._cfm_businessunit_value || '') || '').localeCompare(names.get(b._cfm_businessunit_value || '') || '')
        );
      let primary = '';
      const cards = sorted.map((r) => {
        const card: ObjectiveCard = {
          ...newCard(objectiveOf(r), r._cfm_businessunit_value || ''),
          outcomes: parseMultiChoice(r.cfm_outcome).map(String),
          action: r.cfm_nextaction == null ? '' : String(r.cfm_nextaction),
          dueDate: r.cfm_nextactiondate ? r.cfm_nextactiondate.substring(0, 10) : '',
          savedDueDate: r.cfm_nextactiondate ? r.cfm_nextactiondate.substring(0, 10) : '',
          savedId: r.cfm_activityobjectiveid,
        };
        if (!primary && isYes(r.cfm_isprimary)) primary = card.key;
        return card;
      });
      setFormObjectives(order.filter((o) => cards.some((c) => c.objective === o)));
      setObjCards(cards);
      setPrimaryCard(primary || cards[0]?.key || '');
    } catch (e) {
      if (seq === objLoadSeq.current) setObjLoadError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === objLoadSeq.current) setObjLoading(false);
    }
  }

  /** Cards follow the picked objectives: new objective → one card, un-picked → its cards go. */
  function changeObjectives(vals: string[]) {
    const kept = objCards.filter((c) => vals.includes(c.objective));
    vals.forEach((v) => {
      if (!kept.some((c) => c.objective === v)) kept.push(newCard(v, defaultBuFor(formAccountId)));
    });
    const next = vals.flatMap((v) => kept.filter((c) => c.objective === v));
    setFormObjectives(vals);
    setObjCards(next);
    // First card is primary; removing the primary hands it to the first remaining one.
    setPrimaryCard(keepPrimary(next, primaryCard));
    clearFieldError('objective');
  }

  function removeCard(key: string) {
    const next = objCards.filter((c) => c.key !== key);
    setObjCards(next);
    setPrimaryCard(keepPrimary(next, primaryCard));
  }

  function updateCard(key: string, patch: Partial<ObjectiveCard>) {
    setObjCards((prev) => prev.map((c) => (c.key === key ? { ...c, ...patch } : c)));
  }

  /**
   * Make the activity's cfm_activityobjective rows match the cards: update the
   * saved ones, create new ones, delete rows whose card was removed.
   * Returns the errors of any failed writes (the activity itself is already saved).
   *
   * Plain fields go through the generated service and the lookups (Activity,
   * Business Unit) are bound separately through the raw client afterwards —
   * mixing @odata.bind keys into a generated-service write drops the whole
   * write (same split as VisitPlan.tsx's bindLookups).
   */
  async function syncActivityObjectives(visitId: string): Promise<string[]> {
    const errors: string[] = [];
    const client = getClient(dataSourcesInfo);
    for (const card of objCards) {
      const objectiveLabel = optionLabel(OBJECTIVE_OPTIONS, Number(card.objective)) || 'Objective';
      const buId = cardBu(card);
      const buName = buId ? buNameById.get(buId) || '' : '';
      const fields: Record<string, unknown> = {
        cfm_name: buName ? `${objectiveLabel} – ${buName}` : objectiveLabel,
        // Multi-select column (shares the global objective choice) — written as text, one value per row.
        cfm_objective: String(card.objective),
        cfm_outcome: toMultiChoice(OUTCOME_OPTIONS, card.outcomes.map(Number)),
        cfm_nextaction: card.action ? Number(card.action) : null,
        cfm_nextactiondate: needsFollowThrough(card.action) && card.dueDate ? new Date(card.dueDate).toISOString() : null,
        cfm_isprimary: card.key === primaryCard,
      };
      const cardName = fields.cfm_name as string;
      try {
        let rowId = card.savedId;
        const binds: Record<string, string | null> = {};
        if (rowId) {
          const res = await Cfm_activityobjectivesService.update(
            rowId,
            fields as unknown as Partial<Omit<Cfm_activityobjectivesBase, 'cfm_activityobjectiveid'>>
          );
          if (!res.success) throw new Error(operationErrorMessage(res.error, 'Could not update it.'));
          // No payment any more → clear the BU it was saved with.
          binds['cfm_BusinessUnit@odata.bind'] = buId ? `/businessunits(${buId})` : null;
        } else {
          const res = await Cfm_activityobjectivesService.create(fields as unknown as Omit<Cfm_activityobjectivesBase, 'cfm_activityobjectiveid'>);
          if (!res.success) throw new Error(operationErrorMessage(res.error, 'Could not create it.'));
          rowId = (res.data as unknown as { cfm_activityobjectiveid?: string })?.cfm_activityobjectiveid || '';
          if (!rowId) throw new Error('It was created but no id came back, so it could not be linked to the activity.');
          binds['cfm_Activity@odata.bind'] = `/${VISITS_TABLE}(${visitId})`;
          if (buId) binds['cfm_BusinessUnit@odata.bind'] = `/businessunits(${buId})`;
        }
        const bound = await client.updateRecordAsync(OBJECTIVE_TABLE, rowId, binds);
        if (!bound.success) throw new Error(operationErrorMessage(bound.error, 'Could not link it to the activity / business unit.'));
      } catch (e) {
        errors.push(`${cardName}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const keptIds = new Set(objCards.map((c) => c.savedId).filter(Boolean));
    for (const id of savedObjIds.filter((x) => !keptIds.has(x))) {
      try {
        await Cfm_activityobjectivesService.delete(id);
      } catch (e) {
        errors.push(`Removing an objective: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return errors;
  }

  function clearFieldError(field: string) {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
  }

  async function handleSave() {
    const isDouble = formVisitType === 'double';
    const errors: Record<string, string> = {};
    if (!formAccountId) errors.company = 'Pick a company.';
    if (!formAgentId) errors.agent = 'Pick the task owner.';
    if (isDouble && !formAgent2Id) errors.agent2 = 'A double activity needs a second task owner.';
    else if (isDouble && formAgentId === formAgent2Id) errors.agent2 = 'Must be different from the task owner.';
    if (parseInt(formStatus, 10) !== VISIT_STATUS_OPEN && !formDate) errors.date = 'Required once the status is no longer Open.';
    else if (!visitDateLocked && formDate && formDate > todayIso()) errors.date = 'Activity Date cannot be in the future.';
    if (!formObjectives.length) errors.objective = 'Choose at least one objective.';
    else if (objLoading) errors.objective = 'Still loading this activity’s objectives — try again in a moment.';
    else if (objLoadError) errors.objective = `${objLoadError} Close and reopen the activity before saving.`;
    objCards.forEach((c, idx) => {
      const needsBu = cardNeedsBu(c);
      // Same objective + same BU (or both without one) on two cards is the same result twice.
      const duplicate = objCards.some((o, j) => j < idx && o.objective === c.objective && cardBu(o) === cardBu(c));
      if (!c.outcomes.length) errors[`card-${c.key}-outcome`] = 'Choose an outcome.';
      else if (needsBu && !c.buId) errors[`card-${c.key}-bu`] = 'Pick the business unit that received the payment.';
      else if (duplicate && needsBu) errors[`card-${c.key}-bu`] = 'This business unit is already on another card for this objective.';
      else if (duplicate)
        errors[`card-${c.key}-outcome`] = 'Another card for this objective has no business unit — pick a payment outcome with a BU, or remove this card.';
      if (!c.action) errors[`card-${c.key}-action`] = 'Choose the next action.';
      else if (needsFollowThrough(c.action) && !c.dueDate) errors[`card-${c.key}-date`] = 'Pick the next action date.';
      else if (needsFollowThrough(c.action) && c.dueDate < todayIso() && c.dueDate !== c.savedDueDate)
        errors[`card-${c.key}-date`] = 'The next action date must be today or later.';
    });
    if (!formStakeholderId) errors.stakeholder = formAccountId ? 'Choose who you dealt with.' : 'Pick a company first.';
    if (!editId && !checkIn) errors.checkin = 'Check In before saving the activity.';
    setFieldErrors(errors);
    const firstInvalid = Object.keys(errors)[0];
    if (firstInvalid) {
      setFormError('');
      document.querySelector(`[data-field="${firstInvalid}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    // The activity carries the primary objective's outcome / next step. Owner is
    // one per activity and is dropped (and unlinked) once no objective needs it.
    const primary = objCards.find((c) => c.key === primaryCard) || objCards[0];
    const action = primary?.action || '';
    const followThrough = needsFollowThrough(action);
    const actionOwnerId = objCards.some((c) => needsFollowThrough(c.action)) ? formActionOwnerId : '';

    setSaving(true);
    setFormError('');
    try {
      const body: Record<string, unknown> = {
        'cr301_Account@odata.bind': `/cr301_accounts(${formAccountId})`,
        'cr301_Agent@odata.bind': `/cr301_agents(${formAgentId})`,
        cr301_visittype: isDouble ? VISIT_TYPE_DOUBLE : VISIT_TYPE_SINGLE,
        cr301_visitdate: formDate ? new Date(formDate).toISOString() : null,
        // Planned Visit Date has no field of its own in this form — it just mirrors
        // Visit Date on every save, per user confirmation.
        cr301_plannedvisitdate: formDate ? new Date(formDate).toISOString() : null,
        cr301_visitstatus: parseInt(formStatus, 10),
        cr301_notes: formNotes.trim() || null,
        // Not in the generated model — see the module comment above.
        cfm_tagename: TAG_COLLECTION,
        // Multi-select choices — written as "1,3".
        cr18c_objective: toMultiChoice(OBJECTIVE_OPTIONS, formObjectives.map(Number)),
        cr18c_outcome: toMultiChoice(OUTCOME_OPTIONS, (primary?.outcomes || []).map(Number)),
        cfm_action: action ? parseInt(action, 10) : null,
        cfm_duedatenextaction: followThrough && primary?.dueDate ? new Date(primary.dueDate).toISOString() : null,
      };
      // Check In is captured on create; on edit it is only rewritten when the agent
      // re-took it ("Update check-in location"). The account's approved location is
      // copied in as a snapshot so this record stays as it was even after the
      // account's location is changed. The account itself is never touched here.
      if (checkIn) {
        Object.assign(body, {
          cfm_checkintime: checkIn.confirmedAt,
          // No location / low accuracy are saved (with the agent's reason) rather than
          // blocking the save — the reason, the null proximity and the stored accuracy flag them.
          cr18c_completionlatitude: checkIn.gps?.lat ?? null,
          cr18c_completionlongitude: checkIn.gps?.lng ?? null,
          cfm_checkinaccuracy: checkIn.gps ? Math.round(checkIn.gps.accuracy) : null,
          cfm_checkinproximity: checkIn.proximity
            ? PROXIMITY_VALUE[checkIn.proximity]
            : checkIn.gps && checkIn.gps.accuracy <= CHECKIN_MAX_ACCURACY_M && !checkIn.snapshot
              ? PROXIMITY_FIRST_LOCATION
              : null,
          cr18c_distance: checkIn.distance == null ? null : Math.round(checkIn.distance),
          cfm_checkinreason: checkIn.reason || null,
          cfm_checkinaccountlatitude: checkIn.snapshot?.lat ?? null,
          cfm_checkinaccountlongitude: checkIn.snapshot?.lng ?? null,
          cfm_checkinlocationversion: checkIn.snapshot?.version ?? null,
        });
      }
      // Task Owner 2 is NOT put in this body — it's bound separately below
      // (see bindAgent2). Visit Type can't change on edit, so there's no unlink case.

      let result;
      if (editId) {
        result = await Cr301_visitsService.update(editId, body as Partial<Omit<Cr301_visitsBase, 'cr301_visitid'>>);
      } else {
        result = await Cr301_visitsService.create(body as unknown as Omit<Cr301_visitsBase, 'cr301_visitid'>);
      }
      if (!result.success) {
        throw new Error(operationErrorMessage(result.error, 'Save failed.'));
      }

      const visitId = editId || result.data?.cr301_visitid || '';
      let agent2Saved = true;
      if (isDouble && formAgent2Id && formAgent2Id !== editOriginal?.agent2Id) {
        agent2Saved = !!visitId && (await bindAgent2(visitId, formAgent2Id));
      }
      const lookupNotes: string[] = [];
      const objErrors = visitId ? await syncActivityObjectives(visitId) : [];
      if (objErrors.length) {
        lookupNotes.push(`objective results not saved (${objErrors.join(' | ')}) — open the activity and save again`);
      }
      // First-location activity: link it to the account's pending location request,
      // and the request back to it when this activity is the one that raised it.
      if (visitId && checkIn && !checkIn.snapshot) {
        const requestId = pendingRequests.get(formAccountId)?.id || checkIn.requestId || proposedRequestId;
        if (requestId) {
          const ok = await bindVisitLookup(visitId, LOCATION_REQUEST_BIND_NAV, 'cfm_accountlocationrequests', '_cfm_locationrequest_value', requestId);
          if (!ok) lookupNotes.push('the location request could not be linked');
          if (requestId === proposedRequestId) await linkRequestToVisit(requestId, visitId);
        }
      }
      if (visitId && actionOwnerId !== (editOriginal?.actionOwnerId || '')) {
        const ok = await bindVisitLookup(visitId, NEXT_ACTION_OWNER_BIND_NAV, 'cr301_agents', '_cfm_nextactionowner_value', actionOwnerId);
        if (!ok) lookupNotes.push('Next Action Owner could not be saved');
      }
      if (visitId && formStakeholderId !== (editOriginal?.stakeholderId || '')) {
        const ok = await bindVisitLookup(visitId, STAKEHOLDER_BIND_NAV, 'cr301_contactpersons', '_cfm_stakeholderdealtwith_value', formStakeholderId);
        if (!ok) lookupNotes.push('Stakeholder Dealt With could not be saved');
      }

      // Four directions now, not two: creating an (active) visit increments its
      // week's Actual; editing its task owner(s) while it stays active moves
      // the count across owners; and — the piece that was missing — flipping
      // Visit Status to/from Cancelled gives the count back / re-adds it,
      // since a cancelled visit never really happened. The reference date is
      // the visit's own createdon (system timestamp), not the user-entered
      // Visit Date — see adjustVisitPlanActual's doc comment for why, and it's
      // immutable, so editing an existing visit can only ever change WHICH
      // owner(s)/whether it counts, never WHICH week. A failure/no-match here
      // never undoes the fact that the visit itself already saved fine — the
      // outcome is surfaced in the toast, not swallowed.
      //
      // Adjustments run ONE AT A TIME (not Promise.all) — a Double Visit's two
      // owners can end up resolving to the same employee (e.g. two agents
      // mistakenly linked to the same hr_employees record), and running their
      // adjustVisitPlanActual calls concurrently is a lost-update race: both
      // read the week's current cfm_actual before either writes back, so two
      // +1's land as only +1 overall. Sequential awaits close that window —
      // each call's read only ever sees the previous call's write.
      const adjustNotes: string[] = [];
      // The create response doesn't always carry createdon — when it's missing,
      // "now" is the creation timestamp to within the round-trip, so use that
      // rather than silently skipping the adjustment.
      const referenceDateIso = editId ? editOriginal?.createdon || '' : result.data?.createdon || new Date().toISOString();
      if (!referenceDateIso) {
        adjustNotes.push('the activity has no logged date to match a plan week');
      } else {
        const toAdjustTargets = (ids: string[]) =>
          ids
            .filter(Boolean)
            .map((id) => agents.find((a) => a.id === id))
            .filter((a): a is AgentOption => !!a);
        const applyAdjustments = async (targets: AgentOption[], delta: 1 | -1): Promise<AdjustOutcome[]> => {
          const results: AdjustOutcome[] = [];
          for (const a of targets) {
            results.push(await adjustVisitPlanActual(a.name, a.employeeId, referenceDateIso, delta));
          }
          return results;
        };
        // Only count Task Owner 2 if the link actually landed — otherwise the
        // KPI would say they did a visit the record doesn't show.
        const newAgents = toAdjustTargets([formAgentId, isDouble && agent2Saved ? formAgent2Id : '']);
        const newCounts = countsTowardActual(parseInt(formStatus, 10));
        const outcomes: AdjustOutcome[] = [];
        if (!editId) {
          // A visit created directly as Cancelled never counted in the first place.
          if (newCounts) {
            outcomes.push(...(await applyAdjustments(newAgents, 1)));
          }
        } else if (editOriginal) {
          const oldAgents = toAdjustTargets([editOriginal.agentId, editOriginal.isDouble ? editOriginal.agent2Id : '']);
          const oldCounts = countsTowardActual(editOriginal.status);
          const sameAgents =
            JSON.stringify([...oldAgents.map((a) => a.id)].sort()) === JSON.stringify([...newAgents.map((a) => a.id)].sort());
          if (oldCounts && !newCounts) {
            // Just cancelled — give back whatever it was counted toward.
            outcomes.push(...(await applyAdjustments(oldAgents, -1)));
          } else if (!oldCounts && newCounts) {
            // Un-cancelled — count it now, toward its current owner(s).
            outcomes.push(...(await applyAdjustments(newAgents, 1)));
          } else if (oldCounts && newCounts && !sameAgents) {
            // Stayed active/counted, owners changed — move the count across owners.
            outcomes.push(...(await applyAdjustments(oldAgents, -1)));
            outcomes.push(...(await applyAdjustments(newAgents, 1)));
          }
          // else: stayed Cancelled, or stayed active/counted with the same owners — no change.
        }
        adjustNotes.push(...outcomes.map(describeAdjustOutcome).filter((n): n is string => n !== null));
      }

      if (!agent2Saved) {
        adjustNotes.unshift('Task Owner 2 could not be linked — open the activity and pick Task Owner 2 again');
      }

      setDrawerOpen(false);
      if (adjustNotes.length) {
        const extra = lookupNotes.length ? ` ${lookupNotes.join('; ')}.` : '';
        showToast(`${editId ? 'Activity updated' : 'Activity recorded'} — KPI actual not updated (${adjustNotes.join('; ')}).${extra}`, 6000);
      } else if (lookupNotes.length) {
        showToast(`${editId ? 'Activity updated' : 'Activity recorded'} — ${lookupNotes.join('; ')}.`, 6000);
      } else {
        showToast(editId ? (checkIn ? 'Activity updated — check-in location updated' : 'Activity updated') : 'Activity recorded');
      }
      await load();
    } catch (e) {
      setFormError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  function exportCsv() {
    const header = [
      'Task Owner',
      'Task Owner 2',
      'Company',
      'Company Code',
      'Business Units',
      'Activity Date',
      'Activity Status',
      'Activity Type',
      'Objective',
      'Outcome',
      'Next Action',
      'Next Action Due Date',
      'Next Action Owner',
      'Stakeholder Dealt With',
      'Revisit Date',
      'Comments',
      'Created On',
      'Region',
      'Check-In Proximity',
      'Check-In Distance (m)',
      'Check-In Reason',
    ];
    const rows = view.map((v) => [
      v.owner,
      v.owner2,
      v.company,
      v.code,
      buNamesOf(v.id).join(', '),
      fmtDate(v.date),
      v.statusLabel,
      v.isDouble ? 'Double' : 'Single',
      optionLabels(OBJECTIVE_OPTIONS, v.objectives).join(', '),
      optionLabels(OUTCOME_OPTIONS, v.outcomes).join(', '),
      optionLabel(ACTION_OPTIONS, v.action),
      fmtDate(v.dueDate),
      v.actionOwner,
      v.stakeholder,
      fmtDate(v.revisit),
      v.notes,
      fmtDate(v.createdon),
      v.region === 'KSA' ? 'KSA' : v.region === 'EG' ? 'Egypt' : '—',
      !v.checkIn
        ? ''
        : v.checkIn.lat == null
          ? 'No location'
          : v.checkIn.accuracy != null && v.checkIn.accuracy > CHECKIN_MAX_ACCURACY_M
            ? 'Low accuracy'
            : v.checkIn.proximity != null
              ? Cr301_visitscfm_checkinproximity[v.checkIn.proximity as Cr301_visitscfm_checkinproximity] || ''
              : '',
      v.checkIn?.distance ?? '',
      v.checkIn?.reason || '',
    ]);
    downloadCsv('activities_log.csv', [header, ...rows].map((r) => r.map(escapeForCsv).join(',')));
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
            <h1 className="acc-title">Activities Log</h1>
            <div className="acc-sub">Every collection activity with its objective, outcome and next action.</div>
          </div>
          <div className="acc-actions">
            <button className="acc-btn" onClick={exportCsv}>
              <Icon className="fa-solid fa-download" /> Export
            </button>
            <button className="acc-btn acc-btn-primary" onClick={() => openDrawer()}>
              <Icon className="fa-solid fa-plus" /> Add Activity
            </button>
          </div>
        </div>

        <div className="kpi-grid">
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-gold">
                <Icon className="fa-solid fa-clipboard-check" />
              </span>
              <span className="kpi-label">Total activities</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.total}</div>
            <div className="kpi-context">&nbsp;</div>
          </div>
          <div className="kpi-card">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-gold">
                <Icon className="fa-solid fa-building" />
              </span>
              <span className="kpi-label">Unique companies</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.uniqueCompanies}</div>
            <div className="kpi-context">&nbsp;</div>
          </div>
          <div className="kpi-card kpi-warn">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-warn">
                <Icon className="fa-solid fa-door-open" />
              </span>
              <span className="kpi-label">Open</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.open}</div>
            <div className="kpi-context">
              {loading ? '' : kpis.total > 0 ? `${Math.round((kpis.open / kpis.total) * 100)}% of activities` : '—'}
            </div>
          </div>
          <div className="kpi-card kpi-ok">
            <div className="kpi-top">
              <span className="kpi-icon kpi-icon-ok">
                <Icon className="fa-solid fa-circle-check" />
              </span>
              <span className="kpi-label">Completed</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.completed}</div>
            <div className="kpi-context">
              {loading ? '' : kpis.total > 0 ? `${Math.round((kpis.completed / kpis.total) * 100)}% of activities` : '—'}
            </div>
          </div>
          <div className={`kpi-card${kpis.overdue > 0 ? ' kpi-danger' : ''}`}>
            <div className="kpi-top">
              <span className={`kpi-icon ${kpis.overdue > 0 ? 'kpi-icon-danger' : 'kpi-icon-gold'}`}>
                <Icon className="fa-solid fa-hourglass-half" />
              </span>
              <span className="kpi-label">Overdue follow-ups</span>
            </div>
            <div className="kpi-value">{loading ? '—' : kpis.overdue}</div>
            <div className="kpi-context">{loading ? '' : kpis.overdue > 0 ? 'Next action past its due date' : 'All follow-ups on track'}</div>
          </div>
        </div>

        <div className="tbl-shell">
          <div className="tbl-hdr">
            <div className="acc-search">
              <Icon className="fa-solid fa-magnifying-glass" />
              <input placeholder="Search owner, company or notes…" value={query} onChange={(e) => setQuery(e.target.value)} />
            </div>
            <select className="acc-f" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="">All Statuses</option>
              {VISIT_STATUS_OPTIONS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
            <select className="acc-f" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}>
              <option value="">All Types</option>
              <option value="single">Single activity</option>
              <option value="double">Double activity</option>
            </select>
            <select className="acc-f" value={buFilter} onChange={(e) => setBuFilter(e.target.value)}>
              <option value="">All Business Units</option>
              {regionBuOptions.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <select className="acc-f" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)}>
              <option value="">All Months</option>
              {monthOptions.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </select>
            <div className="acc-date-range">
              <input type="date" className="acc-f" value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} title="Activity date from" />
              <span>–</span>
              <input type="date" className="acc-f" value={dateTo} onChange={(e) => setDateTo(e.target.value)} title="Activity date to" />
            </div>
            {(query || statusFilter || typeFilter || buFilter || monthFilter || dateFrom || dateTo) && (
              <button
                type="button"
                className="vis-clear-filters"
                onClick={() => {
                  setQuery('');
                  setStatusFilter('');
                  setTypeFilter('');
                  setBuFilter('');
                  setMonthFilter('');
                  setDateFrom('');
                  setDateTo('');
                }}
              >
                <Icon className="fa-solid fa-xmark" /> Clear filters
              </button>
            )}
          </div>

          <div className="acc-tablewrap">
          <table className="vis-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Task Owner</th>
                <th>Activity Date</th>
                <th>Objective</th>
                <th>Outcome</th>
                <th>Next Action</th>
                <th>Stakeholder</th>
                <th>Status</th>
                <th>Check-In</th>
                <th aria-label="Open"></th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                Array.from({ length: 6 }).map((_, i) => (
                  <tr key={i}>
                    {Array.from({ length: 10 }).map((__, j) => (
                      <td key={j}>
                        <div className="acc-skel"></div>
                      </td>
                    ))}
                  </tr>
                ))
              ) : loadError ? (
                <tr>
                  <td colSpan={10}>
                    <div className="acc-state">
                      <Icon className="fa-solid fa-triangle-exclamation" />
                      Could not load activities.
                      <br />
                      <small>{loadError}</small>
                    </div>
                  </td>
                </tr>
              ) : pageRows.length === 0 ? (
                <tr>
                  <td colSpan={10}>
                    <div className="acc-state">
                      <Icon className="fa-solid fa-inbox" />
                      No activities match your filters.
                    </div>
                  </td>
                </tr>
              ) : (
                pageRows.map((v) => {
                  const overdue = isOverdue(v);
                  const followThrough = v.action != null && needsFollowThrough(String(v.action));
                  return (
                    <tr key={v.id} className="acc-row" onClick={() => openDrawer(v)}>
                      <td>
                        <div className="acc-name">{v.company}</div>
                        <div className="vis-sub">
                          {v.code && <span className="acc-code">{v.code}</span>}
                          {v.region && <span className="vis-tag">{v.region === 'KSA' ? 'KSA' : 'Egypt'}</span>}
                          {buNamesOf(v.id).map((n) => (
                            <span key={n} className="vis-tag vis-tag-bu" title="Business unit">
                              {n}
                            </span>
                          ))}
                        </div>
                      </td>
                      <td>
                        <div className="vis-owner">
                          <span className="vis-avatar" aria-hidden="true">
                            {initials(v.owner)}
                          </span>
                          <div>
                            <div className="vis-owner-name">{v.owner}</div>
                            {v.isDouble ? (
                              <div className="vis-sub vis-double">
                                <Icon className="fa-solid fa-users" /> with {v.owner2 || '—'}
                              </div>
                            ) : (
                              <div className="vis-sub">Single</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="vis-nowrap">
                        <div>{v.date ? fmtDate(v.date) : <span className="vis-muted">Not set</span>}</div>
                        <div className="vis-sub">
                          Logged {fmtDate(v.createdon)}
                          {v.revisit ? ` · Revisit ${fmtDate(v.revisit)}` : ''}
                        </div>
                      </td>
                      <td>
                        {v.objectives.length ? (
                          optionLabels(OBJECTIVE_OPTIONS, v.objectives).map((l) => <div key={l}>{l}</div>)
                        ) : (
                          <span className="vis-muted">—</span>
                        )}
                      </td>
                      <td>
                        {v.outcomes.length ? (
                          <div className="vis-outcomes">
                            {OUTCOME_OPTIONS.filter((o) => v.outcomes.includes(o.value)).map((o) => (
                              <span key={o.value} className={`acc-visit-status acc-visit-status-${OUTCOME_TONE[o.value] || 'none'}`}>
                                {o.label}
                              </span>
                            ))}
                          </div>
                        ) : (
                          <span className="vis-muted">—</span>
                        )}
                      </td>
                      <td>
                        {v.action == null ? (
                          <span className="vis-muted">—</span>
                        ) : (
                          <>
                            <div className="vis-action-name">{optionLabel(ACTION_OPTIONS, v.action)}</div>
                            {followThrough && (v.dueDate || v.actionOwner) && (
                              <div className={`vis-sub${overdue ? ' vis-overdue' : ''}`}>
                                {overdue && <Icon className="fa-solid fa-circle-exclamation" />}
                                {v.dueDate ? `${overdue ? 'Overdue' : 'Due'} ${fmtDate(v.dueDate)}` : ''}
                                {v.dueDate && v.actionOwner ? ' · ' : ''}
                                {v.actionOwner}
                              </div>
                            )}
                          </>
                        )}
                      </td>
                      <td>{v.stakeholder || <span className="vis-muted">—</span>}</td>
                      <td>
                        <span className={`acc-visit-status ${visitStatusClass(v.statusLabel)}`}>{v.statusLabel}</span>
                      </td>
                      <td className="vis-nowrap">
                        {v.checkIn ? (
                          <>
                            <CheckInBadge proximity={v.checkIn.proximity} accuracy={v.checkIn.accuracy} located={v.checkIn.lat != null} reason={v.checkIn.reason} />
                            {v.checkIn.distance != null && <div className="vis-sub">{fmtDistance(v.checkIn.distance)} away</div>}
                          </>
                        ) : (
                          <span className="vis-muted">—</span>
                        )}
                      </td>
                      <td className="vis-go">
                        {v.notes && <Icon className="fa-solid fa-comment" title={v.notes} />}
                        <Icon className="fa-solid fa-chevron-right" />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
          <div className="acc-foot">
            <span>
              {view.length} {view.length !== 1 ? 'activities' : 'activity'}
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

      <div className={`acc-scrim${drawerOpen ? ' on' : ''}`} onClick={closeDrawer}></div>
      <aside className={`acc-drawer vis-drawer${drawerOpen ? ' on' : ''}`}>
        <div className="acc-dhead">
          <div>
            <h2>
              <Icon className={`fa-solid ${editId ? 'fa-pen' : 'fa-plus'}`} style={{ color: 'var(--gold)', fontSize: editId ? 15 : 16 }} />
              {editId ? 'Edit Activity' : 'Add Activity'}
            </h2>
            <div className="vis-dsub">
              {editId && editOriginal
                ? `${editOriginal.company} · logged ${fmtDate(editOriginal.createdon)}`
                : 'Log a collection activity — its objective, result and next action.'}
            </div>
          </div>
          <button className="acc-dclose" onClick={closeDrawer} aria-label="Close">
            <Icon className="fa-solid fa-xmark" />
          </button>
        </div>
        <div className="acc-dbody">
          <div className={`acc-err${formError ? ' on' : ''}`}>{formError}</div>

          <section className="vis-sec">
            <div className="vis-sec-head">
              <span className="vis-sec-num">1</span>
              <div>
                <div className="vis-sec-title">Activity</div>
                <div className="vis-sec-sub">Where, who and when</div>
              </div>
            </div>

            <div className={`acc-fld${fieldErrors.company ? ' vis-invalid' : ''}`} data-field="company">
              <label>
                Company <span className="dm-req">*</span>
              </label>
              <div className="acc-combo">
                <div className="acc-search">
                  <Icon className="fa-solid fa-magnifying-glass" />
                  <input
                    placeholder="Search company or code…"
                    autoComplete="off"
                    disabled={!!editId}
                    value={companyQuery}
                    onChange={(e) => {
                      setCompanyQuery(e.target.value);
                      setFormAccountId('');
                      setFormStakeholderId('');
                      resetNewStakeholder();
                      setCheckIn(null);
                      setCompanyPickerOpen(true);
                    }}
                    onFocus={() => setCompanyPickerOpen(true)}
                    onBlur={() => setTimeout(() => setCompanyPickerOpen(false), 150)}
                  />
                </div>
                {companyPickerOpen && !editId && (
                  <div className="acc-combo-list">
                    {companyMatches(companyQuery).length === 0 ? (
                      <div className="acc-combo-empty">No matches.</div>
                    ) : (
                      companyMatches(companyQuery).map((a) => (
                        <div
                          key={a.id}
                          className="acc-combo-item"
                          onMouseDown={(ev) => ev.preventDefault()}
                          onClick={() => {
                            pickCompany(a);
                            clearFieldError('company');
                          }}
                        >
                          {a.name}
                          {a.code && <small>{a.code}</small>}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
              {fieldErrors.company ? (
                <div className="vis-ferr">{fieldErrors.company}</div>
              ) : (
                selectedAccount?.code && (
                  <div className="acc-hint">
                    Company code <span className="acc-code">{selectedAccount.code}</span>
                  </div>
                )
              )}
            </div>

            <div className={`acc-fld${fieldErrors.agent ? ' vis-invalid' : ''}`} data-field="agent">
              <label>
                Task Owner <span className="dm-req">*</span>
              </label>
              <div className="acc-combo">
                <div className="acc-search">
                  <Icon className="fa-solid fa-magnifying-glass" />
                  <input
                    placeholder="Search users…"
                    autoComplete="off"
                    disabled={!!editId}
                    value={agentQuery}
                    onChange={(e) => {
                      setAgentQuery(e.target.value);
                      setFormAgentId('');
                      setAgentPickerOpen(true);
                    }}
                    onFocus={() => setAgentPickerOpen(true)}
                    onBlur={() => setTimeout(() => setAgentPickerOpen(false), 150)}
                  />
                </div>
                {agentPickerOpen && !editId && (
                  <div className="acc-combo-list">
                    {agentMatches(agentQuery).length === 0 ? (
                      <div className="acc-combo-empty">No matches.</div>
                    ) : (
                      agentMatches(agentQuery).map((a) => (
                        <div
                          key={a.id}
                          className="acc-combo-item"
                          onMouseDown={(ev) => ev.preventDefault()}
                          onClick={() => {
                            pickAgent(a);
                            clearFieldError('agent');
                          }}
                        >
                          {a.name}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
              {fieldErrors.agent && <div className="vis-ferr">{fieldErrors.agent}</div>}
            </div>

            <div className="vis-grid2">
              <div className={`acc-fld${fieldErrors.date ? ' vis-invalid' : ''}`} data-field="date">
                <label>Activity Date</label>
                <input
                  type="date"
                  value={formDate}
                  max={todayIso()}
                  disabled={visitDateLocked}
                  onChange={(e) => {
                    setFormDate(e.target.value);
                    clearFieldError('date');
                  }}
                />
                {fieldErrors.date && <div className="vis-ferr">{fieldErrors.date}</div>}
              </div>
              <div className="acc-fld">
                <label>Status</label>
                <select
                  value={formStatus}
                  onChange={(e) => {
                    setFormStatus(e.target.value);
                    clearFieldError('date');
                  }}
                >
                  {VISIT_STATUS_OPTIONS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="acc-fld">
              <label>Activity Type</label>
              <ChipGroup
                options={VISIT_TYPE_CHIPS}
                value={formVisitType}
                columns={2}
                disabled={!!editId}
                onChange={(val) => {
                  setFormVisitType(val as 'single' | 'double');
                  clearFieldError('agent2');
                }}
              />
            </div>

            {formVisitType === 'double' && (
              <div className={`acc-fld${fieldErrors.agent2 ? ' vis-invalid' : ''}`} data-field="agent2">
                <label>
                  Task Owner 2 <span className="dm-req">*</span>
                </label>
                <div className="acc-combo">
                  <div className="acc-search">
                    <Icon className="fa-solid fa-magnifying-glass" />
                    <input
                      placeholder="Search users…"
                      autoComplete="off"
                      disabled={agent2Locked}
                      value={agent2Query}
                      onChange={(e) => {
                        setAgent2Query(e.target.value);
                        setFormAgent2Id('');
                        setAgent2PickerOpen(true);
                      }}
                      onFocus={() => setAgent2PickerOpen(true)}
                      onBlur={() => setTimeout(() => setAgent2PickerOpen(false), 150)}
                    />
                  </div>
                  {agent2PickerOpen && !agent2Locked && (
                    <div className="acc-combo-list">
                      {agentMatches(agent2Query).length === 0 ? (
                        <div className="acc-combo-empty">No matches.</div>
                      ) : (
                        agentMatches(agent2Query).map((a) => (
                          <div
                            key={a.id}
                            className="acc-combo-item"
                            onMouseDown={(ev) => ev.preventDefault()}
                            onClick={() => {
                              pickAgent2(a);
                              clearFieldError('agent2');
                            }}
                          >
                            {a.name}
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
                {fieldErrors.agent2 ? (
                  <div className="vis-ferr">{fieldErrors.agent2}</div>
                ) : (
                  <div className="acc-hint">
                    The activity is counted as achieved for <b>both</b> task owners.
                  </div>
                )}
              </div>
            )}
          </section>

          <section className="vis-sec">
            <div className="vis-sec-head">
              <span className="vis-sec-num">2</span>
              <div>
                <div className="vis-sec-title">Objective &amp; result</div>
                <div className="vis-sec-sub">Why you went, what came of it, what happens next</div>
              </div>
            </div>

            <div className={`acc-fld${fieldErrors.objective ? ' vis-invalid' : ''}`} data-field="objective">
              <label>
                Objective <span className="dm-req">*</span> <span className="vis-hint">· pick one or more</span>
              </label>
              <MultiChipGroup
                options={OBJECTIVE_OPTIONS}
                values={formObjectives}
                columns={2}
                onChange={changeObjectives}
              />
              {fieldErrors.objective && <div className="vis-ferr">{fieldErrors.objective}</div>}
              {objLoading && (
                <div className="acc-hint">
                  <Icon className="fa-solid fa-spinner fa-spin" /> Loading this activity’s objective results…
                </div>
              )}
              {!fieldErrors.objective && objLoadError && <div className="vis-ferr">{objLoadError}</div>}
            </div>

            {objCards.map((c) => {
              const label = optionLabel(OBJECTIVE_OPTIONS, Number(c.objective));
              const group = objCards.filter((o) => o.objective === c.objective);
              const posInGroup = group.indexOf(c);
              const multi = objCards.length > 1;
              const isPrimary = c.key === primaryCard;
              const dateNeeded = needsFollowThrough(c.action);
              const buKey = `card-${c.key}-bu`;
              const outcomeKey = `card-${c.key}-outcome`;
              const actionKey = `card-${c.key}-action`;
              const dateKey = `card-${c.key}-date`;
              const companyBus = companyBuIds(formAccountId)
                .map((id) => ({ id, name: buNameById.get(id) || '(BU)' }))
                .sort((a, b) => a.name.localeCompare(b.name));
              const otherBus = regionBuOptions.filter((b) => !companyBus.some((x) => x.id === b.id));
              const buListed = companyBus.some((b) => b.id === c.buId) || otherBus.some((b) => b.id === c.buId);
              const needsBu = cardNeedsBu(c);
              const shownBu = cardBu(c);
              return (
                <Fragment key={c.key}>
                  <div className={`vis-obj${multi && isPrimary ? ' primary' : ''}`}>
                    <div className="vis-obj-head">
                      <div>
                        <div className="vis-obj-eyebrow">
                          Objective {formObjectives.indexOf(c.objective) + 1} of {formObjectives.length}
                          {group.length > 1 && ` · BU ${posInGroup + 1} of ${group.length}`}
                        </div>
                        <div className="vis-obj-title">
                          {label}
                          {shownBu && <span className="vis-obj-bu">{buNameById.get(shownBu) || '(BU)'}</span>}
                        </div>
                      </div>
                      <div className="vis-obj-actions">
                        {multi && (
                          <button
                            type="button"
                            role="radio"
                            aria-checked={isPrimary}
                            className={`vis-obj-primary${isPrimary ? ' on' : ''}`}
                            title={isPrimary ? 'Its outcome and next action are shown on the activity' : 'Show this card’s outcome and next action on the activity'}
                            onClick={() => setPrimaryCard(c.key)}
                          >
                            <Icon className="fa-solid fa-star" /> {isPrimary ? 'Primary' : 'Set as primary'}
                          </button>
                        )}
                        {group.length > 1 && (
                          <button type="button" className="vis-obj-remove" title={`Remove this ${label} card`} aria-label="Remove card" onClick={() => removeCard(c.key)}>
                            <Icon className="fa-solid fa-xmark" />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className={`acc-fld${fieldErrors[outcomeKey] ? ' vis-invalid' : ''}`} data-field={outcomeKey}>
                      <label>
                        Outcome <span className="dm-req">*</span>
                      </label>
                      {/* One outcome per objective. The Dataverse column is still multi-select, so
                          it's saved as a one-item list; older activities with several keep them
                          until the outcome is changed here. */}
                      <ChipGroup
                        options={OUTCOME_OPTIONS}
                        value={c.outcomes[0] || ''}
                        onChange={(val) => {
                          updateCard(c.key, { outcomes: val ? [val] : [] });
                          clearFieldError(outcomeKey);
                          clearFieldError(buKey);
                        }}
                      />
                      {fieldErrors[outcomeKey] && <div className="vis-ferr">{fieldErrors[outcomeKey]}</div>}
                    </div>

                    {needsBu && (
                    <div className={`acc-fld${fieldErrors[buKey] ? ' vis-invalid' : ''}`} data-field={buKey}>
                      <label>
                        Business Unit <span className="dm-req">*</span> <span className="vis-hint">· the BU that received the payment</span>
                      </label>
                      <select
                        value={c.buId}
                        onChange={(e) => {
                          updateCard(c.key, { buId: e.target.value });
                          clearFieldError(buKey);
                        }}
                      >
                        <option value="">— Select —</option>
                        {companyBus.length > 0 && (
                          <optgroup label="This company’s business units">
                            {companyBus.map((b) => (
                              <option key={b.id} value={b.id}>
                                {b.name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label={companyBus.length ? 'Other business units' : 'Business units'}>
                          {otherBus.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))}
                        </optgroup>
                        {/* Keep a saved BU selectable even if it's outside the current region list. */}
                        {c.buId && !buListed && <option value={c.buId}>{buNameById.get(c.buId) || '(BU)'}</option>}
                      </select>
                      {fieldErrors[buKey] && <div className="vis-ferr">{fieldErrors[buKey]}</div>}
                    </div>
                    )}

                    <div className="vis-grid2 vis-obj-next">
                      <div className={`acc-fld${fieldErrors[actionKey] ? ' vis-invalid' : ''}`} data-field={actionKey}>
                        <label>
                          Next Action <span className="dm-req">*</span>
                        </label>
                        <select
                          value={c.action}
                          onChange={(e) => {
                            updateCard(c.key, { action: e.target.value });
                            clearFieldError(actionKey);
                            clearFieldError(dateKey);
                          }}
                        >
                          <option value="">— Select —</option>
                          {ACTION_OPTIONS.map((a) => (
                            <option key={a.value} value={String(a.value)}>
                              {a.label}
                            </option>
                          ))}
                        </select>
                        {fieldErrors[actionKey] && <div className="vis-ferr">{fieldErrors[actionKey]}</div>}
                      </div>
                      <div className={`acc-fld${fieldErrors[dateKey] ? ' vis-invalid' : ''}`} data-field={dateKey}>
                        <label>Next Action Date {dateNeeded && <span className="dm-req">*</span>}</label>
                        <input
                          type="date"
                          value={dateNeeded ? c.dueDate : ''}
                          disabled={!dateNeeded}
                          min={todayIso()}
                          title={dateNeeded ? undefined : 'Only needed when there is a next action to follow through'}
                          onChange={(e) => {
                            updateCard(c.key, { dueDate: e.target.value });
                            clearFieldError(dateKey);
                          }}
                        />
                        {fieldErrors[dateKey] && <div className="vis-ferr">{fieldErrors[dateKey]}</div>}
                      </div>
                    </div>
                  </div>
                </Fragment>
              );
            })}

            {objCards.length > 1 && (
              <div className="acc-hint vis-obj-hint">
                The <b>primary</b> card’s outcome and next action are the ones shown on the activity in the log.
              </div>
            )}

            {objCards.some((c) => needsFollowThrough(c.action)) && (
              <div className="acc-fld">
                <label>Next Action Owner</label>
                <select value={formActionOwnerId} onChange={(e) => setFormActionOwnerId(e.target.value)}>
                  <option value="">— Select —</option>
                  {/* Keep a saved owner selectable even if they're outside the current region roster. */}
                  {formActionOwnerId && !regionAgentOptions.some((a) => a.id === formActionOwnerId) && (
                    <option value={formActionOwnerId}>{editOriginal?.actionOwner || '(agent)'}</option>
                  )}
                  {regionAgentOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </section>

          <section className="vis-sec">
            <div className="vis-sec-head">
              <span className="vis-sec-num">3</span>
              <div>
                <div className="vis-sec-title">Contact &amp; notes</div>
                <div className="vis-sec-sub">Who you dealt with and what was agreed</div>
              </div>
            </div>

            <div className={`acc-fld${fieldErrors.stakeholder ? ' vis-invalid' : ''}`} data-field="stakeholder">
              <label>
                Stakeholder Dealt With <span className="dm-req">*</span>
              </label>
              <select
                value={formStakeholderId}
                disabled={!formAccountId}
                onChange={(e) => {
                  setFormStakeholderId(e.target.value);
                  clearFieldError('stakeholder');
                }}
              >
                <option value="">{formAccountId ? '— Select —' : 'Pick a company first'}</option>
                {formStakeholderId && !accountStakeholders.some((s) => s.id === formStakeholderId) && (
                  <option value={formStakeholderId}>{editOriginal?.stakeholder || '(contact)'}</option>
                )}
                {accountStakeholders.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.roleLabel ? `${s.name} — ${s.roleLabel}` : s.name}
                  </option>
                ))}
              </select>
              {fieldErrors.stakeholder && <div className="vis-ferr">{fieldErrors.stakeholder}</div>}
              {formAccountId && !newShOpen && (
                <div className="acc-hint">
                  {accountStakeholders.length === 0 && 'No client contacts on this account yet. '}
                  <button type="button" className="vis-link-btn" onClick={() => setNewShOpen(true)}>
                    <Icon className="fa-solid fa-user-plus" /> Add new contact
                  </button>
                </div>
              )}
            </div>

            {formAccountId && newShOpen && (
              <div className="vis-newsh">
                <div className="vis-newsh-title">
                  <Icon className="fa-solid fa-user-plus" /> New contact
                </div>
                {newShError && <div className="vis-ferr">{newShError}</div>}
                <div className="acc-fld">
                  <label>
                    Full Name <span className="dm-req">*</span>
                  </label>
                  <input placeholder="e.g. Dr. Ahmed Hassan" value={newShName} maxLength={100} onChange={(e) => setNewShName(e.target.value)} autoFocus />
                </div>
                <div className="dm-fld-row">
                  <div className="acc-fld">
                    <label>
                      Role <span className="dm-req">*</span>
                    </label>
                    <select value={newShRole} onChange={(e) => setNewShRole(e.target.value)}>
                      <option value="">— Select role —</option>
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r.value} value={r.value}>
                          {r.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="acc-fld">
                    <label>
                      Department <span className="dm-req">*</span>
                    </label>
                    <select value={newShDepartment} onChange={(e) => setNewShDepartment(e.target.value)}>
                      <option value="">— Select —</option>
                      {DEPARTMENT_OPTIONS.map((d) => (
                        <option key={d.value} value={d.value}>
                          {d.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="dm-fld-row">
                  <div className="acc-fld">
                    <label>
                      Phone <span className="dm-req">*</span>
                    </label>
                    <input type="tel" inputMode="tel" placeholder="e.g. +20 100 123 4567" value={newShPhone} maxLength={20} onChange={(e) => setNewShPhone(e.target.value)} />
                  </div>
                  <div className="acc-fld">
                    <label>Email</label>
                    <input type="email" inputMode="email" placeholder="name@company.com" value={newShEmail} maxLength={100} onChange={(e) => setNewShEmail(e.target.value)} />
                  </div>
                </div>
                <div className="vis-newsh-actions">
                  <button type="button" className="acc-btn acc-btn-ghost" disabled={newShSaving} onClick={resetNewStakeholder}>
                    Cancel
                  </button>
                  <button type="button" className="acc-btn acc-btn-primary" disabled={newShSaving} onClick={handleAddStakeholder}>
                    {newShSaving ? (
                      <>
                        <Icon className="fa-solid fa-spinner fa-spin" /> Adding…
                      </>
                    ) : (
                      'Add & select'
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="acc-fld">
              <label>Comments</label>
              <textarea
                placeholder="What was discussed / agreed / next actions…"
                value={formNotes}
                onChange={(e) => setFormNotes(e.target.value)}
              />
            </div>
          </section>

          <section className={`vis-sec${fieldErrors.checkin ? ' vis-invalid' : ''}`} data-field="checkin">
            <div className="vis-sec-head">
              <span className="vis-sec-num">4</span>
              <div>
                <div className="vis-sec-title">Check In</div>
                <div className="vis-sec-sub">
                  {!editId ? 'Required before saving' : recheckOpen ? 'New Check In replaces the saved one when you save' : 'Captured when the activity was logged'}
                </div>
              </div>
            </div>

            <div className="acc-fld">
              {editId && !recheckOpen ? (
                <>
                  {editOriginal?.checkIn ? (
                    <SavedCheckInView ci={editOriginal.checkIn} />
                  ) : (
                    <div className="acc-hint">No Check In — this activity was logged before Check In was introduced.</div>
                  )}
                  {/* Re-take the activity's own Check In (its GPS point) — the account is not changed. */}
                  <button
                    type="button"
                    className="ci-recheck"
                    onClick={() => {
                      setCheckIn(null);
                      setCheckInKey((k) => k + 1);
                      setRecheckOpen(true);
                    }}
                  >
                    <span className="ci-recheck-icon">
                      <Icon className="fa-solid fa-location-crosshairs" />
                    </span>
                    <span className="ci-recheck-text">
                      <b>{editOriginal?.checkIn ? 'Update check-in location' : 'Check in now'}</b>
                      <small>Re-read your GPS for this activity · the account&apos;s location stays as it is</small>
                    </span>
                    <Icon className="fa-solid fa-chevron-right ci-recheck-go" />
                  </button>
                  {/* The saved Check In never changes, but the agent can still come back and
                      register / update the account's location (goes for approval). */}
                  {selectedAccount && (
                    <div style={{ marginTop: 12 }}>
                      <ProposeLocation
                        key={editId}
                        account={{ id: selectedAccount.id, name: selectedAccount.name, location: selectedAccount.location }}
                        pendingRequest={pendingRequests.get(selectedAccount.id) || null}
                        onSubmitted={(id) => {
                          showToast('Location sent to a Collection Supervisor for approval', 3500);
                          linkRequestToVisit(id, editId).catch(() => {});
                          fetchLocationRequests()
                            .then(setLocationRequests)
                            .catch(() => {});
                        }}
                      />
                    </div>
                  )}
                </>
              ) : (
                <>
                {editId && (
                  <div className="ci-recheck-bar">
                    <span>
                      <Icon className="fa-solid fa-rotate-right" /> {checkIn ? 'New Check In ready — press Save to apply it' : 'Updating this activity’s Check In'}
                    </span>
                    <button
                      type="button"
                      className="ci-link"
                      onClick={() => {
                        setCheckIn(null);
                        setRecheckOpen(false);
                      }}
                    >
                      <Icon className="fa-solid fa-xmark" /> Keep the saved one
                    </button>
                  </div>
                )}
                <CheckInSection
                  key={`${checkInKey}-${formAccountId}`}
                  account={selectedAccount ? { id: selectedAccount.id, name: selectedAccount.name, location: selectedAccount.location } : null}
                  pendingRequest={(formAccountId && pendingRequests.get(formAccountId)) || null}
                  confirmed={checkIn}
                  onConfirm={(r) => {
                    setCheckIn(r);
                    clearFieldError('checkin');
                  }}
                  onRedo={() => {
                    setCheckIn(null);
                    setCheckInKey((k) => k + 1);
                  }}
                  onRequestSubmitted={(id) => {
                    setProposedRequestId(id);
                    showToast('Location sent to a Collection Supervisor for approval', 3500);
                    fetchLocationRequests()
                      .then(setLocationRequests)
                      .catch(() => {});
                  }}
                />
                </>
              )}
              {fieldErrors.checkin && <div className="vis-ferr">{fieldErrors.checkin}</div>}
            </div>
          </section>
        </div>
        <div className="acc-dfoot vis-dfoot">
          <span className="vis-req-note">
            <span className="dm-req">*</span> Required
          </span>
          <button className="acc-btn acc-btn-ghost" onClick={closeDrawer}>
            Cancel
          </button>
          <button className="acc-btn acc-btn-primary" disabled={saving} onClick={handleSave}>
            {saving ? (
              <>
                <Icon className="fa-solid fa-spinner fa-spin" /> Saving…
              </>
            ) : (
              <>
                <Icon className="fa-solid fa-floppy-disk" /> Save Activity
              </>
            )}
          </button>
        </div>
      </aside>

      <div className={`acc-toast${toastOn ? ' on' : ''}`}>{toastMsg}</div>
    </>
  );
}
