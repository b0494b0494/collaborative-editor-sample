// Every textblock of the editor document, in order. Hard breaks read as "\n",
// which keeps string offsets equal to ProseMirror offsets inside a block.
export function listTextblocks(doc) {
  const blocks = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    blocks.push({ pos, node, text: node.textBetween(0, node.content.size, undefined, '\n') });
    return false;
  });
  return blocks;
}

export const toRequestBlocks = (doc) =>
  listTextblocks(doc).map(({ node, text }, index) => ({ index, type: node.type.name, text }));
