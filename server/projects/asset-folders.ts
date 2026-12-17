import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  collectFolderSubtreeIds,
  normalizeFolderParentId,
  wouldCreateFolderCycle,
} from '../../shared/asset-folders.ts';
import type { AssetFolder, AssetFolderState } from '../../shared/types.ts';

export class AssetFolderError extends Error {
  statusCode: 400 | 404 | 409;
  code: string;

  constructor(message: string, statusCode: 400 | 404 | 409, code: string) {
    super(message);
    this.name = 'AssetFolderError';
    this.statusCode = statusCode;
    this.code = code;
  }
}

function emptyState(): AssetFolderState {
  return { folders: [], assignments: {} };
}

function sanitizeFolderName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new AssetFolderError('Folder name is required.', 400, 'invalid_name');
  }
  const trimmed = raw.trim().replace(/[\r\n\t]+/g, ' ');
  if (!trimmed) {
    throw new AssetFolderError('Folder name cannot be empty.', 400, 'invalid_name');
  }
  if (trimmed.length > 80) {
    throw new AssetFolderError('Folder name must be 80 characters or fewer.', 400, 'invalid_name');
  }
  if (/[\\/]/.test(trimmed)) {
    throw new AssetFolderError('Folder name cannot contain slashes.', 400, 'invalid_name');
  }
  return trimmed;
}

function sanitizeState(raw: unknown): AssetFolderState {
  if (!raw || typeof raw !== 'object') return emptyState();
  const obj = raw as { folders?: unknown; assignments?: unknown };
  const rawFolders = Array.isArray(obj.folders) ? obj.folders : [];
  const folders: AssetFolder[] = [];
  const validIds = new Set<string>();
  const now = new Date().toISOString();

  for (const item of rawFolders) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Partial<AssetFolder>;
    if (typeof f.id !== 'string' || !f.id.trim() || validIds.has(f.id)) continue;
    if (typeof f.name !== 'string' || !f.name.trim()) continue;
    validIds.add(f.id);
    folders.push({
      id: f.id.trim(),
      name: f.name.trim(),
      parentId: normalizeFolderParentId(f.parentId),
      projectId: typeof f.projectId === 'string' && f.projectId.trim() ? f.projectId.trim() : null,
      createdAt: typeof f.createdAt === 'string' && f.createdAt ? f.createdAt : now,
      updatedAt: typeof f.updatedAt === 'string' && f.updatedAt ? f.updatedAt : now,
    });
  }

  // Drop dangling parent pointers
  for (const f of folders) {
    if (f.parentId && (!validIds.has(f.parentId) || f.parentId === f.id)) {
      f.parentId = null;
    }
  }

  const assignments: Record<string, string> = {};
  if (obj.assignments && typeof obj.assignments === 'object') {
    for (const [key, val] of Object.entries(obj.assignments as Record<string, unknown>)) {
      if (typeof key === 'string' && key.includes(':') && typeof val === 'string' && validIds.has(val)) {
        assignments[key] = val;
      }
    }
  }

  return { folders, assignments };
}

export class AssetFolderStore {
  readonly filePath: string;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(filePath: string) {
    this.filePath = filePath;
  }

