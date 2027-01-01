import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { EditorState } from '@tiptap/pm/state';
import { toRequestBlocks } from '../src/assistant/blocks.js';
import { applyProposal, rebaseProposals } from '../src/assistant/applyProposal.js';

const schema = getSchema([StarterKit]);
const paragraph = (...content) => ({ type: 'paragraph', content: content.map((c) => (typeof c === 'string' ? { type: 'text', text: c } : c)) });
const bold = (text) => ({ type: 'text', text, marks: [{ type: 'bold' }] });
const create = (...content) => EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content }) });
const texts = (state) => toRequestBlocks(state.doc).map((b) => b.text);
const apply = (state, proposal) => {
  const result = applyProposal(state, proposal);
  return { ...result, state: result.tr ? state.apply(result.tr) : state };
};
const replace = (id, blockText, oldText, newText, blockIndex = 0) => ({ id, kind: 'replace', blockIndex, blockText, oldText, newText });

test('replaces only the target and keeps other formatting', () => {
  const state = create(paragraph(bold('Hello'), ' wrold!'));
  const result = apply(state, replace('p1', 'Hello wrold!', 'wrold', 'world'));
  assert.deepEqual(texts(result.state), ['Hello world!']);
  assert.equal(result.state.doc.firstChild.firstChild.marks[0].type.name, 'bold');
});

test('refuses outdated proposals', () => {
  const state = create(paragraph('changed since'));
  assert.equal(applyProposal(state, replace('p1', 'original', 'original', 'x')).status, 'outdated');
});

test('finds a block that moved', () => {
  const state = create(paragraph('new first'), paragraph('target'));
  assert.deepEqual(texts(apply(state, replace('p1', 'target', 'target', 'done')).state), ['new first', 'done']);
});

test('keeps two proposals for the same block valid', () => {
  let proposals = [replace('p1', 'aaa bbb', 'aaa', 'A'), replace('p2', 'aaa bbb', 'bbb', 'B')];
  const first = apply(create(paragraph('aaa bbb')), proposals[0]);
  proposals = rebaseProposals(proposals, proposals[0], first.blockText);
  assert.deepEqual(texts(apply(first.state, proposals[1]).state), ['A B']);
});

test('inserts paragraphs after a list and at the start', () => {
  const list = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('item')] }] };
  const after = apply(create(list), { kind: 'insert', blockIndex: 0, blockText: 'item', newText: 'one\ntwo' });
  assert.deepEqual(texts(after.state), ['item', 'one', 'two']);
  assert.equal(after.state.doc.child(1).type.name, 'paragraph');
  const start = apply(create(paragraph('body')), { kind: 'insert', blockIndex: -1, blockText: null, newText: 'title' });
  assert.deepEqual(texts(start.state), ['title', 'body']);
});

test('deletes a block together with an emptied list', () => {
  const list = { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('item')] }] };
  const result = apply(create(paragraph('keep'), list), { kind: 'delete', blockIndex: 1, blockText: 'item' });
  assert.deepEqual(texts(result.state), ['keep']);
  assert.equal(result.state.doc.childCount, 1);
});
