import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getCategoryDistribution,
  getClustersInWindow,
  getComplaintVolumeTrend,
  getComplaintsInWindow,
  getDashboardStats,
  getDepartmentPerformance,
  getEmergingIssues,
  getRootCauseAnalysis,
  getWardHotspots,
  isDateInWindow,
  resolveDateWindow,
} from '../server/analysis';
import { BASE_DATE_STR, dayOffset, daysBetween, store } from '../server/store';

test('date utilities and resolveDateWindow handle presets and custom ranges', () => {
  assert.equal(dayOffset(0), BASE_DATE_STR);
  assert.equal(daysBetween('2026-11-20', '2026-11-30'), 10);

  assert.equal(resolveDateWindow({ dateRange: 'all' }), null);
  assert.equal(resolveDateWindow({ dateRange: 'invalid' }), null);

  const last7 = resolveDateWindow({ dateRange: 'Last 7 days' });
  assert.equal(last7?.days, 7);
  assert.equal(last7?.startDate, dayOffset(7));

  const ytd = resolveDateWindow({ dateRange: 'This year' });
  assert.equal(ytd?.startDate, '2026-01-01');
  assert.equal(ytd?.label, 'This year');

  const custom = resolveDateWindow({ startDate: '2026-11-01', endDate: '2026-11-15' });
  assert.equal(custom?.startDate, '2026-11-01');
  assert.equal(custom?.endDate, '2026-11-15');
  assert.equal(isDateInWindow('2026-11-10', custom), true);
  assert.equal(isDateInWindow('2026-11-20', custom), false);
});

test('seeded store produces deterministic clusters and preventive actions', () => {
  assert.equal(store.complaints.length >= 120, true);
  assert.equal(store.clusters.length > 0, true);
  assert.equal(store.actions.length > 0, true);

  for (const cl of store.clusters) {
    assert.ok(cl.count >= 2);
    assert.ok(['Critical', 'High', 'Medium'].includes(cl.severity));
  }
});

test('dashboard KPIs and volume trends aggregate accurately across granularities', () => {
  const kpis = getDashboardStats(store.complaints);
  assert.equal(kpis.length, 5);
  assert.equal(kpis[0].label, 'Total Complaints');
  assert.equal(kpis[0].value, store.complaints.length);

  const emptyKpis = getDashboardStats([]);
  assert.equal(emptyKpis[0].value, 0);
  assert.equal(emptyKpis[4].value, '0%');

  const daily = getComplaintVolumeTrend('daily');
  const weekly = getComplaintVolumeTrend('weekly');
  const monthly = getComplaintVolumeTrend('monthly');

  assert.ok(daily.length > 0);
  assert.ok(weekly.length > 0);
  assert.ok(monthly.length > 0);
  assert.ok(daily.length >= weekly.length);
  assert.ok(weekly.length >= monthly.length);
});

test('ward hotspots, category distribution, department metrics, and root-cause analysis', () => {
  const window30 = resolveDateWindow({ days: '30' });
  const scoped = getComplaintsInWindow(window30);
  assert.ok(scoped.length > 0 && scoped.length <= store.complaints.length);

  const cats = getCategoryDistribution(scoped);
  assert.ok(cats.length > 0);
  const catSum = cats.reduce((acc, item) => acc + item.value, 0);
  assert.equal(catSum, scoped.length);

  const depts = getDepartmentPerformance(scoped);
  assert.equal(depts.length, 6);

  const hotspots = getWardHotspots(window30);
  assert.equal(hotspots.length, 5);
  for (const w of hotspots) {
    assert.ok(['High', 'Medium', 'Low'].includes(w.densityLevel));
    assert.equal(w.pending + w.resolved, w.total);
  }

  const waterHotspots = getWardHotspots(window30, { category: 'water' });
  const waterSum = waterHotspots.reduce((acc, w) => acc + w.total, 0);
  assert.equal(
    waterSum,
    scoped.filter((c) => c.category === 'water').length,
  );

  const clusters = getClustersInWindow(window30);
  assert.ok(clusters.length > 0);
  const rc = getRootCauseAnalysis(clusters[0].id, window30);
  assert.ok(rc !== null);
  assert.ok(rc.evidence.length >= 4);
  assert.ok(rc.rootCauses.length > 0);
  assert.match(rc.disclaimer, /not confirmed causes/i);
  assert.equal(getRootCauseAnalysis('NON_EXISTENT_CLUSTER'), null);

  const emerging = getEmergingIssues(scoped, window30);
  assert.ok(Array.isArray(emerging));
  assert.ok(emerging.length <= 5);
});
