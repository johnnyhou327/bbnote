import { useMemo } from 'react';
import type { Goal } from '../db/types';
import { buildMetricReader, type MetricReading } from '../lib/metricReadings';
import { useAllSets, useBodyMetrics } from './useData';

export type { MetricReading };

/**
 * 把目标换算成「当前值 + 历史序列」的 hook 版。
 *
 * 换算逻辑在 `lib/metricReadings.ts` 的纯函数里 —— 目标页、进步页、回顾页、
 * AI 摘要和 repo 里的达成标记共用同一份，口径散开就会出现
 * 「卡片写着已达成、摘要里写着还差 5kg」。
 */
export function useMetricReadings(): (goal: Goal) => MetricReading {
  const metrics = useBodyMetrics();
  const allSets = useAllSets();

  return useMemo(
    () => buildMetricReader(metrics ?? [], allSets ?? []),
    [metrics, allSets],
  );
}
