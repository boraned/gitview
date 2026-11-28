// Groups changed files by folder: a tree per added folder, with single-child folder chains
// compacted into one row ("src/components"), the way git tools show changes as a tree.
// Pure and type-only imports, so the unit tests run it straight from source.

export interface ChangeDir<R> {
  name: string; // shown label; a compacted chain reads "a/b/c"
  path: string; // full path inside the folder, '' for the top
  dirs: ChangeDir<R>[];
  rows: R[];
  count: number;
  added: number;
  removed: number;
}

export type TreeItem<R> =
  | { kind: 'dir'; dir: ChangeDir<R>; depth: number; open: boolean }
  | { kind: 'file'; row: R; depth: number };

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** `rows` keep their order inside each folder, so the list's sort still applies there. */
export function buildChangeTree<R>(rows: R[], pathOf: (r: R) => string, stats: (r: R) => { added: number | null; removed: number | null }) {
  const top: ChangeDir<R> = { name: '', path: '', dirs: [], rows: [], count: 0, added: 0, removed: 0 };
  const index = new Map<string, ChangeDir<R>>([['', top]]);
  for (const row of rows) {
    const parts = pathOf(row).split('/');
    const { added, removed } = stats(row);
    let node = top;
    const bump = (d: ChangeDir<R>) => {
      d.count++;
      d.added += added || 0;
      d.removed += removed || 0;
    };
    bump(node);
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/');
      let next = index.get(p);
      if (!next) {
        next = { name: parts[i], path: p, dirs: [], rows: [], count: 0, added: 0, removed: 0 };
        index.set(p, next);
        node.dirs.push(next);
      }
      bump(next);
      node = next;
    }
    node.rows.push(row);
  }
  const finish = (dir: ChangeDir<R>): ChangeDir<R> => {
    dir.dirs = dir.dirs
      .map((sub) => {
        let d = sub;
        while (!d.rows.length && d.dirs.length === 1) d = { ...d.dirs[0], name: `${d.name}/${d.dirs[0].name}` };
        return finish(d);
      })
      .sort((a, b) => byName(a.name, b.name));
    return dir;
  };
  return finish(top);
}

/** Folders first, then files; a closed folder hides everything under it. */
export function flattenTree<R>(top: ChangeDir<R>, isOpen: (dir: ChangeDir<R>) => boolean, depth = 0): TreeItem<R>[] {
  const out: TreeItem<R>[] = [];
  const walk = (dir: ChangeDir<R>, d: number) => {
    for (const sub of dir.dirs) {
      const open = isOpen(sub);
      out.push({ kind: 'dir', dir: sub, depth: d, open });
      if (open) walk(sub, d + 1);
    }
    for (const row of dir.rows) out.push({ kind: 'file', row, depth: d });
  };
  walk(top, depth);
  return out;
}

/** Every folder path in the tree (for expand / collapse all). */
export function dirPaths<R>(top: ChangeDir<R>) {
  const out: string[] = [];
  const walk = (dir: ChangeDir<R>) => {
    for (const sub of dir.dirs) {
      out.push(sub.path);
      walk(sub);
    }
  };
  walk(top);
  return out;
}
