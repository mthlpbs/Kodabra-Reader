import test from 'node:test';
import assert from 'node:assert/strict';
import { nestFlatToc, hasNestedTocItems } from './toc-tree.js';

test('nestFlatToc preserves flat lists at root level when all levels match', () => {
  const flat = [
    { title: 'Chapter 1', level: 0 },
    { title: 'Chapter 2', level: 0 },
    { title: 'Chapter 3', level: 0 },
  ];
  const tree = nestFlatToc(flat, (x) => x.level);
  assert.equal(tree.length, 3);
  assert.deepEqual(tree.map((n) => n.item.title), ['Chapter 1', 'Chapter 2', 'Chapter 3']);
  assert.equal(hasNestedTocItems(tree), false);
});

test('nestFlatToc nests multi-level eBook chapters and skipped Markdown heading levels accurately', () => {
  const headings = [
    { id: 'intro', text: 'Introduction', level: 1 },
    { id: 'deep', text: 'Key Concepts', level: 3 },
    { id: 'types', text: 'Values, Types, and Operators', level: 2 },
    { id: 'numbers', text: 'Numbers', level: 3 },
    { id: 'strings', text: 'Strings', level: 3 },
    { id: 'ch2', text: 'Program Structure', level: 1 },
  ];

  const tree = nestFlatToc(headings, (h) => h.level);
  assert.equal(hasNestedTocItems(tree), true);
  assert.deepEqual(tree.map((n) => n.item.text), ['Introduction', 'Program Structure']);
  assert.equal(tree[1].children.length, 0);

  const introKids = tree[0].children;
  assert.deepEqual(introKids.map((n) => n.item.text), ['Key Concepts', 'Values, Types, and Operators']);
  assert.equal(introKids[0].children.length, 0);
  assert.deepEqual(introKids[1].children.map((n) => n.item.text), ['Numbers', 'Strings']);
});

test('nestFlatToc handles documents starting at deeper levels and promotes shallower roots', () => {
  const items = [
    { title: 'Overview', level: 2 },
    { title: 'Detail', level: 4 },
    { title: 'Part I', level: 1 },
    { title: 'Section 1.1', level: 2 },
    { title: 'Overview 2', level: 2 },
  ];
  const tree = nestFlatToc(items, (x) => x.level);
  assert.deepEqual(tree.map((n) => n.item.title), ['Overview', 'Part I']);
  assert.deepEqual(tree[0].children.map((n) => n.item.title), ['Detail']);
  assert.deepEqual(tree[1].children.map((n) => n.item.title), ['Section 1.1', 'Overview 2']);
  assert.deepEqual(nestFlatToc([]), []);
});
