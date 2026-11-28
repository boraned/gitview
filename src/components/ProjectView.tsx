import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, ChevronDown, ChevronRight, CircleAlert, Folder, FolderOpen, FolderPlus, FoldVertical, GitBranch,
  History, House, FolderTree, Layers, List, ListFilter, ListTree, PanelLeft, PanelLeftClose, RefreshCw, RotateCcw, Search,
  Settings2, UnfoldVertical, X,
} from 'lucide-react';
import { COMPACT, NARROW, useResizer, useStored, useWindowWidth } from '../lib/layout';
import type { ChangedFile, FileListing, Prefs, Project, Repo, ScanResult, Status } from '../types';
import { api, errorText, fileKey } from '../lib/api';
import { num, shortDir, splitPath, timeAgo } from '../lib/format';
import { FileIcon, LineStats, Spinner, StatusBadge } from './bits';
import { DiffPanel, type PanelTarget } from './DiffPanel';
import { HistoryView } from './HistoryView';
import { FilesView } from './FilesView';
import { buildChangeTree, dirPaths, flattenTree, type ChangeDir } from '../lib/changeTree';
import { useChunks } from '../lib/chunks';

type Filter = 'all' | 'code' | 'assets';

interface Row {
  key: string;
  repo: Repo;
  file: ChangedFile;
}

type Entry =
  | { kind: 'group'; key: string; group: { repo: Repo; rows: Row[] }; open: boolean }
  | { kind: 'dir'; key: string; repo: Repo; dir: ChangeDir<Row>; depth: number; open: boolean }
  | { kind: 'file'; key: string; row: Row; depth: number }; // depth -1: flat list row

const INDENT = 14;
const dirKey = (root: string, dir: string) => `${root}\u0000${dir}/`;

const GODOT_META = /\.(uid|import)$/i;
const STATUS_ORDER: Record<string, number> = { '!': 0, M: 1, R: 2, A: 3, U: 4, D: 5, C: 6, T: 7 };

