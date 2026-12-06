import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon';
import { AccuracyMeter } from '../components/CheckInSection';
import { LocationSourceTag } from '../components/LocationPicker';
import { Cr301_accountsService } from '../generated/services/Cr301_accountsService';
import {
  approveLocationRequest,
  directionsUrl,
  effectiveLocationOf,
  fmtCoords,
  fmtDistance,
  mapsUrl,
  rejectLocationRequest,
  REQUEST_APPROVED,
  REQUEST_PENDING,
  REQUEST_REJECTED,
  REQUEST_TYPE_CHANGE,
  type EffectiveLocation,
  type LocationRequest,
} from '../lib/accountLocation';
import { distanceMeters } from '../lib/checkInRules';
import type { ApprovalsState } from '../lib/useApprovals';
import '../components/CheckInSection.css';
import './Approvals.css';

type Tab = 'mine-to-review' | 'my-requests' | 'history';

interface AccountInfo {
  name: string;
  code: string;
  location: EffectiveLocation | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function timeAgo(iso: string): string {
  const t = new Date(iso).getTime();
  if (!iso || Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

function fmtDateTime(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Account names / codes / current approved location for the requests on screen. */
async function fetchAccounts(ids: string[]): Promise<Map<string, AccountInfo>> {
  const map = new Map<string, AccountInfo>();
  const guid = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
  const valid = ids.filter((id) => guid.test(id));
  for (let i = 0; i < valid.length; i += 40) {
    const chunk = valid.slice(i, i + 40);
    const res = await Cr301_accountsService.getAll({
      select: ['cr301_accountid', 'cr301_acccountname', 'cr301_accountcode', 'cr18c_latitude', 'cr18c_longitude', 'cfm_locationversion'],
      filter: chunk.map((id) => `cr301_accountid eq ${id}`).join(' or '),
    });
    if (!res.success) continue;
    (res.data || []).forEach((r) =>
      map.set(r.cr301_accountid, { name: r.cr301_acccountname || '', code: r.cr301_accountcode || '', location: effectiveLocationOf(r) }),
    );
  }
  return map;
}

interface Props {
  approvals: ApprovalsState;
}

export default function ApprovalsPage({ approvals }: Props) {
  const { loading, error, requests, waitingOnMe, myPending, isSupervisor, isAdmin, mySystemUserId, reload } = approvals;
  const [tab, setTab] = useState<Tab>(isSupervisor ? 'mine-to-review' : 'my-requests');
  const [accounts, setAccounts] = useState<Map<string, AccountInfo>>(new Map());
  const [rejectingId, setRejectingId] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState('');
  const [cardError, setCardError] = useState<{ id: string; msg: string } | null>(null);
  // Cards that were just handled fade out instead of vanishing on the next reload.
  const [doneIds, setDoneIds] = useState<Map<string, 'approved' | 'rejected'>>(new Map());
  const [toastMsg, setToastMsg] = useState('');
  const [toastOn, setToastOn] = useState(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // The role arrives after the first render — open on the supervisor's queue once known.
  const tabChosen = useRef(false);
  useEffect(() => {
    if (tabChosen.current || loading) return;
    tabChosen.current = true;
    setTab(isSupervisor ? 'mine-to-review' : 'my-requests');
  }, [loading, isSupervisor]);

  const accountIdsKey = useMemo(() => [...new Set(requests.map((r) => r.accountId).filter(Boolean))].sort().join(','), [requests]);
  useEffect(() => {
    if (!accountIdsKey) return;
    let cancelled = false;
    fetchAccounts(accountIdsKey.split(','))
      .then((m) => {
        if (!cancelled) setAccounts(m);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [accountIdsKey]);

  function showToast(msg: string, ms = 3200) {
    setToastMsg(msg);
    setToastOn(true);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastOn(false), ms);
  }

  const mine = useMemo(
    () => requests.filter((r) => mySystemUserId && r.createdById.toLowerCase() === mySystemUserId.toLowerCase()),
    [requests, mySystemUserId],
  );
  const reviewed = useMemo(() => requests.filter((r) => r.status !== REQUEST_PENDING), [requests]);
  const since = Date.now() - 30 * DAY_MS;
  const approved30 = reviewed.filter((r) => r.status === REQUEST_APPROVED && new Date(r.reviewedOn || r.createdOn).getTime() >= since).length;
  const rejected30 = reviewed.filter((r) => r.status === REQUEST_REJECTED && new Date(r.reviewedOn || r.createdOn).getTime() >= since).length;
  const oldestWaiting = waitingOnMe.length ? waitingOnMe[waitingOnMe.length - 1] : null;

  const list: LocationRequest[] =
    tab === 'mine-to-review'
      ? [...waitingOnMe].reverse() // oldest first — first in, first reviewed
      : tab === 'my-requests'
        ? mine
        : reviewed;

  async function act(req: LocationRequest, kind: 'approve' | 'reject') {
    setBusyId(req.id);
    setCardError(null);
    const name = accounts.get(req.accountId)?.name || req.accountName || 'account';
    try {
      if (kind === 'approve') {
        const version = await approveLocationRequest(req, mySystemUserId, isAdmin);
        showToast(`Approved — ${name} is now on location version ${version}`);
      } else {
        await rejectLocationRequest(req, mySystemUserId, rejectReason.trim(), isAdmin);
        showToast(`Rejected — ${name}. The submitter will see your reason.`);
      }
      setDoneIds((m) => new Map(m).set(req.id, kind === 'approve' ? 'approved' : 'rejected'));
      setRejectingId('');
      setRejectReason('');
      setTimeout(reload, 900);
    } catch (e) {
      setCardError({ id: req.id, msg: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusyId('');
    }
  }

  const tabs: { key: Tab; label: string; icon: string; count?: number; show: boolean }[] = [
    { key: 'mine-to-review', label: 'Waiting on me', icon: 'fa-inbox', count: waitingOnMe.length, show: isSupervisor },
    { key: 'my-requests', label: 'My requests', icon: 'fa-user-pen', count: myPending.length, show: true },
    { key: 'history', label: 'History', icon: 'fa-clock-rotate-left', show: isSupervisor },
  ];

  return (
    <div className="acc-wrap apv-page">
      <div className="acc-head">
        <div>
          <h1 className="acc-title">Approvals</h1>
          <div className="acc-sub">Account locations waiting for a decision. Check In is measured against approved locations.</div>
        </div>
        <div className="acc-actions">
          <button className="acc-btn" onClick={reload} disabled={loading}>
            <Icon className={`fa-solid fa-rotate${loading ? ' fa-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Hero — the one thing that matters on this page: is anything waiting on me? */}
      {isSupervisor && !loading && (
        <div className={`apv-hero${waitingOnMe.length ? ' apv-hero-on' : ''}`}>
          <span className="apv-hero-icon">
            <Icon className={`fa-solid ${waitingOnMe.length ? 'fa-bell' : 'fa-check-double'}`} />
          </span>
          <div className="apv-hero-text">
            <b>
              {waitingOnMe.length
                ? `${waitingOnMe.length} location${waitingOnMe.length === 1 ? '' : 's'} waiting for your approval`
                : "You're all caught up"}
            </b>
            <span>
              {waitingOnMe.length
                ? `Oldest from ${oldestWaiting?.createdBy || 'an agent'} · ${timeAgo(oldestWaiting?.createdOn || '')}. Agents can't match check-ins to these accounts until you decide.`
                : 'New location requests from agents will show up here and in the sidebar.'}
            </span>
          </div>
          {waitingOnMe.length > 0 && tab !== 'mine-to-review' && (
            <button className="acc-btn acc-btn-primary" onClick={() => setTab('mine-to-review')}>
              Review now <Icon className="fa-solid fa-arrow-right" />
            </button>
          )}
        </div>
      )}

      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-icon kpi-icon-info"><Icon className="fa-solid fa-paper-plane" /></span>
            <span className="kpi-label">My pending requests</span>
          </div>
          <div className="kpi-value">{loading ? '—' : myPending.length}</div>
          <div className="kpi-context">sent by you, awaiting review</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-icon kpi-icon-ok"><Icon className="fa-solid fa-circle-check" /></span>
            <span className="kpi-label">Approved</span>
          </div>
          <div className="kpi-value">{loading ? '—' : approved30}</div>
          <div className="kpi-context">last 30 days</div>
        </div>
        <div className="kpi-card">
          <div className="kpi-top">
            <span className="kpi-icon kpi-icon-danger"><Icon className="fa-solid fa-ban" /></span>
            <span className="kpi-label">Rejected</span>
          </div>
          <div className="kpi-value">{loading ? '—' : rejected30}</div>
          <div className="kpi-context">last 30 days</div>
        </div>
      </div>

      <div className="tbl-shell">
        <div className="apv-tabs" role="tablist">
          {tabs
            .filter((t) => t.show)
            .map((t) => (
              <button
                key={t.key}
                role="tab"
                aria-selected={tab === t.key}
                className={`apv-tab${tab === t.key ? ' active' : ''}`}
                onClick={() => {
                  setTab(t.key);
                  setRejectingId('');
                }}
              >
                <Icon className={`fa-solid ${t.icon}`} /> {t.label}
                {t.count != null && t.count > 0 && <span className={`apv-tab-count${t.key === 'mine-to-review' ? ' hot' : ''}`}>{t.count}</span>}
              </button>
            ))}
        </div>

        <div className="apv-list">
          {error && <div className="acc-err on">{error}</div>}
          {loading && !requests.length ? (
            [0, 1, 2].map((i) => (
              <div className="apv-item apv-skel" key={i}>
                <div className="acc-skel" style={{ width: '40%' }} />
                <div className="acc-skel" style={{ width: '70%' }} />
                <div className="acc-skel" style={{ width: '55%' }} />
              </div>
            ))
          ) : list.length === 0 ? (
            <div className="apv-empty">
              <span className="apv-empty-icon">
                <Icon className={`fa-solid ${tab === 'mine-to-review' ? 'fa-mug-hot' : 'fa-inbox'}`} />
              </span>
              <b>{tab === 'mine-to-review' ? 'Nothing waiting on you' : tab === 'my-requests' ? 'You haven’t sent any locations yet' : 'No decisions yet'}</b>
              <span>
                {tab === 'mine-to-review'
                  ? 'Enjoy the quiet — new requests appear here the moment an agent sends one.'
                  : tab === 'my-requests'
                    ? 'Set a location from the Accounts page or while checking in on an activity.'
                    : 'Approved and rejected requests will be listed here.'}
              </span>
            </div>
          ) : (
            list.map((r) => {
              const acc = accounts.get(r.accountId);
              const name = acc?.name || r.accountName || '(account)';
              const current = acc?.location || null;
              const done = doneIds.get(r.id);
              const canReview = tab === 'mine-to-review' && r.status === REQUEST_PENDING && !done;
              const st = done
                ? done === 'approved' ? 'ok' : 'bad'
                : r.status === REQUEST_APPROVED ? 'ok' : r.status === REQUEST_REJECTED ? 'bad' : 'warn';
              const stLabel = done
                ? done === 'approved' ? 'Approved' : 'Rejected'
                : r.status === REQUEST_APPROVED ? 'Approved' : r.status === REQUEST_REJECTED ? 'Rejected' : 'Pending';
              const busy = busyId === r.id;
              return (
                <article key={r.id} className={`apv-item apv-${st}${done ? ' apv-done' : ''}`}>
                  <div className="apv-c-account">
                    <span className="apv-card-icon">
                      <Icon className={`fa-solid ${r.type === REQUEST_TYPE_CHANGE ? 'fa-route' : 'fa-map-pin'}`} />
                    </span>
                    <div className="apv-card-title">
                      <b title={name}>{name}</b>
                      <span>
                        {acc?.code ? <span className="apv-code">{acc.code}</span> : null}
                        <span className={`apv-type${r.type === REQUEST_TYPE_CHANGE ? ' apv-type-change' : ''}`}>
                          {r.type === REQUEST_TYPE_CHANGE ? 'Location change' : 'First location'}
                        </span>
                      </span>
                    </div>
                  </div>

                  <div className="apv-c-loc">
                    {current && r.type === REQUEST_TYPE_CHANGE && (
                      <a className="apv-coord apv-coord-old" href={mapsUrl(current.lat, current.lng)} target="_blank" rel="noreferrer" title="Current approved location">
                        <span className="apv-coord-tag">v{current.version}</span> {fmtCoords(current.lat, current.lng)}
                      </a>
                    )}
                    <a className="apv-coord" href={mapsUrl(r.lat, r.lng)} target="_blank" rel="noreferrer" title="Open on map">
                      <Icon className="fa-solid fa-location-dot" /> {fmtCoords(r.lat, r.lng)}
                      <Icon className="fa-solid fa-arrow-up-right-from-square apv-ext" />
                    </a>
                    <div className="apv-meta">
                      {r.source === 'gps' && r.accuracy != null ? <AccuracyMeter accuracy={r.accuracy} /> : <LocationSourceTag source={r.source} />}
                      {current && r.type === REQUEST_TYPE_CHANGE && (
                        <span>
                          <Icon className="fa-solid fa-route" /> moves {fmtDistance(distanceMeters(r, current))}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="apv-c-who" title={fmtDateTime(r.createdOn)}>
                    <span className="apv-avatar">{initials(r.createdBy)}</span>
                    <div>
                      <b>{r.createdBy || '—'}</b>
                      <span>{timeAgo(r.createdOn)}</span>
                    </div>
                  </div>

                  <div className="apv-c-act">
                    {canReview && rejectingId !== r.id ? (
                      <>
                        <a className="apv-icon-btn" href={directionsUrl(r.lat, r.lng)} target="_blank" rel="noreferrer" title="Directions" aria-label="Directions">
                          <Icon className="fa-solid fa-diamond-turn-right" />
                        </a>
                        <button
                          className="acc-btn apv-btn-reject"
                          disabled={busy}
                          onClick={() => {
                            setRejectingId(r.id);
                            setRejectReason('');
                          }}
                        >
                          <Icon className="fa-solid fa-xmark" /> Reject
                        </button>
                        <button className="acc-btn acc-btn-primary" disabled={busy} onClick={() => act(r, 'approve')}>
                          <Icon className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-check'}`} /> Approve
                        </button>
                      </>
                    ) : (
                      <span className={`ci-badge ci-${st}`}>
                        <Icon className={`fa-solid ${st === 'ok' ? 'fa-check' : st === 'bad' ? 'fa-xmark' : 'fa-hourglass-half'}`} /> {stLabel}
                      </span>
                    )}
                  </div>

                  {(r.status !== REQUEST_PENDING && (r.reviewedBy || r.reviewedOn)) || r.rejectReason || cardError?.id === r.id || (canReview && rejectingId === r.id) ? (
                    <div className="apv-extra">
                      {r.status !== REQUEST_PENDING && (r.reviewedBy || r.reviewedOn) && (
                        <div className="apv-review-line">
                          <Icon className={`fa-solid ${r.status === REQUEST_APPROVED ? 'fa-user-check' : 'fa-ban'}`} />
                          <span>
                            {r.status === REQUEST_APPROVED ? 'Approved' : 'Rejected'} by <b>{r.reviewedBy || '—'}</b>
                            {r.reviewedOn ? ` · ${fmtDateTime(r.reviewedOn)}` : ''}
                          </span>
                        </div>
                      )}
                      {r.rejectReason && <div className="apv-reason">“{r.rejectReason}”</div>}
                      {cardError?.id === r.id && <div className="acc-err on">{cardError.msg}</div>}
                      {canReview && rejectingId === r.id && (
                        <div className="apv-reject">
                          <label className="ci-reason-label">
                            Why is this location wrong? <span className="dm-req">*</span>
                          </label>
                          <textarea
                            value={rejectReason}
                            maxLength={2000}
                            autoFocus
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder="e.g. The pin is on the building across the street"
                          />
                          <div className="apv-reject-actions">
                            <button className="acc-btn acc-btn-ghost" disabled={busy} onClick={() => setRejectingId('')}>
                              Cancel
                            </button>
                            <button className="acc-btn acc-btn-danger" disabled={busy || !rejectReason.trim()} onClick={() => act(r, 'reject')}>
                              <Icon className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-ban'}`} /> Reject location
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ) : null}
                </article>
              );
            })
          )}
        </div>
      </div>

      <div className={`acc-toast${toastOn ? ' on' : ''}`}>{toastMsg}</div>
    </div>
  );
}
