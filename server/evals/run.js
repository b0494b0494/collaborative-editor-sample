// Live evaluation against the configured model, so it only runs by hand. A local model
// keeps the machine busy; ASSISTANT_PROVIDER=anthropic costs money.
//   npm run eval            all cases, one at a time
//   npm run eval -- NAME    a single case
import { createAssistantConfig } from '../assistant/config.js';
import { runAssistant } from '../assistant/harness.js';
import { CASES, applyToText } from './cases.js';

// USD per million tokens: input, output, cache write, cache read
const PRICES = {
  'claude-opus-5-6': [4, 20, 5, 0.2],
  'claude-sonnet-5-6': [2, 10, 2.5, 0.1],
};

const config = createAssistantConfig();
if (!config) {
  console.error('No credentials for the chosen provider');
  process.exit(1);
}
const { name, model, limits } = config;
const selected = CASES.filter((c) => !process.argv[2] || c.name === process.argv[2]);
if (selected.length === 0) {
  console.error(`Unknown case. Available: ${CASES.map((c) => c.name).join(', ')}`);
  process.exit(1);
}

let failed = 0;
let cost = 0;
for (const { name: caseName, instruction, blocks, check } of selected) {
  const startedAt = Date.now();
  const result = await runAssistant({ instruction, blocks, model, limits });
  const passed = !result.stopped && check(applyToText(blocks, result.proposals), result);
  if (!passed) failed += 1;
  const u = result.usage;
  const price = PRICES[name];
  const caseCost = price
    ? (u.input_tokens * price[0] + u.output_tokens * price[1] +
        u.cache_creation_input_tokens * price[2] + u.cache_read_input_tokens * price[3]) / 1e6
    : 0;
  cost += caseCost;
  console.log(
    `${passed ? 'PASS' : 'FAIL'} ${caseName} calls=${result.calls} seconds=${Math.round((Date.now() - startedAt) / 1000)} in=${u.input_tokens} out=${u.output_tokens}` +
      `${result.stopped ? ` stopped=${result.stopped} ${result.errorName ?? ''}` : ''}`,
  );
  // An API error will repeat, so stop instead of spending on every case
  if (result.stopped === 'error') break;
}

console.log(`\n${name}: ${selected.length - failed}/${selected.length} passed`);
if (config.destination === 'Anthropic') {
  console.log(PRICES[name] ? `Estimated cost: $${cost.toFixed(4)}` : 'No price on file for this model');
}
process.exit(failed ? 1 : 0);