function useNow(ms = 15000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Sidebar({ project, scan, activeRoot, onRoot, onAddFolder, onResetBaseline, overlay }: {
  project: Project;
  scan: ScanResult | null;
  activeRoot: string | null;
  onRoot: (root: string | null) => void;
  onAddFolder: () => void;
  onResetBaseline: (repo: Repo) => void;
  overlay: boolean;
}) {
  const repos = scan?.repos || [];
  const total = repos.reduce((n, r) => n + r.files.length, 0);
  return (
    <aside className={`sidebar ${overlay ? 'overlay' : ''}`}>
      <div className="side-head">
        <span>Folders</span>
        <span className="count">{repos.length || ''}</span>
      </div>
      <nav className="side-list">
        <button className={`folder ${activeRoot === null ? 'on' : ''}`} onClick={() => onRoot(null)}>
          <Layers size={15} className="folder-icon" />
          <span className="folder-main">
            <span className="folder-name">All folders</span>
            <span className="folder-sub">{`${project.roots.length} folder${project.roots.length === 1 ? '' : 's'}`}</span>
          </span>
          <span className="pill">{num(total)}</span>
        </button>
        <div className="side-sep" />
        {repos.map((repo) => (
          <div key={repo.path} className={`folder-wrap ${activeRoot === repo.path ? 'on' : ''}`}>
            <button className={`folder ${activeRoot === repo.path ? 'on' : ''} ${repo.files.length ? '' : 'clean'}`} onClick={() => onRoot(repo.path)} title={repo.path}>
              {repo.error ? <CircleAlert size={15} className="folder-icon err" /> : repo.kind === 'git' ? <GitBranch size={15} className="folder-icon" /> : <Folder size={15} className="folder-icon" />}
              <span className="folder-main">
                <span className="folder-name">{repo.name}</span>
                <span className="folder-sub">
                  {repo.error
                    ? repo.error
                    : repo.kind === 'git'
                      ? (
                        <>
                          {repo.branch && repo.branch !== repo.name
                            ? repo.branch
                            : repo.branch && repo.oid
                              ? `at ${repo.oid.slice(0, 7)}`
                              : repo.oid
                                ? `detached ${repo.oid.slice(0, 7)}`
                                : 'no commits'}
                          {repo.ahead ? <span className="ab"><ArrowUp size={10} />{repo.ahead}</span> : null}
                          {repo.behind ? <span className="ab"><ArrowDown size={10} />{repo.behind}</span> : null}
                        </>
                      )
                      : `baseline ${timeAgo(repo.baselineAt)}`}
                </span>
              </span>
              <span className={`pill ${repo.files.length ? '' : 'zero'}`}>{repo.error ? '!' : num(repo.files.length)}</span>
            </button>
            {repo.kind === 'plain' ? (
              <button className="folder-action" title="Reset baseline: treat the folder as it is now as unchanged" onClick={() => onResetBaseline(repo)}>
                <RotateCcw size={13} />
              </button>
            ) : null}
          </div>
        ))}
        {!scan ? (
          <div className="side-loading">
            <Spinner /> Discovering folders…
          </div>
        ) : null}
      </nav>
      <button className="side-add" onClick={onAddFolder}>
        <FolderPlus size={15} /> Add folder
      </button>
    </aside>
  );
}

export function ProjectView({ project, prefs, onPrefs, onHome, onSettings, onProjectChange, themeVersion }: {
  project: Project;
  prefs: Prefs;
  onPrefs: (p: Partial<Prefs>) => void;
  onHome: () => void;
  onSettings: () => void;
  onProjectChange: (p: Project) => void;
  themeVersion: number;
}) {
  const [tab, setTab] = useState<'changes' | 'history' | 'files'>('changes');
  const [listing, setListing] = useState<FileListing | null>(null);
  const [listingError, setListingError] = useState<string | null>(null);
  const filesSearchRef = useRef<HTMLInputElement>(null);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [activeRoot, setActiveRoot] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const now = useNow();

  // ------------------------------------------------------------- layout
  const width = useWindowWidth();
  const narrow = width < NARROW;
  const compact = width < COMPACT;
  const [sidebarPref, setSidebarPref] = useStored('sidebar', true);
  const [sidebarOpen, setSidebarOpen] = useState(sidebarPref && !compact);
  const [listWidth, setListWidth] = useStored('listWidth', 360);
  const [focus, setFocus] = useStored('focus', false);
  const [showFile, setShowFile] = useState(false); // narrow windows: file view replaces the list

  useEffect(() => setSidebarOpen(compact ? false : sidebarPref), [compact]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      if (!compact) setSidebarPref(!open);
      return !open;
    });
    setFocus(false);
  }, [compact, setSidebarPref, setFocus]);

  const fileOnly = narrow ? showFile : focus;
  const sidebarVisible = sidebarOpen && !fileOnly;
  const sidebarOverlay = sidebarVisible && compact;
  const maxList = Math.max(260, Math.min(640, (width - (sidebarVisible && !sidebarOverlay ? 236 : 0)) * 0.5));
  const effectiveList = Math.min(listWidth, maxList);
  const resizer = useResizer(effectiveList, setListWidth, 240, maxList);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    setScanning(true);
    try {
      const result = await api.scan(project.id);
      setScan(result);
      setScanError(null);
    } catch (e) {
      setScanError(errorText(e));
    } finally {
      busy.current = false;
      setScanning(false);
    }
  }, [project.id]);

  useEffect(() => {
    setScan(null);
    setSelected(null);
    setActiveRoot(null);
    refresh();
  }, [refresh]);

  useEffect(() => {
    const t = setInterval(() => {
      if (!document.hidden && tab !== 'history') refresh();
    }, prefs.interval * 1000);
    return () => clearInterval(t);
  }, [refresh, prefs.interval, tab]);

  useEffect(() => {
    const onFocus = () => refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refresh]);

  // ------------------------------------------------------------- every file (Files tab)

  const listingBusy = useRef(false);
  const loadListing = useCallback(async () => {
    if (listingBusy.current) return;
    listingBusy.current = true;
    try {
      setListing(await api.listFiles(project.id));
      setListingError(null);
    } catch (e) {
      setListingError(errorText(e));
    } finally {
      listingBusy.current = false;
    }
  }, [project.id]);

  useEffect(() => setListing(null), [project.id]);
  // re-list whenever a scan lands (interval, focus, R) while the tab is open, and when a folder is added
  useEffect(() => {
    if (tab === 'files') loadListing();
  }, [tab, scan?.scannedAt, project.roots.length, loadListing]);

  const statuses = useMemo(() => {
    const map = new Map<string, Status>();
    for (const repo of scan?.repos || []) for (const file of repo.files) if (file.exists) map.set(fileKey(repo.path, file), file.status);
    return map;
  }, [scan]);
  const listedCount = listing ? listing.folders.reduce((n, f) => n + f.files.length, 0) : null;

  // ------------------------------------------------------------- rows

  const allRows = useMemo<Row[]>(() => {
    if (!scan) return [];
    const rows: Row[] = [];
    for (const repo of scan.repos) for (const file of repo.files) rows.push({ key: fileKey(repo.path, file), repo, file });
    return rows;
  }, [scan]);

  const baseRows = useMemo(
    () => allRows.filter((r) => (activeRoot ? r.repo.path === activeRoot : true) && (prefs.showGodotMeta || !GODOT_META.test(r.file.path))),
    [allRows, activeRoot, prefs.showGodotMeta],
  );

  const counts = useMemo(() => ({
    all: baseRows.length,
    code: baseRows.filter((r) => !r.file.complex).length,
    assets: baseRows.filter((r) => r.file.complex).length,
    hiddenMeta: prefs.showGodotMeta ? 0 : allRows.filter((r) => (activeRoot ? r.repo.path === activeRoot : true) && GODOT_META.test(r.file.path)).length,
  }), [baseRows, allRows, activeRoot, prefs.showGodotMeta]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = baseRows.filter(
      (r) => (filter === 'all' || (filter === 'assets' ? r.file.complex : !r.file.complex)) && (!q || `${r.repo.name}/${r.file.path}`.toLowerCase().includes(q)),
    );
    const repoIndex = new Map(scan?.repos.map((r, i) => [r.path, i]));
    list.sort((a, b) => {
      const g = (repoIndex.get(a.repo.path) ?? 0) - (repoIndex.get(b.repo.path) ?? 0);
      if (g) return g;
      if (prefs.sort === 'recent') return b.file.mtime - a.file.mtime || a.file.path.localeCompare(b.file.path);
      if (prefs.sort === 'status') return (STATUS_ORDER[a.file.status] ?? 9) - (STATUS_ORDER[b.file.status] ?? 9) || a.file.path.localeCompare(b.file.path);
      return a.file.path.localeCompare(b.file.path);
    });
    return list;
  }, [baseRows, filter, query, prefs.sort, scan]);

  const groups = useMemo(() => {
    const out: { repo: Repo; rows: Row[] }[] = [];
    for (const row of rows) {
      const last = out[out.length - 1];
      if (last && last.repo.path === row.repo.path) last.rows.push(row);
      else out.push({ repo: row.repo, rows: [row] });
    }
    return out;
  }, [rows]);

  // ------------------------------------------------------------- folder tree (or flat list)

  const treeMode = prefs.listMode === 'tree';
  const searching = query.trim() !== '';
  const showGroupHeads = (scan?.repos.length ?? 0) > 1 && !activeRoot;
  const trees = useMemo(
    () => new Map(groups.map((g) => [g.repo.path, buildChangeTree(g.rows, (r) => r.file.path, (r) => r.file)])),
    [groups],
  );

  const entries = useMemo<Entry[]>(() => {
    const out: Entry[] = [];
    for (const g of groups) {
      const groupOpen = !collapsed.has(g.repo.path);
      if (showGroupHeads) out.push({ kind: 'group', key: `group\u0000${g.repo.path}`, group: g, open: groupOpen });
      if (showGroupHeads && !groupOpen) continue;
      if (!treeMode) {
        for (const row of g.rows) out.push({ kind: 'file', key: row.key, row, depth: -1 });
        continue;
      }
      const tree = trees.get(g.repo.path)!;
      // a search shows every match, whatever was folded
      for (const item of flattenTree(tree, (d) => searching || !collapsed.has(dirKey(g.repo.path, d.path)))) {
        if (item.kind === 'dir') out.push({ kind: 'dir', key: dirKey(g.repo.path, item.dir.path), repo: g.repo, dir: item.dir, depth: item.depth, open: item.open });
        else out.push({ kind: 'file', key: item.row.key, row: item.row, depth: item.depth });
      }
    }
    return out;
  }, [groups, collapsed, showGroupHeads, treeMode, trees, searching]);

  const visibleRows = useMemo(() => entries.flatMap((e) => (e.kind === 'file' ? [e.row] : [])), [entries]);
  const listChunks = useChunks(entries.length, `${project.id}:${activeRoot}:${filter}:${query}:${prefs.listMode}:${prefs.sort}`, 400);
  const ensureEntry = listChunks.ensure;

  const toggleKey = useCallback((key: string) => {
    setCollapsed((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }, []);

  const allDirKeys = useMemo(() => [...trees].flatMap(([root, tree]) => dirPaths(tree).map((d) => dirKey(root, d))), [trees]);
  const setAllDirs = useCallback((open: boolean) => {
    setCollapsed((s) => {
      const n = new Set([...s].filter((k) => !k.includes('\u0000'))); // keep folded folder groups
      if (!open) for (const k of allDirKeys) n.add(k);
      return n;
    });
  }, [allDirKeys]);

  // keep a valid selection
  useEffect(() => {
    if (!scan) return;
    if (selected && allRows.some((r) => r.key === selected)) return;
    setSelected(visibleRows[0]?.key ?? null);
  }, [scan, allRows, visibleRows, selected]);

  const selectedRow = useMemo(() => allRows.find((r) => r.key === selected) || null, [allRows, selected]);

  const move = useCallback(
    (delta: number) => {
      if (!visibleRows.length) return;
      const i = visibleRows.findIndex((r) => r.key === selected);
      const next = visibleRows[Math.max(0, Math.min(visibleRows.length - 1, (i === -1 ? -1 : i) + delta))];
      ensureEntry(entries.findIndex((e) => e.key === next.key));
      setSelected(next.key);
      requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(next.key)}"]`)?.scrollIntoView({ block: 'nearest' }));
    },
    [visibleRows, selected, entries, ensureEntry],
  );

  // ← folds the folder holding the selected file, → opens it again
  const foldSelected = useCallback(
    (open: boolean) => {
      const row = allRows.find((r) => r.key === selected);
      if (!treeMode || searching || !row) return;
      const dir = splitPath(row.file.path).dir;
      if (!dir) return;
      // the row that holds the file is its own folder, or the compacted chain ending there
      const key = dirKey(row.repo.path, dir);
      const has = collapsed.has(key);
      if (open === has) toggleKey(key);
      if (open) requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(row.key)}"]`)?.scrollIntoView({ block: 'nearest' }));
    },
    [allRows, selected, treeMode, searching, collapsed, toggleKey],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal')) return;
      const typing = (e.target as HTMLElement)?.matches?.('input, textarea, select');
      if (typing) {
        if (tab === 'files') return; // the Files search box handles its own keys
        if (e.key === 'Escape') (e.target as HTMLElement).blur();
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          move(e.key === 'ArrowDown' ? 1 : -1);
        }
        return;
      }
      if (e.altKey && e.key === 'ArrowLeft') return onHome();
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '[') return toggleSidebar();
      if (e.key === 'Escape') {
        if (sidebarOverlay) setSidebarOpen(false);
        else if (tab === 'changes' && narrow && showFile) setShowFile(false);
        else if (tab === 'files' && narrow) return; // Files handles its own back step
        else if (focus) setFocus(false);
        return;
      }
      if (tab === 'files' && (e.key === '/' || ((e.key === 'f' || e.key === 'F') && narrow))) return;
      if (e.key === 'f' || e.key === 'F') {
        if (!narrow) setFocus((f) => !f);
        else if (tab === 'changes') setShowFile((s) => !s);
        return;
      }
      if (tab === 'changes' && e.key === 'Enter' && narrow && !showFile) return setShowFile(true);
      if (e.key === '/') {
        e.preventDefault();
        setTab('changes');
        setShowFile(false);
        setFocus(false);
        // focus now if the list is on screen, so keys typed right after "/" aren't lost
        if (searchRef.current) searchRef.current.focus();
        else requestAnimationFrame(() => searchRef.current?.focus());
      } else if (e.key === 'r' || e.key === 'F5') refresh();
      else if (e.key === '1') setTab('changes');
      else if (e.key === '2') setTab('history');
      else if (e.key === '3') setTab('files');
      else if (tab === 'changes' && (e.key === 'ArrowDown' || e.key === 'j')) {
        e.preventDefault();
        move(1);
      } else if (tab === 'changes' && (e.key === 'ArrowUp' || e.key === 'k')) {
        e.preventDefault();
        move(-1);
      } else if (tab === 'changes' && !(narrow && showFile) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        foldSelected(e.key === 'ArrowRight');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [move, foldSelected, refresh, onHome, tab, toggleSidebar, sidebarOverlay, narrow, showFile, focus, setFocus]);

  useEffect(() => {
    document.title = `${project.name} — gitview`;
    return () => {
      document.title = 'gitview';
    };
  }, [project.name]);

  // ------------------------------------------------------------- panel target

  const target = useMemo<PanelTarget | null>(() => {
    if (!selectedRow) return null;
    const { repo, file } = selectedRow;
    return {
      key: selectedRow.key,
      version: `${file.status}:${file.xy}:${file.size}:${file.mtime}:${file.added}:${file.removed}`,
      path: file.path,
      oldPath: file.oldPath,
      status: file.status,
      type: file.type,
      category: file.category,
      added: file.added,
      removed: file.removed,
      compareChoices: repo.kind === 'git' && file.staged && file.unstaged && file.status !== 'U',
      load: (compare) => api.detail(project.id, repo.path, file.path, { compare, oldRepoPath: file.oldRepoPath }),
      reveal: () => api.reveal(project.id, repo.path, file.exists ? file.path : undefined),
      subtitle: <span className="chip">{repo.name}</span>,
    };
  }, [selectedRow, project.id]);

  const addFolder = async () => {
    const updated = await api.addFolders(project.id);
    onProjectChange(updated);
    refresh();
  };

  const resetBaseline = async (repo: Repo) => {
    if (!window.confirm(`Reset the baseline for “${repo.name}”?\n\nEverything in the folder as it is now will count as unchanged.`)) return;
    await api.resetBaseline(project.id, repo.path);
    refresh();
  };

  const totalAdded = baseRows.reduce((n, r) => n + (r.file.added || 0), 0);
  const totalRemoved = baseRows.reduce((n, r) => n + (r.file.removed || 0), 0);

  return (
    <div className="project">
      <header className="topbar">
        <div className="top-left">
          <button className="home-btn" onClick={onHome} title="Back to projects (Alt+←)">
            <House size={16} />
            <span>Projects</span>
          </button>
          <button className={`icon-btn ${sidebarVisible ? 'on' : ''}`} onClick={toggleSidebar} title={sidebarVisible ? 'Hide folders ([)' : 'Show folders ([)'}>
            {sidebarVisible ? <PanelLeftClose size={15} /> : <PanelLeft size={15} />}
          </button>
          <ChevronRight size={14} className="crumb-sep" />
          <span className="crumb">{project.name}</span>
        </div>
        <div className="tabs">
          <button className={tab === 'changes' ? 'on' : ''} onClick={() => setTab('changes')} title="Working changes (1)">
            <Layers size={14} /> <span className="tab-label">Changes</span> <span className="tab-count">{scan ? num(scan.summary.count) : '…'}</span>
          </button>
          <button className={tab === 'history' ? 'on' : ''} onClick={() => setTab('history')} title="Commit history (2)">
            <History size={14} /> <span className="tab-label">History</span>
          </button>
          <button className={tab === 'files' ? 'on' : ''} onClick={() => setTab('files')} title="Every file in the project's folders (3)">
            <FolderTree size={14} /> <span className="tab-label">Files</span> {listedCount != null ? <span className="tab-count">{num(listedCount)}</span> : null}
          </button>
        </div>
        <div className="top-right">
          <span className="updated" title={scan ? new Date(scan.scannedAt).toLocaleString() : ''}>
            {scanError ? <span className="err">{scanError}</span> : scan ? `Updated ${timeAgo(scan.scannedAt, now)}` : 'Scanning…'}
          </span>
          <button className="icon-btn" onClick={refresh} title="Refresh (R)" disabled={scanning}>
            <RefreshCw size={15} className={scanning ? 'spin' : ''} />
          </button>
          <button className="icon-btn" onClick={onSettings} title="Settings">
            <Settings2 size={15} />
          </button>
        </div>
      </header>

      <div className="workspace">
        {sidebarVisible ? (
          <>
            {sidebarOverlay ? <div className="scrim" onClick={() => setSidebarOpen(false)} /> : null}
            <Sidebar
              project={project}
              scan={scan}
              activeRoot={activeRoot}
              onRoot={(root) => {
                setActiveRoot(root);
                if (sidebarOverlay) setSidebarOpen(false);
              }}
              onAddFolder={addFolder}
              onResetBaseline={resetBaseline}
              overlay={sidebarOverlay}
            />
          </>
        ) : null}

        {tab === 'changes' ? (
          <>
            {!fileOnly ? (
            <section className={`list-pane ${narrow ? 'full' : ''}`} style={narrow ? undefined : { width: effectiveList }}>
              <div className="list-tools">
                <div className="search">
                  <Search size={14} />
                  <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter files" spellCheck={false} />
                  {query ? (
                    <button className="clear" onClick={() => setQuery('')} title="Clear">
                      <X size={13} />
                    </button>
                  ) : (
                    <kbd>/</kbd>
                  )}
                </div>
                <div className="filters">
                  {(['all', 'code', 'assets'] as Filter[]).map((f) => (
                    <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                      {f === 'all' ? 'All' : f === 'code' ? 'Text' : 'Assets'} <span>{num(counts[f])}</span>
                    </button>
                  ))}
                  <div className="segmented view-mode">
                    <button className={treeMode ? 'on' : ''} title="Group by folder" onClick={() => onPrefs({ listMode: 'tree' })}>
                      <ListTree size={14} />
                    </button>
                    <button className={treeMode ? '' : 'on'} title="Flat list" onClick={() => onPrefs({ listMode: 'list' })}>
                      <List size={14} />
                    </button>
                  </div>
                  <div className="sort" title="Sort">
                    <ListFilter size={13} />
                    <select value={prefs.sort} onChange={(e) => onPrefs({ sort: e.target.value as Prefs['sort'] })}>
                      <option value="recent">Recent</option>
                      <option value="path">Path</option>
                      <option value="status">Status</option>
                    </select>
                  </div>
                </div>
              </div>
              <div className="list-summary">
                <span>
                  {num(rows.length)} file{rows.length === 1 ? '' : 's'}
                  {totalAdded || totalRemoved ? (
                    <>
                      {' · '}
                      <span className="plus">+{num(totalAdded)}</span> <span className="minus">−{num(totalRemoved)}</span>
                    </>
                  ) : null}
                </span>
                <span className="summary-tools">
                {treeMode && !searching && allDirKeys.length ? (
                  <span className="tree-tools">
                    <button className="icon-btn sm" title="Expand all folders" onClick={() => setAllDirs(true)}>
                      <UnfoldVertical size={13} />
                    </button>
                    <button className="icon-btn sm" title="Collapse all folders" onClick={() => setAllDirs(false)}>
                      <FoldVertical size={13} />
                    </button>
                  </span>
                ) : null}
                <button
                  className={`toggle-chip ${prefs.showGodotMeta ? '' : 'on'}`}
                  onClick={() => onPrefs({ showGodotMeta: !prefs.showGodotMeta })}
                  title={prefs.showGodotMeta ? 'Hide Godot .uid and .import files' : 'Show Godot .uid and .import files'}
                >
                  <span className="tick" />
                  Hide .uid/.import{counts.hiddenMeta ? ` · ${num(counts.hiddenMeta)}` : ''}
                </button>
                </span>
              </div>
              <div className="file-list" ref={listRef}>
                {!scan ? (
                  <div className="pane-center muted">
                    <Spinner size={18} />
                  </div>
                ) : groups.length === 0 ? (
                  <div className="empty-list">
                    <div className="empty-mark">✓</div>
                    <div className="empty-title">{allRows.length ? 'No files match' : 'Working tree clean'}</div>
                    <div className="muted">{allRows.length ? 'Try another filter or search.' : 'Nothing has changed in these folders.'}</div>
                    {!allRows.length ? (
                      <button className="browse-btn" onClick={() => setTab('files')}>
                        <FolderTree size={14} /> Browse all files <kbd>3</kbd>
                      </button>
                    ) : null}
                  </div>
                ) : (
                  <>
                    {entries.slice(0, listChunks.shown).map((entry) => {
                      if (entry.kind === 'group') {
                        const g = entry.group;
                        return (
                          <button key={entry.key} className="group-head" onClick={() => toggleKey(g.repo.path)}>
                            {entry.open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                            <span className="group-name">{g.repo.name}</span>
                            {g.repo.branch && g.repo.branch !== g.repo.name ? <span className="group-branch">{g.repo.branch}</span> : null}
                            <span className="group-count">{g.rows.length}</span>
                          </button>
                        );
                      }
                      if (entry.kind === 'dir') {
                        return (
                          <button
                            key={entry.key}
                            data-key={entry.key}
                            className={`dir-row ${entry.open ? 'open' : ''}`}
                            style={{ paddingLeft: 6 + entry.depth * INDENT }}
                            onClick={() => toggleKey(entry.key)}
                            title={entry.dir.path}
                          >
                            {entry.open ? <ChevronDown size={13} className="chev" /> : <ChevronRight size={13} className="chev" />}
                            {entry.open ? <FolderOpen size={14} className="dir-icon" /> : <Folder size={14} className="dir-icon" />}
                            <span className="dir-name">{entry.dir.name}</span>
                            <LineStats added={entry.dir.added || null} removed={entry.dir.removed || null} />
                            <span className="dir-count">{num(entry.dir.count)}</span>
                          </button>
                        );
                      }
                      const row = entry.row;
                      const { dir, name } = splitPath(row.file.path);
                      const nested = entry.depth >= 0;
                      return (
                        <button
                          key={row.key}
                          data-key={row.key}
                          className={`file-row ${nested ? 'nested' : ''} ${row.key === selected ? 'on' : ''} ${row.file.status === 'D' ? 'deleted' : ''}`}
                          style={nested ? { paddingLeft: 6 + entry.depth * INDENT + 17 } : undefined}
                          onClick={() => {
                            setSelected(row.key);
                            if (narrow) setShowFile(true);
                          }}
                          title={row.file.path}
                        >
                          <FileIcon category={row.file.category} size={nested ? 14 : 15} />
                          <span className="file-main">
                            <span className="file-name">{name}</span>
                            {nested ? null : <span className="file-dir">{shortDir(dir)}</span>}
                          </span>
                          <LineStats added={row.file.added} removed={row.file.removed} />
                          {row.file.staged ? <span className="staged-dot" title="Has staged changes" /> : null}
                          <StatusBadge status={row.file.status} />
                        </button>
                      );
                    })}
                    {listChunks.sentinel}
                  </>
                )}
              </div>
              <div className="list-foot">
                <span><kbd>↑</kbd><kbd>↓</kbd> move</span>
                <span><kbd>/</kbd> filter</span>
                <span><kbd>R</kbd> refresh</span>
                <span><kbd>F</kbd> {narrow ? 'open' : 'focus'}</span>
              </div>
            </section>
            ) : null}
            {!narrow && !fileOnly ? <div className="resizer" {...resizer} title="Drag to resize" /> : null}
            {!narrow || showFile ? (
            <DiffPanel
              target={target}
              prefs={prefs}
              onPrefs={onPrefs}
              themeVersion={themeVersion}
              onBack={narrow ? () => setShowFile(false) : undefined}
              focused={!narrow && focus}
              onFocus={narrow ? undefined : () => setFocus((f) => !f)}
              empty={
                <div className="pane-center">
                  <div className="empty-list">
                    <div className="empty-mark">◐</div>
                    <div className="empty-title">{scan ? 'Select a file' : 'Reading folders…'}</div>
                    <div className="muted">Text files show a diff. Assets show their type.</div>
                  </div>
                </div>
              }
            />
            ) : null}
          </>
        ) : tab === 'files' ? (
          <FilesView
            project={project}
            listing={listing}
            error={listingError}
            statuses={statuses}
            activeRoot={activeRoot}
            prefs={prefs}
            onPrefs={onPrefs}
            themeVersion={themeVersion}
            narrow={narrow}
            focus={focus}
            onFocus={() => setFocus((f) => !f)}
            listWidth={effectiveList}
            resizer={resizer}
            overlayOpen={sidebarOverlay}
            searchRef={filesSearchRef}
          />
        ) : (
          <HistoryView project={project} root={activeRoot} prefs={prefs} onPrefs={onPrefs} themeVersion={themeVersion} narrow={narrow} focus={focus} onFocus={() => setFocus((f) => !f)} />
        )}
      </div>
    </div>
  );
}
