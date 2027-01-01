const MAX_TEXT_LENGTH = 5000;

const tool = (name, description, properties) => ({
  name,
  description,
  strict: true,
  eager_input_streaming: true,
  input_schema: {
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  },
});

const string = (description) => ({ type: 'string', description });
const integer = (description) => ({ type: 'integer', description });
const reason = string('One short sentence shown to the user');

export const TOOLS = [
  tool('propose_replace', 'Propose replacing an exact piece of text inside one block.', {
    block_index: integer('Index of the block'),
    old_text: string('Text copied exactly from the block. It must occur only once there. Keep it short.'),
    new_text: string('Replacement text'),
    reason,
  }),
  tool('propose_insert', 'Propose new paragraphs after a block. Separate paragraphs with a newline.', {
    after_block_index: integer('Index of the block to insert after, or -1 for the start'),
    text: string('Text of the new paragraphs'),
    reason,
  }),
  tool('propose_delete', 'Propose deleting one whole block.', {
    block_index: integer('Index of the block'),
    reason,
  }),
];

// Validates tool calls against the submitted blocks and collects the valid ones.
// Nothing here touches the stored document.
export function createProposalCollector(blocks, maxProposals) {
  const proposals = [];
  const ranges = new Map(); // block index -> replaced [start, end) ranges

  const fail = (message) => ({ ok: false, message });

  function validate(name, input) {
    const isText = (value) => typeof value === 'string' && value.length <= MAX_TEXT_LENGTH;
    if (!input || typeof input !== 'object' || !isText(input.reason)) return fail('Invalid input');
    if (proposals.length >= maxProposals) return fail('Too many proposals');

    const index = name === 'propose_insert' ? input.after_block_index : input.block_index;
    const lowest = name === 'propose_insert' ? -1 : 0;
    if (!Number.isInteger(index) || index < lowest || index >= blocks.length) {
      return fail('Block index out of range');
    }
    const block = blocks[index];
    const sameBlock = proposals.filter((p) => p.blockIndex === index);
    const base = { kind: name.replace('propose_', ''), blockIndex: index, blockText: block?.text ?? null, reason: input.reason };

    if (sameBlock.some((p) => p.kind === 'delete')) return fail('That block is already proposed for deletion');

    if (name === 'propose_delete') {
      if (sameBlock.length > 0) return fail('That block already has a proposal');
      return { ok: true, proposal: base };
    }

    if (name === 'propose_insert') {
      if (!isText(input.text) || !input.text.trim()) return fail('Text must not be empty');
      if (sameBlock.some((p) => p.kind === 'insert')) {
        return fail('There is already an insertion here. Put all paragraphs in one call.');
      }
      return { ok: true, proposal: { ...base, newText: input.text } };
    }

    const { old_text: oldText, new_text: newText } = input;
    if (!isText(oldText) || !oldText || !isText(newText)) return fail('Invalid old_text or new_text');
    if (newText.includes('\n') && block.type !== 'codeBlock') return fail('new_text must not contain newlines');
    const start = block.text.indexOf(oldText);
    if (start === -1) return fail('old_text was not found in that block');
    if (block.text.indexOf(oldText, start + 1) !== -1) return fail('old_text occurs more than once; include more context');
    const end = start + oldText.length;
    const taken = ranges.get(index) ?? [];
    if (taken.some(([from, to]) => start < to && from < end)) return fail('Overlaps an earlier proposal');
    ranges.set(index, [...taken, [start, end]]);
    return { ok: true, proposal: { ...base, oldText, newText } };
  }

  return {
    proposals,
    add(name, input) {
      if (!TOOLS.some((t) => t.name === name)) return fail('Unknown tool');
      const result = validate(name, input);
      if (!result.ok) return result;
      proposals.push({ id: `p${proposals.length + 1}`, ...result.proposal });
      return { ok: true, message: 'Proposal recorded' };
    },
  };
}
