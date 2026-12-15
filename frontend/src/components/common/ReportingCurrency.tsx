import { useState } from 'react';
import type { FinancialSummary } from '@/types';

export function useReportingCurrency(summary?: FinancialSummary, budgets: string[] = []) {
  const [selected, setSelected] = useState('');
  const options = new Set([...Object.keys(summary?.byCurrency ?? {}), ...budgets]);
  if (summary && (summary.hasFinancialData || !options.size)) options.add(summary.currency);
  const currency = options.has(selected) ? selected
    : summary && options.has(summary.currency) ? summary.currency : [...options][0] ?? 'USD';
  const financials = summary?.byCurrency?.[currency] ?? (currency === summary?.currency ? summary : undefined);
  const selector = options.size > 1 && (
    <label className="flex items-center gap-3 text-sm font-medium">
      Reporting currency
      <select className="rounded-lg border border-slate-400 bg-white dark:bg-slate-900 px-3 py-2"
        value={currency} onChange={event => setSelected(event.target.value)}>
        {[...options].sort().map(code => <option key={code}>{code}</option>)}
      </select>
    </label>
  );
  return { financials, currency, selector };
}
