import { MediaThumbnail } from '@/components/common/MediaThumbnail';
import { use, useEffect, useMemo, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  buildAssetFolderTree,
  collectFolderSubtreeIds,
  flattenAssetFolderTree,
  getChildFolders,
  getFolderBreadcrumb,
  makeAssetFolderKey,
  normalizeFolderParentId,
  type AssetFolderNode,
} from '@shared/asset-folders';
import { isSubtitlePath } from '@shared/asset-urls';
import type { AssetFolder, AssetItem } from '@shared/types';
import RiArrowDownSLine from 'open-design-ui/icons/arrow-down-s-line';
import RiArrowRightSLine from 'open-design-ui/icons/arrow-right-s-line';
import RiArrowRightUpLine from 'open-design-ui/icons/arrow-right-up-line';
import RiCheckDoubleLine from 'open-design-ui/icons/check-double-line';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiDeleteBinLine from 'open-design-ui/icons/delete-bin-line';
import RiEditLine from 'open-design-ui/icons/edit-line';
import RiFileTextLine from 'open-design-ui/icons/file-text-line';
import RiFilmLine from 'open-design-ui/icons/film-line';
import RiFolderAddLine from 'open-design-ui/icons/folder-add-line';
import RiFolderFill from 'open-design-ui/icons/folder-fill';
import RiFolderLine from 'open-design-ui/icons/folder-line';
import RiFolderOpenLine from 'open-design-ui/icons/folder-open-line';
import RiFolderTransferLine from 'open-design-ui/icons/folder-transfer-line';
import RiImageLine from 'open-design-ui/icons/image-line';
import RiInboxLine from 'open-design-ui/icons/inbox-line';
import RiMore2Fill from 'open-design-ui/icons/more-2-fill';
import RiMusic2Line from 'open-design-ui/icons/music-2-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiSearchLine from 'open-design-ui/icons/search-line';
import RiStackLine from 'open-design-ui/icons/stack-line';
import { ModelAssetIcon } from '@/components/common/ToolIcons';
import { Button } from 'open-design-ui/button';
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from 'open-design-ui/dropdown';
import { IconButton } from 'open-design-ui/icon-button';
import { Tabs, TabsIndicator, TabsList, TabsTrigger } from 'open-design-ui/tabs';
import { useNavigate } from 'react-router';
import { api } from '../../api/client';
import { PortalContainer } from '../../productRoot';
import { buildWorkspacePath } from '../../router/paths';
import { useAppStore } from '../../store/useAppStore';
import { useI18n } from '../../store/useI18n';
import { LazyStyle } from '../common/LazyStyle';
import assetsViewCss from './assets-view.css?inline';

const PAGE_SIZE = 24;
const WAVE_HEIGHTS = [12, 22, 16, 30, 20, 34, 18, 28, 14, 26, 20, 32, 16, 24, 12];
const DRAG_ASSET_KEYS_MIME = 'application/x-opentv-asset-keys';

type FolderViewScope =
  | { kind: 'all' }
  | { kind: 'unfiled' }
  | { kind: 'project'; projectId: string }
  | { kind: 'folder'; folderId: string };

type FolderModalState =
  | { mode: 'create'; parentId: string | null; pendingAssetKeys?: string[] }
  | { mode: 'rename'; folder: AssetFolder };

