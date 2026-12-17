import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  buildAssetFolderTree,
  collectFolderSubtreeIds,
  flattenAssetFolderTree,
  getFolderBreadcrumb,
  makeAssetFolderKey,
  wouldCreateFolderCycle,
} from '../shared/asset-folders.ts';
import { AssetFolderError, AssetFolderStore } from '../server/projects/asset-folders.ts';
import { createServer } from '../server/index.ts';

describe('Asset folder shared tree helpers', () => {
  it('builds sorted nested trees, breadcrumbs, subtrees, and detects cycles', () => {
    const now = '2026-12-17T00:00:00.000Z';
    const folders = [
      { id: 'f-b', name: 'R03 场景', parentId: null, createdAt: now, updatedAt: now },
      { id: 'f-a', name: 'R03 角色', parentId: null, createdAt: now, updatedAt: now },
      { id: 'f-a1', name: '男主母图', parentId: 'f-a', createdAt: now, updatedAt: now },
      { id: 'f-a1x', name: '墨镜版', parentId: 'f-a1', createdAt: now, updatedAt: now },
    ];

    const tree = buildAssetFolderTree(folders);
    assert.equal(tree.length, 2);
    const flat = flattenAssetFolderTree(tree);
    assert.deepEqual(
      flat.map((item) => [item.folder.id, item.depth]),
      [
        ['f-b', 0],
        ['f-a', 0],
        ['f-a1', 1],
        ['f-a1x', 2],
      ],
    );

    const crumbs = getFolderBreadcrumb(folders, 'f-a1x');
    assert.deepEqual(crumbs.map((f) => f.id), ['f-a', 'f-a1', 'f-a1x']);

    const subtree = collectFolderSubtreeIds(folders, 'f-a');
    assert.deepEqual([...subtree].sort(), ['f-a', 'f-a1', 'f-a1x']);

    assert.equal(wouldCreateFolderCycle(folders, 'f-a', 'f-a'), true);
    assert.equal(wouldCreateFolderCycle(folders, 'f-a', 'f-a1x'), true);
    assert.equal(wouldCreateFolderCycle(folders, 'f-a', 'f-b'), false);
    assert.equal(wouldCreateFolderCycle(folders, 'f-a1', null), false);

    assert.equal(makeAssetFolderKey('proj-1', '/assets\\images/a.png'), 'proj-1:assets/images/a.png');
  });
});

describe('AssetFolderStore persistence & validation', () => {
  it('supports nested CRUD, batch assignment, cycle/duplicate rejection, and cascade unassign', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-folders-'));
    try {
      const storePath = path.join(dir, 'asset-folders.json');
      const store = new AssetFolderStore(storePath);

      const initial = await store.getState();
      assert.deepEqual(initial, { folders: [], assignments: {} });

      const { folder: root } = await store.createFolder({ name: 'R03 深海龙宫' });
      const { folder: cast } = await store.createFolder({ name: '角色定妆', parentId: root.id });
      const { folder: scenes } = await store.createFolder({ name: '场景参考', parentId: root.id });

      // Duplicate sibling rejected with 409
      await assert.rejects(
        () => store.createFolder({ name: '角色定妆', parentId: root.id }),
        (err: unknown) => err instanceof AssetFolderError && err.statusCode === 409,
      );

      // Slashes rejected with 400
      await assert.rejects(
        () => store.createFolder({ name: 'bad/name' }),
        (err: unknown) => err instanceof AssetFolderError && err.statusCode === 400,
      );

      // Cycle reparenting rejected with 400
      await assert.rejects(
        () => store.updateFolder(root.id, { parentId: cast.id }),
        (err: unknown) => err instanceof AssetFolderError && err.statusCode === 400,
      );

      // Rename child
      await store.updateFolder(scenes.id, { name: '空景参考' });

      // Assign multiple assets
      const k1 = makeAssetFolderKey('p1', 'assets/images/M01.png');
      const k2 = makeAssetFolderKey('p1', 'assets/images/S01.png');
      const assigned = await store.assignAssets([k1], cast.id);
      assert.equal(assigned.assignments[k1], cast.id);
      await store.assignAssets([k2], scenes.id);

      // Persists across fresh store instance
      const reloaded = await new AssetFolderStore(storePath).getState();
      assert.equal(reloaded.folders.length, 3);
      assert.equal(reloaded.assignments[k1], cast.id);
      assert.equal(reloaded.assignments[k2], scenes.id);

      // Unassign k1
      const unassigned = await store.assignAssets([k1], null);
      assert.equal(unassigned.assignments[k1], undefined);
      assert.equal(unassigned.assignments[k2], scenes.id);

      // Deleting root removes root + children and clears child assignments
      const deleted = await store.deleteFolder(root.id);
      assert.equal(deleted.deletedIds.length, 3);
      assert.deepEqual(deleted.state, { folders: [], assignments: {} });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Asset folder HTTP API endpoints', () => {
  it('handles GET/POST/PATCH/DELETE /api/asset-folders and /api/asset-folders/assign', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opentv-folders-http-'));
    try {
      const server = await createServer({
        projectsDir: path.join(dir, 'projects'),
        configPath: path.join(dir, 'config.json'),
        enableWatcher: false,
        writeRuntimeState: false,
        port: 0,
      });
      await new Promise<void>((resolve) => server.server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const base = `http://127.0.0.1:${port}`;
      const req = (url: string, init?: RequestInit) =>
        fetch(`${base}${url}`, {
          ...init,
          headers: {
            'Content-Type': 'application/json',
            ...(init?.headers ?? {}),
          },
        });
      try {
        const r0 = await req('/api/asset-folders');
        assert.equal(r0.status, 200);
        assert.deepEqual(await r0.json(), { folders: [], assignments: {} });

        const rCreate = await req('/api/asset-folders', {
          method: 'POST',
          body: JSON.stringify({ name: 'R03 封面与交付' }),
        });
        assert.equal(rCreate.status, 201);
        const created = (await rCreate.json()) as { folder: { id: string; name: string } };
        assert.equal(created.folder.name, 'R03 封面与交付');

        const rRename = await req(`/api/asset-folders/${created.folder.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ name: 'R03 成片交付' }),
        });
        assert.equal(rRename.status, 200);
        const renamed = (await rRename.json()) as { folder: { name: string } };
        assert.equal(renamed.folder.name, 'R03 成片交付');

        const assetKey = makeAssetFolderKey('linked-r03', 'assets/videos/final_2k.mp4');
        const rAssign = await req('/api/asset-folders/assign', {
          method: 'POST',
          body: JSON.stringify({ assetKeys: [assetKey], folderId: created.folder.id }),
        });
        assert.equal(rAssign.status, 200);
        const assignState = (await rAssign.json()) as { assignments: Record<string, string> };
        assert.equal(assignState.assignments[assetKey], created.folder.id);

        const rDelete = await req(`/api/asset-folders/${created.folder.id}`, { method: 'DELETE' });
        assert.equal(rDelete.status, 200);
        const afterDel = (await rDelete.json()) as { state: { folders: unknown[]; assignments: Record<string, string> } };
        assert.equal(afterDel.state.folders.length, 0);
        assert.deepEqual(afterDel.state.assignments, {});
      } finally {
        await new Promise<void>((resolve) => server.server.close(() => resolve()));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
