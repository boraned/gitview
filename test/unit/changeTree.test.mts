import test from 'node:test';
import assert from 'node:assert/strict';
import { buildChangeTree, dirPaths, flattenTree } from '../../src/lib/changeTree.ts';

type R = { path: string; added: number | null; removed: number | null };
const rows: R[] = [
  { path: 'scripts/enemy/brain.gd', added: 4, removed: 1 },
  { path: 'README.md', added: 1, removed: null },
  { path: 'scripts/player.gd', added: 2, removed: 2 },
  { path: 'art/ui/icons/coin.png', added: null, removed: null },
  { path: 'scripts/enemy/spawn.gd', added: 3, removed: 0 },
];
const tree = () => buildChangeTree(rows, (r) => r.path, (r) => r);
const label = (items: ReturnType<typeof flattenTree<R>>) =>
  items.map((i) => `${'  '.repeat(i.depth)}${i.kind === 'dir' ? `${i.dir.name}/ ${i.dir.count}` : i.row.path.split('/').pop()}`);

test('groups changes by folder, folders first, single-child chains compacted', () => {
  assert.deepEqual(label(flattenTree(tree(), () => true)), [
    'art/ui/icons/ 1',
    '  coin.png',
    'scripts/ 3',
    '  enemy/ 2',
    '    brain.gd',
    '    spawn.gd',
    '  player.gd',
    'README.md',
  ]);
});

test('folders sum their files and keep the list order inside', () => {
  const scripts = tree().dirs.find((d) => d.name === 'scripts')!;
  assert.equal(scripts.added, 9);
  assert.equal(scripts.removed, 3);
  assert.equal(scripts.dirs[0].path, 'scripts/enemy');
  assert.deepEqual(scripts.dirs[0].rows.map((r) => r.path), ['scripts/enemy/brain.gd', 'scripts/enemy/spawn.gd']);
  const compacted = tree().dirs[0];
  assert.equal(compacted.path, 'art/ui/icons', 'a compacted row keys on its deepest folder');
});

test('closed folders hide what is under them', () => {
  const items = flattenTree(tree(), (d) => d.path !== 'scripts');
  assert.deepEqual(label(items), ['art/ui/icons/ 1', '  coin.png', 'scripts/ 3', 'README.md']);
  assert.deepEqual(dirPaths(tree()), ['art/ui/icons', 'scripts', 'scripts/enemy']);
});
