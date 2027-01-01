import { listTextblocks } from './blocks.js';

// The block the proposal was made for, as long as its text is unchanged
function findBlock(doc, proposal) {
  const blocks = listTextblocks(doc);
  if (blocks[proposal.blockIndex]?.text === proposal.blockText) return blocks[proposal.blockIndex];
  const matches = blocks.filter((block) => block.text === proposal.blockText);
  return matches.length === 1 ? matches[0] : null;
}

// Builds one transaction for an accepted proposal, or reports that it is outdated
export function applyProposal(state, proposal) {
  const { kind, blockIndex, oldText, newText } = proposal;
  const { schema } = state;
  const tr = state.tr;
  const paragraphs = () =>
    newText
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => schema.nodes.paragraph.create(null, schema.text(line)));

  if (kind === 'insert' && blockIndex === -1) return { status: 'applied', tr: tr.insert(0, paragraphs()) };

  const block = findBlock(state.doc, proposal);
  if (!block) return { status: 'outdated' };

  if (kind === 'insert') {
    // Insert after the whole top-level node, so that lists stay intact
    const $pos = state.doc.resolve(block.pos);
    const end = $pos.depth === 0 ? block.pos + block.node.nodeSize : $pos.after(1);
    return { status: 'applied', tr: tr.insert(end, paragraphs()) };
  }

  if (kind === 'delete') {
    // Also remove wrappers (list item, list) that would be left empty
    const $pos = state.doc.resolve(block.pos);
    let from = block.pos;
    let to = block.pos + block.node.nodeSize;
    for (let depth = $pos.depth; depth > 0 && $pos.node(depth).childCount === 1; depth--) {
      from = $pos.before(depth);
      to = $pos.after(depth);
    }
    return { status: 'applied', tr: tr.delete(from, to) };
  }

  const start = block.text.indexOf(oldText);
  if (start === -1) return { status: 'outdated' };
  const from = block.pos + 1 + start;
  tr.insertText(newText, from, from + oldText.length);
  const blockText = block.text.slice(0, start) + newText + block.text.slice(start + oldText.length);
  return { status: 'applied', tr, blockText };
}

// Keeps the remaining proposals valid after one of them was applied
export function rebaseProposals(proposals, applied, blockText) {
  return proposals.map((p) => {
    if (p.id === applied.id) return p;
    if (applied.kind === 'replace' && p.blockIndex === applied.blockIndex && p.blockText === applied.blockText) {
      return { ...p, blockText };
    }
    const shift = { insert: 1, delete: -1, replace: 0 }[applied.kind];
    return p.blockIndex > applied.blockIndex ? { ...p, blockIndex: p.blockIndex + shift } : p;
  });
}