export function AssetsView() {
  const t = useI18n();
  const navigate = useNavigate();
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const allAssets = useAppStore((s) => s.allAssets);
  const assetFolders = useAppStore((s) => s.assetFolders);
  const assetFolderAssignments = useAppStore((s) => s.assetFolderAssignments);
  const refreshAllAssets = useAppStore((s) => s.refreshAllAssets);
  const refreshAssetFolders = useAppStore((s) => s.refreshAssetFolders);
  const createAssetFolder = useAppStore((s) => s.createAssetFolder);
  const updateAssetFolder = useAppStore((s) => s.updateAssetFolder);
  const deleteAssetFolder = useAppStore((s) => s.deleteAssetFolder);
  const assignAssetsToFolder = useAppStore((s) => s.assignAssetsToFolder);
  const pushToast = useAppStore((s) => s.pushToast);

  const [scope, setScope] = useState<FolderViewScope>({ kind: 'all' });
  const [expandedFolderIds, setExpandedFolderIds] = useState<Record<string, boolean>>({});
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'audio' | 'script'>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);

  const [folderModal, setFolderModal] = useState<FolderModalState | null>(null);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderParentInput, setFolderParentInput] = useState<string>('');
  const [folderModalError, setFolderModalError] = useState('');
  const [folderSaving, setFolderSaving] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState<AssetFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const [preview] = useState(() => Dialog.createHandle<AssetItem>());
  const portal = use(PortalContainer);

  useEffect(() => {
    void refreshAllAssets();
    void refreshAssetFolders();
  }, [refreshAllAssets, refreshAssetFolders]);

  const visibleAssets = useMemo(() => {
    return allAssets.filter((a) => {
      if (a.kind === 'script' && a.source === 'local' && /^readme(\.(md|markdown|txt))?$/i.test(a.name)) return false;
      const base = a.name.toLowerCase();
      // Hide intermediate remake pipeline artifacts (raw shot cuts, intermediate keyframes/clips).
      if (
        /^(orig-shot-|orig-clip-|orig-audio-|remake-image-|remake-video-|remake-audio-|role-)/.test(
          base,
        )
      ) {
        return false;
      }
      return true;
    });
  }, [allAssets]);

  const folderById = useMemo(
    () => new Map(assetFolders.map((f) => [f.id, f])),
    [assetFolders],
  );

  // If the currently viewed custom folder was deleted, return to All Assets.
  useEffect(() => {
    if (scope.kind === 'folder' && !folderById.has(scope.folderId)) {
      setScope({ kind: 'all' });
    }
  }, [scope, folderById]);

  const folderTree = useMemo(() => buildAssetFolderTree(assetFolders), [assetFolders]);
  const flatFolders = useMemo(() => flattenAssetFolderTree(folderTree), [folderTree]);

  // Precompute project groups from visible assets
  const projectGroups = useMemo(() => {
    const map = new Map<string, { projectId: string; projectName: string; count: number }>();
    for (const asset of visibleAssets) {
      const existing = map.get(asset.projectId);
      if (existing) {
        existing.count += 1;
      } else {
        map.set(asset.projectId, {
          projectId: asset.projectId,
          projectName: asset.projectName ?? asset.projectId,
          count: 1,
        });
      }
    }
    return [...map.values()].sort((a, b) =>
      a.projectName.localeCompare(b.projectName, undefined, { numeric: true, sensitivity: 'base' }),
    );
  }, [visibleAssets]);

  // Direct and recursive asset counts per folder + unfiled count
  const { directFolderCounts, recursiveFolderCounts, unfiledCount } = useMemo(() => {
    const direct = new Map<string, number>();
    let unfiled = 0;
    for (const asset of visibleAssets) {
      const key = makeAssetFolderKey(asset.projectId, asset.relativePath);
      const assigned = assetFolderAssignments[key];
      if (assigned && folderById.has(assigned)) {
        direct.set(assigned, (direct.get(assigned) ?? 0) + 1);
      } else {
        unfiled += 1;
      }
    }

    const recursive = new Map<string, number>();
    const sumNode = (node: AssetFolderNode): number => {
      let total = direct.get(node.folder.id) ?? 0;
      for (const child of node.children) {
        total += sumNode(child);
      }
      recursive.set(node.folder.id, total);
      return total;
    };
    for (const root of folderTree) {
      sumNode(root);
    }

    return {
      directFolderCounts: direct,
      recursiveFolderCounts: recursive,
      unfiledCount: unfiled,
    };
  }, [visibleAssets, assetFolderAssignments, folderById, folderTree]);

  // Assets matching the active folder/project scope
  const scopedAssets = useMemo(() => {
    if (scope.kind === 'all') return visibleAssets;
    if (scope.kind === 'unfiled') {
      return visibleAssets.filter((a) => {
        const assigned = assetFolderAssignments[makeAssetFolderKey(a.projectId, a.relativePath)];
        return !assigned || !folderById.has(assigned);
      });
    }
    if (scope.kind === 'project') {
      return visibleAssets.filter((a) => a.projectId === scope.projectId);
    }
    // Custom folder: include assets directly in this folder (subfolders are shown as folder cards above)
    return visibleAssets.filter((a) => {
      const assigned = assetFolderAssignments[makeAssetFolderKey(a.projectId, a.relativePath)];
      return assigned === scope.folderId;
    });
  }, [visibleAssets, scope, assetFolderAssignments, folderById]);

  const counts = useMemo(
    () => ({
      all: scopedAssets.length,
      image: scopedAssets.filter((a) => a.kind === 'image').length,
      video: scopedAssets.filter((a) => a.kind === 'video').length,
      audio: scopedAssets.filter((a) => a.kind === 'audio').length,
      script: scopedAssets.filter((a) => a.kind === 'script').length,
    }),
    [scopedAssets],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return scopedAssets.filter((a) => {
      if (kindFilter !== 'all' && a.kind !== kindFilter) return false;
      if (!q) return true;
      const key = makeAssetFolderKey(a.projectId, a.relativePath);
      const folderName = folderById.get(assetFolderAssignments[key] ?? '')?.name ?? '';
      return (
        a.name.toLowerCase().includes(q) ||
        (a.projectName ?? '').toLowerCase().includes(q) ||
        (a.prompt ?? '').toLowerCase().includes(q) ||
        folderName.toLowerCase().includes(q)
      );
    });
  }, [scopedAssets, kindFilter, query, assetFolderAssignments, folderById]);

  const pages = Math.ceil(filtered.length / PAGE_SIZE);
  const current = Math.max(0, Math.min(page, Math.max(0, pages - 1)));
  const pageItems = filtered.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const selectedKeySet = useMemo(() => new Set(selectedKeys), [selectedKeys]);

  // Subfolders to display as folder cards in the right pane
  const visibleSubfolders = useMemo(() => {
    if (query.trim()) return [];
    if (scope.kind === 'folder') {
      return getChildFolders(assetFolders, scope.folderId);
    }
    if (scope.kind === 'all' && kindFilter === 'all') {
      return getChildFolders(assetFolders, null);
    }
    return [];
  }, [assetFolders, scope, kindFilter, query]);

  const breadcrumbChain = useMemo(() => {
    if (scope.kind !== 'folder') return [];
    return getFolderBreadcrumb(assetFolders, scope.folderId);
  }, [assetFolders, scope]);

  const switchScope = (next: FolderViewScope) => {
    setScope(next);
    setPage(0);
    setSelectedKeys([]);
  };

  const openCreateFolderModal = (parentId: string | null, pendingAssetKeys?: string[]) => {
    setFolderModal({ mode: 'create', parentId, pendingAssetKeys });
    setFolderNameInput('');
    setFolderParentInput(parentId ?? '');
    setFolderModalError('');
  };

  const openRenameFolderModal = (folder: AssetFolder) => {
    setFolderModal({ mode: 'rename', folder });
    setFolderNameInput(folder.name);
    setFolderParentInput(normalizeFolderParentId(folder.parentId) ?? '');
    setFolderModalError('');
  };

  const handleSubmitFolderModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderModal || folderSaving) return;
    const trimmed = folderNameInput.trim();
    if (!trimmed) {
      setFolderModalError(isZh ? '请输入文件夹名称' : 'Please enter a folder name');
      return;
    }
    setFolderSaving(true);
    setFolderModalError('');
    try {
      const parentId = folderParentInput.trim() || null;
      if (folderModal.mode === 'create') {
        const created = await createAssetFolder({ name: trimmed, parentId });
        if (parentId) {
          setExpandedFolderIds((prev) => ({ ...prev, [parentId]: true }));
        }
        if (folderModal.pendingAssetKeys && folderModal.pendingAssetKeys.length > 0) {
          await assignAssetsToFolder(folderModal.pendingAssetKeys, created.id);
          setSelectedKeys([]);
          pushToast(
            isZh
              ? `已创建「${created.name}」并移入 ${folderModal.pendingAssetKeys.length} 项资产`
              : `Created "${created.name}" and moved ${folderModal.pendingAssetKeys.length} asset(s)`,
            'success',
          );
        } else {
          pushToast(isZh ? `已创建文件夹「${created.name}」` : `Created folder "${created.name}"`, 'success');
        }
      } else {
        const updated = await updateAssetFolder(folderModal.folder.id, {
          name: trimmed,
          parentId,
        });
        if (parentId) {
          setExpandedFolderIds((prev) => ({ ...prev, [parentId]: true }));
        }
        pushToast(isZh ? `已更新文件夹「${updated.name}」` : `Updated folder "${updated.name}"`, 'success');
      }
      setFolderModal(null);
    } catch (err) {
      setFolderModalError(err instanceof Error ? err.message : isZh ? '保存失败' : 'Save failed');
    } finally {
      setFolderSaving(false);
    }
  };

  const handleConfirmDeleteFolder = async () => {
    if (!deleteTarget || deletingFolder) return;
    setDeletingFolder(true);
    try {
      const targetName = deleteTarget.name;
      await deleteAssetFolder(deleteTarget.id);
      setDeleteTarget(null);
      pushToast(
        isZh
          ? `已删除文件夹「${targetName}」（本地媒体文件未受影响）`
          : `Deleted folder "${targetName}" (media files on disk were kept)`,
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : isZh ? '删除失败' : 'Delete failed', 'error');
    } finally {
      setDeletingFolder(false);
    }
  };

  const handleMoveAssets = async (assetKeys: string[], targetFolderId: string | null) => {
    if (assetKeys.length === 0) return;
    try {
      await assignAssetsToFolder(assetKeys, targetFolderId);
      setSelectedKeys((prev) => prev.filter((k) => !assetKeys.includes(k)));
      const folderName = targetFolderId ? folderById.get(targetFolderId)?.name : null;
      pushToast(
        targetFolderId
          ? isZh
            ? `已移动 ${assetKeys.length} 项资产到「${folderName ?? '文件夹'}」`
            : `Moved ${assetKeys.length} asset(s) to "${folderName ?? 'folder'}"`
          : isZh
            ? `已将 ${assetKeys.length} 项资产移出文件夹`
            : `Removed ${assetKeys.length} asset(s) from folder`,
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : isZh ? '移动失败' : 'Move failed', 'error');
    }
  };

  const toggleSelectKey = (key: string) => {
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const toggleSelectPageAll = () => {
    const pageKeys = pageItems.map((a) => makeAssetFolderKey(a.projectId, a.relativePath));
    const allSelected = pageKeys.length > 0 && pageKeys.every((k) => selectedKeySet.has(k));
    if (allSelected) {
      setSelectedKeys((prev) => prev.filter((k) => !pageKeys.includes(k)));
    } else {
      setSelectedKeys((prev) => [...new Set([...prev, ...pageKeys])]);
    }
  };

  const handleDragStartAsset = (e: React.DragEvent, assetKey: string) => {
    const keysToMove = selectedKeySet.has(assetKey) && selectedKeys.length > 1 ? selectedKeys : [assetKey];
    e.dataTransfer.setData(DRAG_ASSET_KEYS_MIME, JSON.stringify(keysToMove));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDropOnFolder = (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    setDropTargetId(null);
    const raw = e.dataTransfer.getData(DRAG_ASSET_KEYS_MIME);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        void handleMoveAssets(parsed.filter((x): x is string => typeof x === 'string'), targetFolderId);
      }
    } catch {
      // ignore non-asset drag payloads
    }
  };

  const handleDragOverTarget = (e: React.DragEvent, targetKey: string) => {
    if (!e.dataTransfer.types.includes(DRAG_ASSET_KEYS_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetId !== targetKey) setDropTargetId(targetKey);
  };

  const badgeLabel = ({ kind, category, relativePath }: AssetItem) => {
    if (isSubtitlePath(relativePath)) return t.assets.subtitles;
    if (kind === 'video' && category === 'final') return t.assets.final;
    if (isZh) {
      if (kind === 'image') return '图片';
      if (kind === 'video') return '视频';
      if (kind === 'audio') return '音频';
      if (kind === 'script') return '脚本';
    }
    return category && category !== 'final' ? category : kind;
  };

  // Excluded parent IDs when renaming/moving a folder (cannot pick itself or its descendants)
  const forbiddenParentIds = useMemo(() => {
    if (folderModal?.mode !== 'rename') return new Set<string>();
    return collectFolderSubtreeIds(assetFolders, folderModal.folder.id);
  }, [folderModal, assetFolders]);

  const renderFolderTreeNodes = (nodes: AssetFolderNode[]) => {
    return nodes.map((node) => {
      const { folder, depth, children } = node;
      const isActive = scope.kind === 'folder' && scope.folderId === folder.id;
      const hasChildren = children.length > 0;
      const isExpanded = expandedFolderIds[folder.id] ?? true;
      const totalCount = recursiveFolderCounts.get(folder.id) ?? 0;
      const targetKey = `folder:${folder.id}`;

      return (
        <div key={folder.id}>
          <div
            className={`otv-folder-row ${isActive ? 'is-active' : ''} ${dropTargetId === targetKey ? 'is-drop-target' : ''}`}
            style={{ paddingLeft: `calc(var(--od-space-6) + ${depth * 14}px)` }}
            data-testid={`asset-folder-item-${folder.id}`}
            onDragOver={(e) => handleDragOverTarget(e, targetKey)}
            onDragLeave={() => {
              if (dropTargetId === targetKey) setDropTargetId(null);
            }}
            onDrop={(e) => handleDropOnFolder(e, folder.id)}
          >
            {hasChildren ? (
              <Button
                type="button"
                variant="plain"
                className="otv-folder-toggle"
                aria-label={isExpanded ? (isZh ? '收起子文件夹' : 'Collapse') : (isZh ? '展开子文件夹' : 'Expand')}
                onClick={() =>
                  setExpandedFolderIds((prev) => ({ ...prev, [folder.id]: !isExpanded }))
                }
              >
                {isExpanded ? <RiArrowDownSLine size={14} /> : <RiArrowRightSLine size={14} />}
              </Button>
            ) : (
              <span className="otv-folder-toggle-spacer" aria-hidden="true" />
            )}

            <Button
              type="button"
              variant="plain"
              className="otv-folder-select-btn"
              onClick={() => switchScope({ kind: 'folder', folderId: folder.id })}
              title={folder.name}
            >
              {isActive ? <RiFolderOpenLine size={14} aria-hidden="true" /> : <RiFolderLine size={14} aria-hidden="true" />}
              <span className="otv-folder-select-label">{folder.name}</span>
              <span className="otv-folder-count">{totalCount}</span>
            </Button>

            <div className="otv-folder-row-actions">
              <Dropdown>
                <DropdownTrigger
                  render={
                    <IconButton
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label={isZh ? '文件夹操作' : 'Folder actions'}
                      icon={<RiMore2Fill size={13} aria-hidden="true" />}
                    />
                  }
                />
                <DropdownContent container={portal} placement="bottom-end" positionerClassName="otv-od-positioner">
                  <DropdownItem onClick={() => openCreateFolderModal(folder.id)}>
                    <RiFolderAddLine size={14} aria-hidden="true" />
                    {isZh ? '新建子文件夹' : 'New subfolder'}
                  </DropdownItem>
                  <DropdownItem onClick={() => openRenameFolderModal(folder)}>
                    <RiEditLine size={14} aria-hidden="true" />
                    {isZh ? '重命名 / 移动位置' : 'Rename / Move'}
                  </DropdownItem>
                  <DropdownItem onClick={() => setDeleteTarget(folder)}>
                    <RiDeleteBinLine size={14} aria-hidden="true" />
                    {isZh ? '删除文件夹' : 'Delete folder'}
                  </DropdownItem>
                </DropdownContent>
              </Dropdown>
            </div>
          </div>

          {hasChildren && isExpanded && renderFolderTreeNodes(children)}
        </div>
      );
    });
  };

  const renderMoveFolderDropdownItems = (assetKeys: string[], currentFolderId?: string) => (
    <>
      {flatFolders.map(({ folder, depth }) => (
        <DropdownItem
          key={folder.id}
          onClick={() => void handleMoveAssets(assetKeys, folder.id)}
        >
          <span
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 'var(--od-space-6)',
              paddingLeft: `${depth * 12}px`,
            }}
          >
            <RiFolderLine size={13} aria-hidden="true" />
            <span>{folder.name}</span>
            {currentFolderId === folder.id && <RiCheckLine size={12} aria-hidden="true" />}
          </span>
        </DropdownItem>
      ))}
      <DropdownItem
        onClick={() =>
          openCreateFolderModal(scope.kind === 'folder' ? scope.folderId : null, assetKeys)
        }
      >
        <RiFolderAddLine size={14} aria-hidden="true" />
        {isZh ? '新建文件夹并移入...' : 'New folder & move...'}
      </DropdownItem>
      {(currentFolderId || scope.kind === 'folder' || assetKeys.some((k) => Boolean(assetFolderAssignments[k]))) && (
        <DropdownItem onClick={() => void handleMoveAssets(assetKeys, null)}>
          <RiInboxLine size={14} aria-hidden="true" />
          {isZh ? '移出文件夹（设为未归类）' : 'Remove from folder'}
        </DropdownItem>
      )}
    </>
  );

  const activeProjectGroup =
    scope.kind === 'project' ? projectGroups.find((p) => p.projectId === scope.projectId) : undefined;
  const showBatchBar = batchMode || selectedKeys.length > 0;
  const pageKeys = pageItems.map((a) => makeAssetFolderKey(a.projectId, a.relativePath));
  const allOnPageSelected = pageKeys.length > 0 && pageKeys.every((k) => selectedKeySet.has(k));

  return (
    <div className="otv-assets-page" data-testid="assets-view">
      <LazyStyle id="otv-assets-view" css={assetsViewCss} />

      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">{t.app.assets}</h1>
          <div className="otv-page-subtitle">
            {isZh
              ? '按项目与自定义文件夹分类管理本地生成的图片、视频片段、配音与成片 MP4'
              : 'Organize locally generated images, clips, audio stems, and stitched finals with project & custom folders'}
          </div>
        </div>
        <div className="otv-assets-header-actions">
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="assets-new-folder-btn"
            icon={<RiFolderAddLine size={14} aria-hidden="true" />}
            onClick={() => openCreateFolderModal(scope.kind === 'folder' ? scope.folderId : null)}
          >
            <span>{isZh ? '新建文件夹' : 'New Folder'}</span>
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<RiRefreshLine size={14} aria-hidden="true" />}
            onClick={() => {
              void refreshAllAssets();
              void refreshAssetFolders();
            }}
          >
            <span>{t.app.refresh}</span>
          </Button>
        </div>
      </div>

      <div className="otv-assets-layout">
        {/* Left Folder Tree Sidebar */}
        <aside className="otv-assets-sidebar" aria-label={isZh ? '资产文件夹目录' : 'Asset folders'} data-testid="assets-folder-sidebar">
          <div className="otv-folder-section">
            <div className="otv-folder-section-head">
              <span className="otv-folder-section-title">{isZh ? '快速视图' : 'Views'}</span>
            </div>
            <div className="otv-folder-tree">
              <div className={`otv-folder-row ${scope.kind === 'all' ? 'is-active' : ''}`}>
                <Button
                  type="button"
                  variant="plain"
                  className="otv-folder-select-btn"
                  data-testid="assets-scope-all"
                  onClick={() => switchScope({ kind: 'all' })}
                >
                  <RiStackLine size={14} aria-hidden="true" />
                  <span className="otv-folder-select-label">{isZh ? '全部资产' : 'All Assets'}</span>
                  <span className="otv-folder-count">{visibleAssets.length}</span>
                </Button>
              </div>

              <div
                className={`otv-folder-row ${scope.kind === 'unfiled' ? 'is-active' : ''} ${dropTargetId === 'unfiled' ? 'is-drop-target' : ''}`}
                onDragOver={(e) => handleDragOverTarget(e, 'unfiled')}
                onDragLeave={() => {
                  if (dropTargetId === 'unfiled') setDropTargetId(null);
                }}
                onDrop={(e) => handleDropOnFolder(e, null)}
              >
                <Button
                  type="button"
                  variant="plain"
                  className="otv-folder-select-btn"
                  data-testid="assets-scope-unfiled"
                  onClick={() => switchScope({ kind: 'unfiled' })}
                >
                  <RiInboxLine size={14} aria-hidden="true" />
                  <span className="otv-folder-select-label">{isZh ? '未归类' : 'Unfiled'}</span>
                  <span className="otv-folder-count">{unfiledCount}</span>
                </Button>
              </div>
            </div>
          </div>

          <div className="otv-folder-section">
            <div className="otv-folder-section-head">
              <span className="otv-folder-section-title">{isZh ? '我的文件夹' : 'My Folders'}</span>
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                title={isZh ? '新建顶层文件夹' : 'New top-level folder'}
                aria-label={isZh ? '新建顶层文件夹' : 'New top-level folder'}
                icon={<RiFolderAddLine size={14} aria-hidden="true" />}
                onClick={() => openCreateFolderModal(null)}
              />
            </div>

            {folderTree.length === 0 ? (
              <div className="otv-folder-empty-hint">
                {isZh
                  ? '暂无自定义文件夹。点击「新建文件夹」按角色、场景、参考图或成片分类，支持直接拖拽归档。'
                  : 'No custom folders yet. Create folders by cast, scenes, or deliveries, and drag assets right in.'}
              </div>
            ) : (
              <div className="otv-folder-tree">{renderFolderTreeNodes(folderTree)}</div>
            )}
          </div>

          {projectGroups.length > 0 && (
            <div className="otv-folder-section">
              <div className="otv-folder-section-head">
                <span className="otv-folder-section-title">{isZh ? '按项目浏览' : 'By Project'}</span>
              </div>
              <div className="otv-folder-tree">
                {projectGroups.map((proj) => {
                  const active = scope.kind === 'project' && scope.projectId === proj.projectId;
                  return (
                    <div key={proj.projectId} className={`otv-folder-row ${active ? 'is-active' : ''}`}>
                      <Button
                        type="button"
                        variant="plain"
                        className="otv-folder-select-btn"
                        title={proj.projectName}
                        onClick={() => switchScope({ kind: 'project', projectId: proj.projectId })}
                      >
                        <RiFolderFill size={14} aria-hidden="true" />
                        <span className="otv-folder-select-label">{proj.projectName}</span>
                        <span className="otv-folder-count">{proj.count}</span>
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </aside>

        {/* Right Main Content Pane */}
        <div className="otv-assets-main">
          <div className="otv-assets-breadcrumb-bar">
            <nav className="otv-assets-breadcrumbs" aria-label={isZh ? '当前文件夹路径' : 'Folder path'}>
              <Button
                type="button"
                variant="plain"
                className={`otv-breadcrumb-btn ${scope.kind === 'all' ? 'is-current' : ''}`}
                onClick={() => switchScope({ kind: 'all' })}
              >
                <RiStackLine size={14} aria-hidden="true" />
                <span>{isZh ? '全部资产' : 'All Assets'}</span>
              </Button>

              {scope.kind === 'unfiled' && (
                <>
                  <RiArrowRightSLine size={14} className="otv-subtle" aria-hidden="true" />
                  <span className="otv-breadcrumb-btn is-current">{isZh ? '未归类' : 'Unfiled'}</span>
                </>
              )}

              {scope.kind === 'project' && (
                <>
                  <RiArrowRightSLine size={14} className="otv-subtle" aria-hidden="true" />
                  <span className="otv-breadcrumb-btn is-current">
                    {activeProjectGroup?.projectName ?? scope.projectId}
                  </span>
                </>
              )}

              {scope.kind === 'folder' &&
                breadcrumbChain.map((crumb, idx) => {
                  const isLast = idx === breadcrumbChain.length - 1;
                  return (
                    <span key={crumb.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
                      <RiArrowRightSLine size={14} className="otv-subtle" aria-hidden="true" />
                      <Button
                        type="button"
                        variant="plain"
                        className={`otv-breadcrumb-btn ${isLast ? 'is-current' : ''}`}
                        onClick={() => switchScope({ kind: 'folder', folderId: crumb.id })}
                      >
                        {crumb.name}
                      </Button>
                    </span>
                  );
                })}
            </nav>

            <div className="otv-assets-toolbar-right">
              {scope.kind === 'folder' && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<RiFolderAddLine size={14} aria-hidden="true" />}
                  onClick={() => openCreateFolderModal(scope.folderId)}
                >
                  <span>{isZh ? '新建子文件夹' : 'Subfolder'}</span>
                </Button>
              )}
              <Button
                type="button"
                variant={showBatchBar ? 'primary' : 'secondary'}
                size="sm"
                data-testid="assets-batch-toggle"
                icon={<RiCheckDoubleLine size={14} aria-hidden="true" />}
                onClick={() => {
                  if (showBatchBar) {
                    setBatchMode(false);
                    setSelectedKeys([]);
                  } else {
                    setBatchMode(true);
                  }
                }}
              >
                <span>{showBatchBar ? (isZh ? '完成整理' : 'Done') : (isZh ? '批量整理' : 'Organize')}</span>
              </Button>
            </div>
          </div>

          <div className="otv-filter-bar">
            <Tabs
              variant="pill"
              size="sm"
              value={kindFilter}
              onValueChange={(value) => { setKindFilter(value as typeof kindFilter); setPage(0); }}
              className="otv-od-tabs-scroll"
            >
              <TabsList aria-label={t.app.assets}>
                <TabsIndicator />
                {(
                  [
                    { id: 'all', label: t.assets.all, count: counts.all },
                    { id: 'image', label: t.assets.images, count: counts.image },
                    { id: 'video', label: t.assets.videos, count: counts.video },
                    { id: 'audio', label: t.assets.audio, count: counts.audio },
                    { id: 'script', label: t.assets.scripts, count: counts.script },
                  ] as const
                ).map((tab) => (
                  <TabsTrigger key={tab.id} value={tab.id}>
                    <span>{tab.label}</span>
                    <span className="otv-pill-count">{tab.count}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>

            <div className="otv-search-wrap" style={{ width: 'min(240px, 100%)', maxWidth: '100%' }}>
              <RiSearchLine size={14} className="otv-subtle" />
              <input
                type="text"
                placeholder={isZh ? '搜索文件名 / 项目 / 文件夹' : t.app.search}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setPage(0); }}
              />
            </div>
          </div>

          {showBatchBar && (
            <div className="otv-assets-batch-bar" data-testid="assets-batch-bar">
              <div className="otv-assets-batch-info">
                <span>
                  {isZh
                    ? `已选择 ${selectedKeys.length} 项资产（可直接拖拽到左侧文件夹，或点击右侧批量移动）`
                    : `${selectedKeys.length} selected (drag to a folder or move in batch)`}
                </span>
              </div>
              <div className="otv-assets-batch-actions">
                <Button type="button" variant="secondary" size="sm" onClick={toggleSelectPageAll}>
                  {allOnPageSelected
                    ? isZh ? '取消全选本页' : 'Deselect page'
                    : isZh ? '全选本页' : 'Select page'}
                </Button>
                <Dropdown>
                  <DropdownTrigger
                    render={
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        disabled={selectedKeys.length === 0}
                        data-testid="assets-batch-move-btn"
                        icon={<RiFolderTransferLine size={14} aria-hidden="true" />}
                      >
                        <span>{isZh ? '移动到文件夹' : 'Move to Folder'}</span>
                      </Button>
                    }
                  />
                  <DropdownContent container={portal} placement="bottom-end" positionerClassName="otv-od-positioner">
                    {renderMoveFolderDropdownItems(selectedKeys)}
                  </DropdownContent>
                </Dropdown>
                {selectedKeys.length > 0 && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedKeys([])}>
                    {isZh ? '清空' : 'Clear'}
                  </Button>
                )}
              </div>
            </div>
          )}

          {/* Subfolder Cards Grid */}
          {visibleSubfolders.length > 0 && (
            <div className="otv-folder-cards-grid" data-testid="assets-subfolder-cards">
              {visibleSubfolders.map((folder) => {
                const count = recursiveFolderCounts.get(folder.id) ?? 0;
                const directCount = directFolderCounts.get(folder.id) ?? 0;
                const childCount = getChildFolders(assetFolders, folder.id).length;
                const targetKey = `card:${folder.id}`;
                return (
                  <div
                    key={folder.id}
                    className={`otv-folder-card ${dropTargetId === targetKey ? 'is-drop-target' : ''}`}
                    data-testid={`asset-folder-card-${folder.id}`}
                    onDragOver={(e) => handleDragOverTarget(e, targetKey)}
                    onDragLeave={() => {
                      if (dropTargetId === targetKey) setDropTargetId(null);
                    }}
                    onDrop={(e) => handleDropOnFolder(e, folder.id)}
                  >
                    <Button
                      type="button"
                      variant="plain"
                      className="otv-folder-card-main"
                      onClick={() => switchScope({ kind: 'folder', folderId: folder.id })}
                    >
                      <span className="otv-folder-card-icon" aria-hidden="true">
                        <RiFolderFill size={18} />
                      </span>
                      <span className="otv-folder-card-meta">
                        <span className="otv-folder-card-name" title={folder.name}>
                          {folder.name}
                        </span>
                        <span className="otv-folder-card-sub">
                          {isZh
                            ? childCount > 0
                              ? `${count} 项资产 · ${childCount} 个子文件夹`
                              : `${directCount} 项资产`
                            : childCount > 0
                              ? `${count} assets · ${childCount} subfolders`
                              : `${directCount} assets`}
                        </span>
                      </span>
                    </Button>

                    <Dropdown>
                      <DropdownTrigger
                        render={
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            aria-label={isZh ? '更多文件夹操作' : 'Folder menu'}
                            icon={<RiMore2Fill size={14} aria-hidden="true" />}
                          />
                        }
                      />
                      <DropdownContent container={portal} placement="bottom-end" positionerClassName="otv-od-positioner">
                        <DropdownItem onClick={() => openCreateFolderModal(folder.id)}>
                          <RiFolderAddLine size={14} aria-hidden="true" />
                          {isZh ? '新建子文件夹' : 'New subfolder'}
                        </DropdownItem>
                        <DropdownItem onClick={() => openRenameFolderModal(folder)}>
                          <RiEditLine size={14} aria-hidden="true" />
                          {isZh ? '重命名 / 移动位置' : 'Rename / Move'}
                        </DropdownItem>
                        <DropdownItem onClick={() => setDeleteTarget(folder)}>
                          <RiDeleteBinLine size={14} aria-hidden="true" />
                          {isZh ? '删除文件夹' : 'Delete folder'}
                        </DropdownItem>
                      </DropdownContent>
                    </Dropdown>
                  </div>
                );
              })}
            </div>
          )}

          {pages > 1 && (
            <div className="otv-form-row">
              <Button size="sm" variant="secondary" disabled={current === 0} onClick={() => setPage(current - 1)}>
                {isZh ? '上一页' : 'Previous'}
              </Button>
              <span aria-live="polite">{current + 1} / {pages}</span>
              <Button size="sm" variant="secondary" disabled={current === pages - 1} onClick={() => setPage(current + 1)}>
                {isZh ? '下一页' : 'Next'}
              </Button>
            </div>
          )}

          {filtered.length === 0 ? (
            <div className="otv-card otv-card-pad" style={{ padding: 'var(--od-space-48)', alignItems: 'center', gap: 'var(--od-space-10)' }}>
              <RiImageLine size={24} className="otv-subtle" />
              <p className="otv-muted" style={{ margin: 0 }}>
                {scope.kind === 'folder' && visibleSubfolders.length === 0
                  ? isZh
                    ? '该文件夹暂时为空：你可以从「全部资产 / 未归类」拖拽素材到这里，或用卡片菜单移动进来。'
                    : 'This folder is empty. Drag assets here or use the Move menu on any asset card.'
                  : query.trim() || kindFilter !== 'all'
                    ? t.assets.noMatches
                    : t.assets.empty}
              </p>
            </div>
          ) : (
            <div className={`otv-assets-grid ${showBatchBar ? 'is-batch-mode' : ''}`}>
              {pageItems.map((asset) => {
                const assetKey = makeAssetFolderKey(asset.projectId, asset.relativePath);
                const assignedFolderId = assetFolderAssignments[assetKey];
                const assignedFolder = assignedFolderId ? folderById.get(assignedFolderId) : undefined;
                const isSelected = selectedKeySet.has(assetKey);
                const mediaUrl = api.getAssetFileUrl(asset.projectId, asset);
                const FileIcon = asset.kind === 'model3d' ? ModelAssetIcon : RiFileTextLine;

                return (
                  <div
                    key={assetKey}
                    draggable
                    onDragStart={(e) => handleDragStartAsset(e, assetKey)}
                    className={`otv-card otv-asset-card ${isSelected ? 'is-selected' : ''}`}
                    data-testid="asset-card"
                  >
                    <div className="otv-media-stage">
                      <Button
                        type="button"
                        variant="plain"
                        className={`otv-asset-select-check ${isSelected ? 'is-checked' : ''}`}
                        aria-label={isSelected ? (isZh ? '取消选择' : 'Deselect') : (isZh ? '选择资产' : 'Select asset')}
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleSelectKey(assetKey);
                        }}
                      >
                        {isSelected && <RiCheckLine size={14} aria-hidden="true" />}
                      </Button>

                      {(asset.kind === 'image' || asset.kind === 'video') && (
                        <Dialog.Trigger
                          handle={preview}
                          payload={asset}
                          className="otv-asset-preview"
                          aria-label={`${t.assets.preview} ${asset.name}`}
                        >
                          <MediaThumbnail src={mediaUrl} kind={asset.kind} alt={asset.name} />
                        </Dialog.Trigger>
                      )}
                      {asset.kind === 'audio' && (
                        <div className="otv-audio-stage">
                          <div className="otv-audio-waves" aria-hidden="true">
                            {WAVE_HEIGHTS.map((h, idx) => (
                              <span key={idx} style={{ height: h }} />
                            ))}
                          </div>
                          <audio src={mediaUrl} controls preload="none" />
                        </div>
                      )}
                      {asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio' && (
                        <div className="otv-script-stage">
                          <FileIcon size={20} className="otv-muted" />
                          <div className="otv-script-lines" aria-hidden="true">
                            <span style={{ width: '82%' }} />
                            <span style={{ width: '64%' }} />
                            <span style={{ width: '74%' }} />
                          </div>
                        </div>
                      )}

                      <span className="otv-media-badge">
                        {asset.kind === 'image' && <RiImageLine size={11} />}
                        {asset.kind === 'video' && <RiFilmLine size={11} />}
                        {asset.kind === 'audio' && <RiMusic2Line size={11} />}
                        {asset.kind !== 'image' && asset.kind !== 'video' && asset.kind !== 'audio' && (
                          <FileIcon size={11} />
                        )}
                        <span>{badgeLabel(asset)}</span>
                      </span>
                    </div>

                    <div className="otv-asset-body">
                      <div className="otv-asset-title" title={asset.name}>
                        {asset.name}
                      </div>

                      {assignedFolder && (
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-asset-folder-pill"
                          title={assignedFolder.name}
                          onClick={() => switchScope({ kind: 'folder', folderId: assignedFolder.id })}
                        >
                          <RiFolderLine size={11} aria-hidden="true" />
                          <span className="otv-asset-folder-pill-name">{assignedFolder.name}</span>
                        </Button>
                      )}

                      <div className="otv-asset-card-footer">
                        <span
                          className="otv-subtle"
                          style={{
                            fontSize: 'var(--od-text-xs)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            minWidth: 0,
                          }}
                          title={asset.projectName ?? asset.projectId}
                        >
                          {asset.projectName ?? asset.projectId}
                        </span>

                        <div className="otv-asset-card-actions">
                          <Dropdown>
                            <DropdownTrigger
                              render={
                                <IconButton
                                  type="button"
                                  variant="ghost"
                                  size="xs"
                                  title={isZh ? '移动到文件夹' : 'Move to folder'}
                                  aria-label={isZh ? '移动到文件夹' : 'Move to folder'}
                                  icon={<RiFolderTransferLine size={13} aria-hidden="true" />}
                                />
                              }
                            />
                            <DropdownContent container={portal} placement="bottom-end" positionerClassName="otv-od-positioner">
                              {renderMoveFolderDropdownItems([assetKey], assignedFolder?.id)}
                            </DropdownContent>
                          </Dropdown>

                          <Button
                            type="button"
                            variant="plain"
                            className="otv-link-action"
                            onClick={() =>
                              void navigate(buildWorkspacePath(asset.projectId, 'canvas', asset.canvasId))
                            }
                          >
                            <span>{isZh ? '打开项目' : 'Open'}</span>
                            <RiArrowRightUpLine size={12} aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Media Preview Dialog */}
      <Dialog.Root handle={preview}>
        {({ payload }) => payload && (
          <Dialog.Portal container={portal}>
            <Dialog.Viewport className="otv-modal-backdrop">
              <Dialog.Popup className="otv-modal otv-asset-dialog">
                <div className="otv-modal-header">
                  <Dialog.Title className="otv-modal-title" title={payload.name}>{payload.name}</Dialog.Title>
                  <Dialog.Close render={
                    <IconButton variant="ghost" size="sm" aria-label={t.app.close} icon={<RiCloseLine size={16} />} />
                  } />
                </div>
                {payload.kind === 'video'
                  ? <video src={api.getAssetFileUrl(payload.projectId, payload)} controls autoPlay playsInline />
                  : <img src={api.getAssetFileUrl(payload.projectId, payload)} alt={payload.name} />}
              </Dialog.Popup>
            </Dialog.Viewport>
          </Dialog.Portal>
        )}
      </Dialog.Root>

      {/* Create / Rename Folder Dialog */}
      <Dialog.Root open={folderModal !== null} onOpenChange={(open) => { if (!open) setFolderModal(null); }}>
        <Dialog.Portal container={portal}>
          <Dialog.Viewport className="otv-modal-backdrop">
            <Dialog.Popup className="otv-modal otv-folder-modal" data-testid="asset-folder-dialog">
              <div className="otv-modal-header">
                <Dialog.Title className="otv-modal-title">
                  {folderModal?.mode === 'rename'
                    ? isZh ? '编辑文件夹' : 'Edit Folder'
                    : isZh ? '新建文件夹' : 'New Folder'}
                </Dialog.Title>
                <Dialog.Close render={
                  <IconButton variant="ghost" size="sm" aria-label={t.app.close} icon={<RiCloseLine size={16} />} />
                } />
              </div>
              <form onSubmit={(e) => void handleSubmitFolderModal(e)}>
                <div className="otv-folder-modal-body">
                  <label className="otv-folder-field">
                    <span className="otv-folder-field-label">{isZh ? '文件夹名称' : 'Folder Name'}</span>
                    <input
                      type="text"
                      className="otv-folder-input"
                      data-testid="asset-folder-name-input"
                      placeholder={isZh ? '例如：R03 角色定妆 / 场景参考 / 最终成片' : 'e.g. Cast / Scenes / Finals'}
                      value={folderNameInput}
                      onChange={(e) => {
                        setFolderNameInput(e.target.value);
                        if (folderModalError) setFolderModalError('');
                      }}
                      autoFocus
                      maxLength={80}
                    />
                  </label>

                  <label className="otv-folder-field">
                    <span className="otv-folder-field-label">{isZh ? '上级文件夹（可选）' : 'Parent Folder (optional)'}</span>
                    <select
                      className="otv-folder-select"
                      value={folderParentInput}
                      onChange={(e) => setFolderParentInput(e.target.value)}
                    >
                      <option value="">{isZh ? '顶层目录（无上级）' : 'Top level (no parent)'}</option>
                      {flatFolders
                        .filter(({ folder }) => !forbiddenParentIds.has(folder.id))
                        .map(({ folder, depth }) => (
                          <option key={folder.id} value={folder.id}>
                            {`${'　'.repeat(depth)}${depth > 0 ? '└ ' : ''}${folder.name}`}
                          </option>
                        ))}
                    </select>
                  </label>

                  {folderModalError && <div className="otv-folder-error">{folderModalError}</div>}
                </div>

                <div className="otv-folder-modal-footer">
                  <Button type="button" variant="secondary" size="sm" onClick={() => setFolderModal(null)}>
                    {isZh ? '取消' : 'Cancel'}
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={folderSaving}
                    data-testid="asset-folder-submit-btn"
                  >
                    {folderSaving
                      ? isZh ? '保存中...' : 'Saving...'
                      : folderModal?.mode === 'rename'
                        ? isZh ? '保存修改' : 'Save'
                        : isZh ? '创建文件夹' : 'Create'}
                  </Button>
                </div>
              </form>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Safe Delete Folder Confirm Dialog */}
      <Dialog.Root open={deleteTarget !== null} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <Dialog.Portal container={portal}>
          <Dialog.Viewport className="otv-modal-backdrop">
            <Dialog.Popup className="otv-modal otv-folder-modal">
              <div className="otv-modal-header">
                <Dialog.Title className="otv-modal-title">
                  {isZh ? '删除文件夹' : 'Delete Folder'}
                </Dialog.Title>
                <Dialog.Close render={
                  <IconButton variant="ghost" size="sm" aria-label={t.app.close} icon={<RiCloseLine size={16} />} />
                } />
              </div>
              <div className="otv-folder-modal-body">
                <p className="otv-muted" style={{ margin: 0, lineHeight: 1.6 }}>
                  {isZh
                    ? `确定删除文件夹「${deleteTarget?.name ?? ''}」及其子文件夹吗？此操作仅移除文件夹分组，绝不会删除硬盘上的任何图片、视频或音频文件，文件夹内的资产会自动回到「未归类」。`
                    : `Delete folder "${deleteTarget?.name ?? ''}" and any subfolders? This only removes the folder grouping — media files on disk are never deleted and will return to Unfiled.`}
                </p>
              </div>
              <div className="otv-folder-modal-footer">
                <Button type="button" variant="secondary" size="sm" onClick={() => setDeleteTarget(null)}>
                  {isZh ? '取消' : 'Cancel'}
                </Button>
                <Button
                  type="button"
                  variant="danger"
                  size="sm"
                  disabled={deletingFolder}
                  onClick={() => void handleConfirmDeleteFolder()}
                >
                  {deletingFolder ? (isZh ? '删除中...' : 'Deleting...') : (isZh ? '确认删除' : 'Delete')}
                </Button>
              </div>
            </Dialog.Popup>
          </Dialog.Viewport>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
