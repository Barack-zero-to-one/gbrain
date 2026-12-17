/**
 * The human view of a served-memory report (`gbrain why`, op `served_memory`): items that no longer hold first,
 * each with the fact that replaced it when there is one.
 */
import type { WhyItem, WhyReport } from './report.ts';

const STATUS_LABEL: Record<string, string> = {
  superseded: 'SUPERSEDED', forgotten: 'FORGOTTEN', expired: 'EXPIRED', missing: 'MISSING', deleted: 'DELETED', current: 'current',
};

function line(item: WhyItem): string {
  const served = `served ${item.times_served}x, last ${item.last_served.slice(0, 16).replace('T', ' ')} (${item.verbs.join(', ')})`;
  const head = item.kind === 'fact'
    ? `  [${STATUS_LABEL[item.status]}] fact ${item.id}: ${item.text ?? '(no longer in the brain)'}`
    : `  [${STATUS_LABEL[item.status]}] page ${item.slug} (source ${item.source_id})`;
  const replaced = item.replaced_by ? `\n      now: fact ${item.replaced_by.id}: ${item.replaced_by.text ?? '(text not shown)'}` : '';
  return `${head}${replaced}\n      ${served}`;
}

export function renderWhy(report: WhyReport): string {
  if (report.items.length === 0) return 'No memory was served to your agent in this window.';
  const total = report.items.length;
  const head = report.stale > 0
    ? `${report.stale} of the ${total} item${total === 1 ? '' : 's'} your agent was given ${report.stale === 1 ? 'is' : 'are'} no longer true or no longer exist${report.stale === 1 ? 's' : ''}.`
    : total === 1 ? 'The item your agent was given still holds.' : `All ${total} items your agent was given still hold.`;
  return [head, `(${report.calls} memory call${report.calls === 1 ? '' : 's'})`, '', ...report.items.map(line)].join('\n');
}
