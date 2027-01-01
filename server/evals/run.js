// Live evaluation against the local model. It keeps the machine busy, so it only runs by hand.
//   npm run eval            all cases, one at a time
//   npm run eval -- NAME    a single case
import { createAssistantConfig } from '../assistant/config.js';
import { runAssistant } from '../assistant/harness.js';
import { CASES, applyToText } from './cases.js';

const { name, model, limits } = createAssistantConfig();
const selected = CASES.filter((c) => !process.argv[2] || c.name === process.argv[2]);
if (selected.length === 0) {
  console.error(`Unknown case. Available: ${CASES.map((c) => c.name).join(', ')}`);
  process.exit(1);
}

let failed = 0;
for (const { name: caseName, instruction, blocks, check } of selected) {
  const startedAt = Date.now();
  const result = await runAssistant({ instruction, blocks, model, limits });
  const passed = !result.stopped && check(applyToText(blocks, result.proposals), result);
  if (!passed) failed += 1;
  const u = result.usage;
  console.log(
    `${passed ? 'PASS' : 'FAIL'} ${caseName} calls=${result.calls} seconds=${Math.round((Date.now() - startedAt) / 1000)} in=${u.input_tokens} out=${u.output_tokens}` +
      `${result.stopped ? ` stopped=${result.stopped} ${result.errorName ?? ''}` : ''}`,
  );
  // A server error will repeat
  if (result.stopped === 'error') break;
}

console.log(`\n${name}: ${selected.length - failed}/${selected.length} passed`);
process.exit(failed ? 1 : 0);
