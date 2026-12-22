import { collectUsageSnapshot, formatTokens } from './server.js';

const formatPlan = (plan) => {
  const lines = [`${plan.name}${plan.plan ? ` (${plan.plan})` : ''}:`];
  if (!plan.windows?.length) {
    lines.push(`  ${plan.note ?? plan.error ?? 'unavailable'}`);
  } else {
    for (const w of plan.windows) {
      lines.push(`  ${w.label}: ${Math.round(w.percent)}% used${w.resetsAt ? ` · resets ${new Date(w.resetsAt).toLocaleString()}` : ''}${w.eta ? ` (${w.eta})` : ''}`);
    }
  }
  if (plan.credits) lines.push(`  ${plan.credits}`);
  if (plan.error) lines.push(`  ! ${plan.error}${plan.stale ? ' (stale)' : ''}`);
  return lines.join('\n');
};

export default function providerUsageTools(pi) {
  pi.registerTool({
    name: 'check_usage',
    label: 'Check provider usage',
    description: 'Check OpenCode Go and ChatGPT plan usage/quota plus local token activity. Returns each limit window as percent used with reset info.',
    parameters: { type: 'object', properties: {} },
    async execute() {
      const snap = await collectUsageSnapshot();
      const lines = ['Provider usage (percent = used)'];
      if (snap.plans.length === 0) lines.push('No provider limits available. Sign in to OpenCode Go or ChatGPT in Pi.');
      for (const plan of snap.plans) lines.push(formatPlan(plan));
      if (snap.local.providers.length > 0) {
        lines.push('Local tokens (30 days):');
        for (const p of snap.local.providers) lines.push(`  ${p.provider}: ${formatTokens(p.tokens)} tokens, ${p.calls} calls`);
      }
      return { content: [{ type: 'text', text: lines.join('\n') }], details: { plans: snap.plans, local: snap.local } };
    },
  });
  pi.on('session_start', () => {
    try {
      const active = pi.getActiveTools();
      if (!active.includes('check_usage')) pi.setActiveTools([...active, 'check_usage']);
    } catch {}
  });
}
