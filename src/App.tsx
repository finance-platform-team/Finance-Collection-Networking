import { useEffect, useState } from 'react';
import Layout, { DEFAULT_PAGE, type PageKey } from './components/Layout';
import AndalusiaLoader from './components/AndalusiaLoader';
import { useRegion } from './lib/useRegion';
import { useActionBadges } from './lib/useActionBadges';
import { useApprovals } from './lib/useApprovals';
import ApprovalsNotice from './components/ApprovalsNotice';
import ApprovalsPage from './pages/Approvals';
import CollectionPlanPage from './pages/CollectionPlan';
import WeeklyTargetsPage from './pages/WeeklyTargets';
import DailyCollectionPage from './pages/DailyCollection';
import DisputeManagementPage from './pages/DisputeManagement';
import HighRiskCompaniesPage from './pages/HighRiskCompanies';
import SlaPage from './pages/Sla';
import AccountsPage from './pages/Accounts';
import AgentsPage from './pages/Agents';
import VisitsPage from './pages/Visits';
import VisitPlanPage from './pages/VisitPlan';
import VisitAuditPage from './pages/VisitAudit';
import ActivityCommunicationPage from './pages/ActivityCommunication';

function App() {
  const [page, setPage] = useState<PageKey>(DEFAULT_PAGE);
  const [region, setRegion] = useRegion();
  const [booting, setBooting] = useState(true);
  const actionBadges = useActionBadges(region, page);
  const approvals = useApprovals(page);

  useEffect(() => {
    const id = setTimeout(() => setBooting(false), 600);
    return () => clearTimeout(id);
  }, []);

  if (booting) return <AndalusiaLoader />;

  return (
    <Layout
      active={page}
      onNavigate={setPage}
      region={region}
      onRegionChange={setRegion}
      badges={{ 'activity-communication': actionBadges.total, approvals: approvals.waitingOnMe.length }}
      notifications={approvals.waitingOnMe.map((r) => ({
        id: r.id,
        title: `Location approval — ${r.accountName || 'account'}`,
        detail: r.createdBy ? `Requested by ${r.createdBy}` : 'Waiting for your decision',
        page: 'approvals' as const,
      }))}
    >
      {page !== 'approvals' && <ApprovalsNotice count={approvals.waitingOnMe.length} latest={approvals.waitingOnMe[0] || null} onReview={() => setPage('approvals')} />}
      {page === 'approvals' ? (
        <ApprovalsPage approvals={approvals} />
      ) : page === 'collection-plan' ? (
        <CollectionPlanPage region={region} />
      ) : page === 'weekly-targets' ? (
        <WeeklyTargetsPage region={region} />
      ) : page === 'daily-collection' ? (
        <DailyCollectionPage region={region} />
      ) : page === 'dispute-management' ? (
        <DisputeManagementPage region={region} />
      ) : page === 'high-risk-companies' ? (
        <HighRiskCompaniesPage region={region} />
      ) : page === 'sla' ? (
        <SlaPage region={region} />
      ) : page === 'accounts' ? (
        <AccountsPage region={region} />
      ) : page === 'agents' ? (
        <AgentsPage region={region} />
      ) : page === 'visit-plan' ? (
        <VisitPlanPage region={region} />
      ) : page === 'visit-audit' ? (
        <VisitAuditPage region={region} />
      ) : page === 'activity-communication' ? (
        <ActivityCommunicationPage
          region={region}
          onNavigate={setPage}
          monthBadges={actionBadges.months}
          onActionCount={actionBadges.report}
        />
      ) : (
        <VisitsPage region={region} />
      )}
    </Layout>
  );
}

export default App;