  private async readState(): Promise<AssetFolderState> {
    try {
      const raw = await readFile(this.filePath, 'utf8');
      return sanitizeState(JSON.parse(raw));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return emptyState();
      }
      // Fail-open on corrupt file instead of crashing Assets view
      return emptyState();
    }
  }

  private async writeState(state: AssetFolderState): Promise<void> {
    await mkdir(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${randomUUID().slice(0, 8)}.tmp`;
    const payload = JSON.stringify({ version: 1, ...state }, null, 2) + '\n';
    try {
      await writeFile(tmp, payload, 'utf8');
      await rename(tmp, this.filePath);
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {
        // ignore cleanup error
      });
      throw err;
    }
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(fn, fn);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async getState(): Promise<AssetFolderState> {
    return this.readState();
  }

  async createFolder(input: {
    name: string;
    parentId?: string | null;
    projectId?: string | null;
  }): Promise<{ folder: AssetFolder; state: AssetFolderState }> {
    return this.enqueue(async () => {
      const name = sanitizeFolderName(input.name);
      const parentId = normalizeFolderParentId(input.parentId);
      const projectId = typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null;
      const state = await this.readState();

      if (parentId && !state.folders.some((f) => f.id === parentId)) {
        throw new AssetFolderError('Parent folder not found.', 404, 'parent_not_found');
      }

      const duplicate = state.folders.some(
        (f) =>
          normalizeFolderParentId(f.parentId) === parentId &&
          f.name.toLowerCase() === name.toLowerCase(),
      );
      if (duplicate) {
        throw new AssetFolderError(`A folder named "${name}" already exists here.`, 409, 'duplicate_folder');
      }

      const now = new Date().toISOString();
      const folder: AssetFolder = {
        id: `fld-${randomUUID().slice(0, 8)}`,
        name,
        parentId,
        projectId,
        createdAt: now,
        updatedAt: now,
      };
      state.folders.push(folder);
      await this.writeState(state);
      return { folder, state };
    });
  }

  async updateFolder(
    folderId: string,
    patch: { name?: string; parentId?: string | null },
  ): Promise<{ folder: AssetFolder; state: AssetFolderState }> {
    return this.enqueue(async () => {
      const state = await this.readState();
      const folder = state.folders.find((f) => f.id === folderId);
      if (!folder) {
        throw new AssetFolderError('Folder not found.', 404, 'folder_not_found');
      }

      const nextName = patch.name !== undefined ? sanitizeFolderName(patch.name) : folder.name;
      const nextParentId =
        patch.parentId !== undefined ? normalizeFolderParentId(patch.parentId) : normalizeFolderParentId(folder.parentId);

      if (nextParentId && !state.folders.some((f) => f.id === nextParentId)) {
        throw new AssetFolderError('Target parent folder not found.', 404, 'parent_not_found');
      }
      if (wouldCreateFolderCycle(state.folders, folder.id, nextParentId)) {
        throw new AssetFolderError('Cannot move a folder inside itself or its descendant.', 400, 'folder_cycle');
      }

      const duplicate = state.folders.some(
        (f) =>
          f.id !== folder.id &&
          normalizeFolderParentId(f.parentId) === nextParentId &&
          f.name.toLowerCase() === nextName.toLowerCase(),
      );
      if (duplicate) {
        throw new AssetFolderError(`A folder named "${nextName}" already exists here.`, 409, 'duplicate_folder');
      }

      folder.name = nextName;
      folder.parentId = nextParentId;
      folder.updatedAt = new Date().toISOString();
      await this.writeState(state);
      return { folder, state };
    });
  }

  async deleteFolder(folderId: string): Promise<{ deletedIds: string[]; state: AssetFolderState }> {
    return this.enqueue(async () => {
      const state = await this.readState();
      if (!state.folders.some((f) => f.id === folderId)) {
        throw new AssetFolderError('Folder not found.', 404, 'folder_not_found');
      }
      const removed = collectFolderSubtreeIds(state.folders, folderId);
      state.folders = state.folders.filter((f) => !removed.has(f.id));
      for (const [assetKey, assignedId] of Object.entries(state.assignments)) {
        if (removed.has(assignedId)) {
          delete state.assignments[assetKey];
        }
      }
      await this.writeState(state);
      return { deletedIds: [...removed], state };
    });
  }

  async assignAssets(
    assetKeys: readonly string[],
    folderId: string | null,
  ): Promise<AssetFolderState> {
    return this.enqueue(async () => {
      if (!Array.isArray(assetKeys) || assetKeys.length === 0) {
        throw new AssetFolderError('At least one asset key is required.', 400, 'invalid_assets');
      }
      const state = await this.readState();
      const targetFolderId = normalizeFolderParentId(folderId);
      if (targetFolderId && !state.folders.some((f) => f.id === targetFolderId)) {
        throw new AssetFolderError('Target folder not found.', 404, 'folder_not_found');
      }

      for (const rawKey of assetKeys) {
        if (typeof rawKey !== 'string') continue;
        const key = rawKey.trim();
        if (!key || !key.includes(':')) continue;
        if (targetFolderId) {
          state.assignments[key] = targetFolderId;
        } else {
          delete state.assignments[key];
        }
      }
      await this.writeState(state);
      return state;
    });
  }

  async removeAssetAssignment(assetKey: string): Promise<void> {
    await this.enqueue(async () => {
      const state = await this.readState();
      if (!(assetKey in state.assignments)) return;
      delete state.assignments[assetKey];
      await this.writeState(state);
    });
  }
}
