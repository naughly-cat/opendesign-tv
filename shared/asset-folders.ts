import type { AssetFolder } from './types.ts';

/** Canonical stable key for identifying an asset across projects without moving files on disk. */
export function makeAssetFolderKey(projectId: string, relativePath: string): string {
  const normalizedPath = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `${projectId}:${normalizedPath}`;
}

export interface AssetFolderNode {
  folder: AssetFolder;
  depth: number;
  children: AssetFolderNode[];
}

/** Normalize optional parentId so empty strings always map to null. */
export function normalizeFolderParentId(parentId: string | null | undefined): string | null {
  if (typeof parentId !== 'string') return null;
  const trimmed = parentId.trim();
  return trimmed ? trimmed : null;
}

/** Returns true if setting `folderId`'s parent to `candidateParentId` would create a cycle. */
export function wouldCreateFolderCycle(
  folders: readonly AssetFolder[],
  folderId: string,
  candidateParentId: string | null | undefined,
): boolean {
  const targetParent = normalizeFolderParentId(candidateParentId);
  if (!targetParent) return false;
  if (targetParent === folderId) return true;
  const byId = new Map(folders.map((f) => [f.id, f]));
  let cursor: string | null = targetParent;
  const visited = new Set<string>([folderId]);
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const parent = byId.get(cursor);
    cursor = normalizeFolderParentId(parent?.parentId);
  }
  return false;
}

/** Collect a folder's ID plus all of its descendant folder IDs. */
export function collectFolderSubtreeIds(
  folders: readonly AssetFolder[],
  rootFolderId: string,
): Set<string> {
  const result = new Set<string>([rootFolderId]);
  let expanded = true;
  while (expanded) {
    expanded = false;
    for (const folder of folders) {
      const parentId = normalizeFolderParentId(folder.parentId);
      if (parentId && result.has(parentId) && !result.has(folder.id)) {
        result.add(folder.id);
        expanded = true;
      }
    }
  }
  return result;
}

/** Build breadcrumb chain from top-level root down to `folderId`. */
export function getFolderBreadcrumb(
  folders: readonly AssetFolder[],
  folderId: string,
): AssetFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chain: AssetFolder[] = [];
  const seen = new Set<string>();
  let cursor: string | null = folderId;
  while (cursor && !seen.has(cursor)) {
    const folder = byId.get(cursor);
    if (!folder) break;
    seen.add(cursor);
    chain.unshift(folder);
    cursor = normalizeFolderParentId(folder.parentId);
  }
  return chain;
}

/** Build a sorted hierarchical tree of folders (orphaned parents gracefully attach at root). */
export function buildAssetFolderTree(folders: readonly AssetFolder[]): AssetFolderNode[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const childrenByParent = new Map<string | null, AssetFolder[]>();

  for (const folder of folders) {
    const rawParent = normalizeFolderParentId(folder.parentId);
    const parentId = rawParent && byId.has(rawParent) && rawParent !== folder.id ? rawParent : null;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(folder);
    childrenByParent.set(parentId, list);
  }

  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  }

  const visited = new Set<string>();
  const buildLevel = (parentId: string | null, depth: number): AssetFolderNode[] => {
    const list = childrenByParent.get(parentId) ?? [];
    const nodes: AssetFolderNode[] = [];
    for (const folder of list) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      nodes.push({
        folder,
        depth,
        children: buildLevel(folder.id, depth + 1),
      });
    }
    return nodes;
  };

  return buildLevel(null, 0);
}

/** Flatten a folder tree in pre-order (useful for <select> menus and move pickers). */
export function flattenAssetFolderTree(nodes: readonly AssetFolderNode[]): Array<{ folder: AssetFolder; depth: number }> {
  const flat: Array<{ folder: AssetFolder; depth: number }> = [];
  const walk = (list: readonly AssetFolderNode[]) => {
    for (const node of list) {
      flat.push({ folder: node.folder, depth: node.depth });
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(nodes);
  return flat;
}

/** Direct child folders of `parentId` (null = top-level folders), sorted by name. */
export function getChildFolders(
  folders: readonly AssetFolder[],
  parentId: string | null,
): AssetFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const target = normalizeFolderParentId(parentId);
  return folders
    .filter((f) => {
      const p = normalizeFolderParentId(f.parentId);
      const effectiveParent = p && byId.has(p) && p !== f.id ? p : null;
      return effectiveParent === target;
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
