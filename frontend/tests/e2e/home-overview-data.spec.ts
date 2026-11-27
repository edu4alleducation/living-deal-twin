import { expect, test } from '@playwright/test';
import backendTwin from '../../../contracts/fixtures/twin-detail.json';
import twinList from '../../../contracts/fixtures/twin-list.json';
import { backendDeal, backendDealListItem } from '../../src/lib/product-api/backend';
import { buildHomeAttention, buildHomeCalendar, buildHomeChange, buildHomeMarkets, homeSteps, selectHomeAttention } from '../../src/lib/home-overview-data';
import type { HomeCommercial, HomeSchedule } from '../../src/lib/home-overview-data';
import type { Activity, DealDetail } from '../../src/lib/product-api/types';
import type { components } from '../../src/lib/generated/api';

const detail = backendDeal(backendTwin as components['schemas']['DealDetail']);
const deal = backendDealListItem(twinList.items[0] as components['schemas']['DealListItem']);
const receipt = { actor: '00000000-0000-4000-8000-000000000001', at: '2026-11-27T01:00:00Z', text: '订单已确认' };
const schedule: HomeSchedule = { slots: [], orders: [{ deal_id: deal.id, title: deal.title, revision: 1,
  record: { order: receipt }, assignment: { mode: 'onsite', lateness_seconds: 0, test_end: '2026-12-02T07:00:00Z',
    slot: { label: '验收台', start: '2026-12-02T05:00:00Z', end: '2026-12-02T07:00:00Z' },
    freight: { label: '优先空运', departure: '2026-12-02T09:00:00Z', arrival: '2026-12-03T09:00:00Z', cutoff: '2026-12-02T08:00:00Z', cost: 100 } } }] };

test('market shares count each unarchived opportunity once and retain unknown markets', () => {
  const second = { ...deal, id: 'second' };
  const unknown = { ...deal, id: 'unknown' };
  const archived = { ...deal, id: 'archived', status: 'archived' as const };
  const withMarket = (market: string | null): DealDetail => ({ ...detail, opportunity: { ...detail.opportunity!, market } });
  const details = new Map([[deal.id, withMarket('DE')], ['second', withMarket('Germany')], ['unknown', withMarket(null)], ['archived', withMarket('FR')]]);
  expect(buildHomeMarkets([deal, deal, second, unknown, archived], details)).toMatchObject({
    marketDistribution: [{ code: 'DE', label: '德国', count: 2, percent: 66.7 }, { code: 'unknown', label: '未知市场', count: 1, percent: 33.3 }],
    unknownMarketCount: 1, marketCount: 1,
  });
});

test('calendar uses seven Shanghai dates and distinguishes acceptance from planned departure', () => {
  const calendar = buildHomeCalendar(new Date('2026-11-26T20:00:00Z'), schedule, new Map([[deal.id, detail]]));
  expect(calendar.days[0]).toMatchObject({ key: '2026-11-27', weekday: '周五', today: true });
  expect(calendar.days[6].key).toBe('2026-12-03');
  expect(calendar.deliveries).toMatchObject([
    { kind: 'acceptance', dateKey: '2026-12-02', timeLabel: '13:00—15:00', status: '已排程' },
    { kind: 'freight', dateKey: '2026-12-02', timeLabel: '17:00', title: '优先空运', status: '计划发运' },
  ]);
});

test('a provenance tag is not treated as a geographic market', () => {
  const tagged = { ...detail, opportunity: { ...detail.opportunity!, market: 'synthetic' } };
  expect(buildHomeMarkets([deal], new Map([[deal.id, tagged]])).marketDistribution)
    .toEqual([{ code: 'unknown', label: '未知市场', count: 1, percent: 100 }]);
});

test('an agreed order reaches acceptance without pretending acceptance has completed', () => {
  const commercial: HomeCommercial = { revision: 1, phase: 'ongoing', record: { quote: receipt, order: receipt }, blockers: [], screening_hold: false };
  expect(homeSteps(commercial, schedule.orders[0])).toEqual(['complete', 'complete', 'complete', 'current']);
  expect(homeSteps({ ...commercial, phase: 'review', record: {}, blockers: ['缺少测试证据'] })).toEqual(['complete', 'current', 'pending', 'pending']);
  expect(homeSteps()).toEqual(['complete', 'unknown', 'unknown', 'unknown']);
});

test('a delivery requiring replanning enters attention even without an open next action', () => {
  const won = { ...deal, commercial_stage: 'won' as const, next_action: null, recommendation_state: 'ready_for_next_step' as const };
  const changed: HomeSchedule = { ...schedule, orders: [{ ...schedule.orders[0], infeasible_slot: schedule.orders[0].assignment!.slot }] };
  expect(selectHomeAttention([won], changed).map(item => item.id)).toEqual([deal.id]);
  expect(buildHomeAttention(won, detail, undefined, changed.orders[0]).label).toBe('待重排');
});

test('procurement updates display the recorded count and line items with actual actor attribution', () => {
  const event: Activity = { id: 'event', kind: 'enquiry.purchase_schedule', revision: 1, sequence: 1, occurred_at: '2026-11-27T02:46:15Z',
    actor_kind: 'system', actor_display_name: null, summary: '记录 2 项采购明细。', changed_action_ids: [], changed_finding_ids: [],
    payload: { items: [{ model: 'HL-F160', quantity: 120, unit: '台', description: '工业泵' }, { model: 'HL-F160D', quantity: 40, unit: '台' }] } };
  const change = buildHomeChange(event, deal)!;
  expect(change).toMatchObject({ title: '记录采购明细', actorLabel: '系统记录' });
  expect(change.subtitle).toContain('2 项采购明细');
  expect(change.details[0].value).toBe('HL-F160 · 120 台 · 工业泵');
  expect(change.timeLabel).toContain('10:46:15');
});
