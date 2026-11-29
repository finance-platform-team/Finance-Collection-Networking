import { useState } from 'react';
import Icon from './Icon';
import type { LocationRequest } from '../lib/accountLocation';
import '../pages/Approvals.css';

const SEEN_KEY = 'apv-notice-dismissed';

function readDismissed(): string {
  try {
    return sessionStorage.getItem(SEEN_KEY) || '';
  } catch {
    return '';
  }
}

/**
 * Floating "waiting for your approval" card. Pops up on app open and again
 * whenever a newer request arrives than the one showing when it was dismissed,
 * so it's noticeable without nagging on every page change.
 */
export default function ApprovalsNotice({ count, latest, onReview }: { count: number; latest: LocationRequest | null; onReview: () => void }) {
  const [dismissedAt, setDismissedAt] = useState(readDismissed);

  function dismiss() {
    const id = latest?.id || '';
    setDismissedAt(id);
    try {
      sessionStorage.setItem(SEEN_KEY, id);
    } catch {
      /* per-session convenience only */
    }
  }

  if (count <= 0 || !latest || latest.id === dismissedAt) return null;
  const who = latest?.createdBy || 'An agent';
  const what = latest?.accountName ? ` for ${latest.accountName}` : '';

  return (
    <div className="apv-notice" role="status" aria-live="polite">
      <span className="apv-notice-icon">
        <Icon className="fa-solid fa-bell" />
      </span>
      <div className="apv-notice-body">
        <b>
          {count} location{count === 1 ? '' : 's'} waiting for your approval
        </b>
        <span>
          {count === 1 ? `${who} sent a location${what}.` : `Latest: ${who}${what}.`} Check-ins can't be matched until you decide.
        </span>
        <div className="apv-notice-actions">
          <button
            className="acc-btn acc-btn-primary"
            onClick={() => {
              dismiss();
              onReview();
            }}
          >
            Review now <Icon className="fa-solid fa-arrow-right" />
          </button>
          <button className="acc-btn acc-btn-ghost" onClick={dismiss}>
            Later
          </button>
        </div>
      </div>
      <button className="apv-notice-x" onClick={dismiss} aria-label="Dismiss">
        <Icon className="fa-solid fa-xmark" />
      </button>
    </div>
  );
}
