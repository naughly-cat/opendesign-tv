import { MediaThumbnail } from '@/components/common/MediaThumbnail';
import { use, useEffect, useMemo, useRef, useState } from 'react';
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
import RiEyeLine from 'open-design-ui/icons/eye-line';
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
import RiSparklingLine from 'open-design-ui/icons/sparkling-line';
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
import { AssetFolderMoveDialog } from './AssetFolderMoveDialog';
import assetsViewCss from './assets-view.css?inline';

const PAGE_SIZE = 24;
const WAVE_HEIGHTS = [12, 22, 16, 30, 20, 34, 18, 28, 14, 26, 20, 32, 16, 24, 12];
const DRAG_ASSET_KEYS_MIME = 'application/x-opentv-asset-keys';

const STARTER_PRESET_FOLDERS = {
  zh: ['角色定妆', '场景参考', '关键帧参考', '视频片段', '配音与音效', '成片与封面'],
  en: ['Cast Sheets', 'Scenes', 'Keyframes', 'Video Clips', 'Audio & SFX', 'Finals & Covers'],
} as const;

type FolderViewScope =
  | { kind: 'all' }
  | { kind: 'unfiled' }
  | { kind: 'project'; projectId: string }
  | { kind: 'folder'; folderId: string };

type FolderModalState =
  | { mode: 'create'; parentId: string | null }
  | { mode: 'rename'; folder: AssetFolder };

type MoveDialogState = {
  assetKeys: string[];
  targetLabel?: string;
  currentFolderId?: string | null;
};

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
  const [kindFilter, setKindFilter] = useState<'all' | 'image' | 'video' | 'audio' | 'script' | 'model3d'>('all');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);

  const [batchMode, setBatchMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [lastSelectedKey, setLastSelectedKey] = useState<string | null>(null);
  const [draggingKeys, setDraggingKeys] = useState<string[]>([]);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [recentFolderIds, setRecentFolderIds] = useState<string[]>([]);
  const [creatingStarterSet, setCreatingStarterSet] = useState(false);

  const [folderModal, setFolderModal] = useState<FolderModalState | null>(null);
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderParentInput, setFolderParentInput] = useState<string>('');
  const [folderModalError, setFolderModalError] = useState('');
  const [folderSaving, setFolderSaving] = useState(false);

  const [moveDialog, setMoveDialog] = useState<MoveDialogState | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AssetFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const [previewAsset, setPreviewAsset] = useState<AssetItem | null>(null);
  const portal = use(PortalContainer);
  const hoverExpandTimerRef = useRef<{ folderId: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  useEffect(() => {
    void refreshAllAssets();
    void refreshAssetFolders();
  }, [refreshAllAssets, refreshAssetFolders]);

  useEffect(() => {
    return () => {
      if (hoverExpandTimerRef.current) clearTimeout(hoverExpandTimerRef.current.timer);
    };
  }, []);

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
      model3d: scopedAssets.filter((a) => a.kind === 'model3d').length,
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
  const draggingKeySet = useMemo(() => new Set(draggingKeys), [draggingKeys]);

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

  // Quick-file folder chips shown on the bottom floating dock (prioritizes recently used + top folders)
  const quickTargetFolders = useMemo(() => {
    const currentFolder = scope.kind === 'folder' ? scope.folderId : null;
    const seen = new Set<string>();
    const list: AssetFolder[] = [];
    for (const fid of recentFolderIds) {
      const f = folderById.get(fid);
      if (f && f.id !== currentFolder && !seen.has(f.id)) {
        seen.add(f.id);
        list.push(f);
      }
    }
    for (const { folder } of flatFolders) {
      if (folder.id !== currentFolder && !seen.has(folder.id)) {
        seen.add(folder.id);
        list.push(folder);
      }
    }
    return list.slice(0, 4);
  }, [recentFolderIds, flatFolders, folderById, scope]);

  const rememberRecentFolder = (folderId: string | null) => {
    if (!folderId) return;
    setRecentFolderIds((prev) => [folderId, ...prev.filter((id) => id !== folderId)].slice(0, 6));
  };

  const switchScope = (next: FolderViewScope) => {
    setScope(next);
    setPage(0);
    setSelectedKeys([]);
    setLastSelectedKey(null);
  };

  const openCreateFolderModal = (parentId: string | null) => {
    setFolderModal({ mode: 'create', parentId });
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

  const handleCreateStarterFolders = async () => {
    if (creatingStarterSet) return;
    setCreatingStarterSet(true);
    const names = isZh ? STARTER_PRESET_FOLDERS.zh : STARTER_PRESET_FOLDERS.en;
    let createdCount = 0;
    try {
      for (const name of names) {
        const exists = assetFolders.some(
          (f) => !normalizeFolderParentId(f.parentId) && f.name.toLowerCase() === name.toLowerCase(),
        );
        if (exists) continue;
        await createAssetFolder({ name, parentId: null });
        createdCount += 1;
      }
      pushToast(
        createdCount > 0
          ? isZh
            ? `已一键创建 ${createdCount} 个常用制作文件夹`
            : `Created ${createdCount} starter folder(s)`
          : isZh
            ? '常用文件夹已存在'
            : 'Starter folders already exist',
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : isZh ? '创建失败' : 'Create failed', 'error');
    } finally {
      setCreatingStarterSet(false);
    }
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
        rememberRecentFolder(created.id);
        pushToast(isZh ? `已创建文件夹「${created.name}」` : `Created folder "${created.name}"`, 'success');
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
      rememberRecentFolder(targetFolderId);
      setSelectedKeys((prev) => prev.filter((k) => !assetKeys.includes(k)));
      const folderName = targetFolderId ? folderById.get(targetFolderId)?.name : null;
      pushToast(
        targetFolderId
          ? isZh
            ? `已移动 ${assetKeys.length} 项资产到「${folderName ?? '文件夹'}」`
            : `Moved ${assetKeys.length} asset(s) to "${folderName ?? 'folder'}"`
          : isZh
            ? `已将 ${assetKeys.length} 项资产移至未归类`
            : `Moved ${assetKeys.length} asset(s) to Unfiled`,
        'success',
      );
    } catch (err) {
      pushToast(err instanceof Error ? err.message : isZh ? '移动失败' : 'Move failed', 'error');
    }
  };

  const handleSelectAsset = (key: string, shiftKey = false) => {
    if (shiftKey && lastSelectedKey) {
      const allKeys = filtered.map((a) => makeAssetFolderKey(a.projectId, a.relativePath));
      const start = allKeys.indexOf(lastSelectedKey);
      const end = allKeys.indexOf(key);
      if (start !== -1 && end !== -1) {
        const [lo, hi] = start <= end ? [start, end] : [end, start];
        const range = allKeys.slice(lo, hi + 1);
        setSelectedKeys((prev) => [...new Set([...prev, ...range])]);
        setLastSelectedKey(key);
        return;
      }
    }
    setSelectedKeys((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
    setLastSelectedKey(key);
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

  const selectAllFiltered = () => {
    const allKeys = filtered.map((a) => makeAssetFolderKey(a.projectId, a.relativePath));
    setSelectedKeys(allKeys);
  };

  const clearHoverExpand = () => {
    if (hoverExpandTimerRef.current) {
      clearTimeout(hoverExpandTimerRef.current.timer);
      hoverExpandTimerRef.current = null;
    }
  };

  const handleDragStartAsset = (e: React.DragEvent, assetKey: string) => {
    const keysToMove = selectedKeySet.has(assetKey) && selectedKeys.length > 1 ? selectedKeys : [assetKey];
    setDraggingKeys(keysToMove);
    e.dataTransfer.setData(DRAG_ASSET_KEYS_MIME, JSON.stringify(keysToMove));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragEndAsset = () => {
    setDraggingKeys([]);
    setDropTargetId(null);
    clearHoverExpand();
  };

  const handleDropOnFolder = (e: React.DragEvent, targetFolderId: string | null) => {
    e.preventDefault();
    clearHoverExpand();
    setDropTargetId(null);
    setDraggingKeys([]);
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

  const handleDragOverTarget = (
    e: React.DragEvent,
    targetKey: string,
    collapsedFolderId?: string,
  ) => {
    if (!e.dataTransfer.types.includes(DRAG_ASSET_KEYS_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropTargetId !== targetKey) setDropTargetId(targetKey);
    if (collapsedFolderId) {
      if (hoverExpandTimerRef.current?.folderId !== collapsedFolderId) {
        clearHoverExpand();
        hoverExpandTimerRef.current = {
          folderId: collapsedFolderId,
          timer: setTimeout(() => {
            setExpandedFolderIds((prev) => ({ ...prev, [collapsedFolderId]: true }));
            hoverExpandTimerRef.current = null;
          }, 450),
        };
      }
    } else if (hoverExpandTimerRef.current) {
      clearHoverExpand();
    }
  };

  const badgeLabel = ({ kind, category, relativePath }: AssetItem) => {
    if (isSubtitlePath(relativePath)) return t.assets.subtitles;
    if (kind === 'video' && category === 'final') return t.assets.final;
    if (isZh) {
      if (kind === 'image') return '图片';
      if (kind === 'video') return '视频';
      if (kind === 'audio') return '音频';
      if (kind === 'script') return '脚本';
      if (kind === 'model3d') return '3D 模型';
    }
    return category && category !== 'final' ? category : kind;
  };

  // Excluded parent IDs when renaming/moving a folder (cannot pick itself or its descendants)
  const forbiddenParentIds = useMemo(() => {
    if (folderModal?.mode !== 'rename') return new Set<string>();
    return collectFolderSubtreeIds(assetFolders, folderModal.folder.id);
  }, [folderModal, assetFolders]);

  const selectionActive = batchMode || selectedKeys.length > 0;
  const isDragging = draggingKeys.length > 0;

  const selectedCommonFolderId = useMemo(() => {
    if (selectedKeys.length === 0) return null;
    const first = assetFolderAssignments[selectedKeys[0]] ?? null;
    return selectedKeys.every((k) => (assetFolderAssignments[k] ?? null) === first) ? first : null;
  }, [selectedKeys, assetFolderAssignments]);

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
            className={`otv-folder-row is-droppable ${isActive ? 'is-active' : ''} ${dropTargetId === targetKey ? 'is-drop-target' : ''}`}
            style={{ paddingLeft: `calc(var(--od-space-6) + ${depth * 14}px)` }}
            data-testid={`asset-folder-item-${folder.id}`}
            onDragOver={(e) =>
              handleDragOverTarget(e, targetKey, hasChildren && !isExpanded ? folder.id : undefined)
            }
            onDragLeave={() => {
              if (dropTargetId === targetKey) setDropTargetId(null);
              if (hoverExpandTimerRef.current?.folderId === folder.id) clearHoverExpand();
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

  const activeProjectGroup =
    scope.kind === 'project' ? projectGroups.find((p) => p.projectId === scope.projectId) : undefined;
  const pageKeys = pageItems.map((a) => makeAssetFolderKey(a.projectId, a.relativePath));
  const allOnPageSelected = pageKeys.length > 0 && pageKeys.every((k) => selectedKeySet.has(k));
  const anySelectedHasFolder = selectedKeys.some((k) => Boolean(assetFolderAssignments[k]));

  const kindTabs = [
    { id: 'all', label: t.assets.all, count: counts.all },
    { id: 'image', label: t.assets.images, count: counts.image },
    { id: 'video', label: t.assets.videos, count: counts.video },
    { id: 'audio', label: t.assets.audio, count: counts.audio },
    { id: 'script', label: t.assets.scripts, count: counts.script },
    ...(counts.model3d > 0 || kindFilter === 'model3d'
      ? [{ id: 'model3d' as const, label: isZh ? '3D 模型' : '3D', count: counts.model3d }]
      : []),
  ];

  return (
    <div className={`otv-assets-page ${isDragging ? 'is-dragging-assets' : ''}`} data-testid="assets-view">
      <LazyStyle id="otv-assets-view" css={assetsViewCss} />

      <div className="otv-page-header">
        <div>
          <h1 className="otv-page-title">{t.app.assets}</h1>
          <div className="otv-page-subtitle">
            {isZh
              ? '按项目与自定义文件夹分类管理素材；支持拖拽、Shift 连选、悬浮快捷栏及搜索直建归类'
              : 'Organize assets with folders via drag-and-drop, Shift range-select, quick-file bar, and instant search-create'}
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
                className={`otv-folder-row is-droppable ${scope.kind === 'unfiled' ? 'is-active' : ''} ${dropTargetId === 'unfiled' ? 'is-drop-target' : ''}`}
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
                <span>
                  {isZh
                    ? '暂无自定义文件夹。可按角色、场景、参考图与成片归类，支持拖拽、多选与搜索直建。'
                    : 'No folders yet. Organize by cast, scenes, keyframes, and finals.'}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={creatingStarterSet}
                  data-testid="assets-create-starter-folders"
                  icon={<RiSparklingLine size={13} aria-hidden="true" />}
                  onClick={() => void handleCreateStarterFolders()}
                >
                  <span>{creatingStarterSet ? (isZh ? '创建中...' : 'Creating...') : (isZh ? '一键建常用分类 (6个)' : 'Create 6 Starter Folders')}</span>
                </Button>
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
                  const targetKey = `crumb:${crumb.id}`;
                  return (
                    <span key={crumb.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--od-space-4)' }}>
                      <RiArrowRightSLine size={14} className="otv-subtle" aria-hidden="true" />
                      <Button
                        type="button"
                        variant="plain"
                        className={`otv-breadcrumb-btn ${!isLast ? 'is-droppable' : ''} ${isLast ? 'is-current' : ''} ${dropTargetId === targetKey ? 'is-drop-target' : ''}`}
                        onClick={() => switchScope({ kind: 'folder', folderId: crumb.id })}
                        onDragOver={!isLast ? (e) => handleDragOverTarget(e, targetKey) : undefined}
                        onDragLeave={!isLast ? () => {
                          if (dropTargetId === targetKey) setDropTargetId(null);
                        } : undefined}
                        onDrop={!isLast ? (e) => handleDropOnFolder(e, crumb.id) : undefined}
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
                variant={selectionActive ? 'primary' : 'secondary'}
                size="sm"
                data-testid="assets-batch-toggle"
                icon={<RiCheckDoubleLine size={14} aria-hidden="true" />}
                onClick={() => {
                  if (selectionActive) {
                    setBatchMode(false);
                    setSelectedKeys([]);
                    setLastSelectedKey(null);
                  } else {
                    setBatchMode(true);
                  }
                }}
              >
                <span>{selectionActive ? (isZh ? '退出整理' : 'Done') : (isZh ? '批量整理' : 'Organize')}</span>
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
                {kindTabs.map((tab) => (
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

          {selectionActive && (
            <div className="otv-assets-batch-bar" data-testid="assets-batch-bar">
              <div className="otv-assets-batch-info">
                <span>
                  {selectedKeys.length > 0
                    ? isZh
                      ? `已选 ${selectedKeys.length} 项（可点击整卡增减、Shift 连选区间，或直接点下方快捷归类）`
                      : `${selectedKeys.length} selected (click cards or Shift-click to extend range)`
                    : isZh
                      ? '整理模式：直接点击任意卡片选中，支持 Shift 范围连选与拖拽到左侧文件夹'
                      : 'Organize mode: click cards to select, Shift-click for range, or drag to folders'}
                </span>
              </div>
              <div className="otv-assets-batch-actions">
                <Button type="button" variant="secondary" size="sm" onClick={toggleSelectPageAll}>
                  {allOnPageSelected
                    ? isZh ? '取消全选本页' : 'Deselect page'
                    : isZh ? `全选本页 (${pageItems.length})` : `Select page (${pageItems.length})`}
                </Button>
                {filtered.length > pageItems.length && (
                  <Button type="button" variant="secondary" size="sm" onClick={selectAllFiltered}>
                    {isZh ? `全选筛选结果 (${filtered.length})` : `Select all (${filtered.length})`}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={selectedKeys.length === 0}
                  data-testid="assets-batch-move-btn"
                  icon={<RiFolderTransferLine size={14} aria-hidden="true" />}
                  onClick={() =>
                    setMoveDialog({
                      assetKeys: selectedKeys,
                      currentFolderId: selectedCommonFolderId,
                    })
                  }
                >
                  <span>{isZh ? '归类到文件夹...' : 'Move to Folder...'}</span>
                </Button>
                {selectedKeys.length > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      setSelectedKeys([]);
                      setLastSelectedKey(null);
                    }}
                  >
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
                    ? '该文件夹暂时为空：你可以从「全部资产 / 未归类」点击任意素材归类，或直接拖拽到这里。'
                    : 'This folder is empty. Click any asset’s folder pill or drag assets here.'
                  : query.trim() || kindFilter !== 'all'
                    ? t.assets.noMatches
                    : t.assets.empty}
              </p>
              {scope.kind === 'folder' && unfiledCount > 0 && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  icon={<RiInboxLine size={14} aria-hidden="true" />}
                  onClick={() => switchScope({ kind: 'unfiled' })}
                >
                  <span>{isZh ? `去「未归类 (${unfiledCount})」挑选素材` : `Browse Unfiled (${unfiledCount})`}</span>
                </Button>
              )}
            </div>
          ) : (
            <div className={`otv-assets-grid ${selectionActive ? 'is-batch-mode' : ''}`}>
              {pageItems.map((asset) => {
                const assetKey = makeAssetFolderKey(asset.projectId, asset.relativePath);
                const assignedFolderId = assetFolderAssignments[assetKey];
                const assignedFolder = assignedFolderId ? folderById.get(assignedFolderId) : undefined;
                const isSelected = selectedKeySet.has(assetKey);
                const isBeingDragged = draggingKeySet.has(assetKey);
                const mediaUrl = api.getAssetFileUrl(asset.projectId, asset);
                const FileIcon = asset.kind === 'model3d' ? ModelAssetIcon : RiFileTextLine;
                const canPreview = asset.kind === 'image' || asset.kind === 'video';

                const onCardPrimaryClick = (e: React.MouseEvent) => {
                  if (selectionActive || e.shiftKey || e.metaKey || e.ctrlKey) {
                    e.preventDefault();
                    e.stopPropagation();
                    handleSelectAsset(assetKey, e.shiftKey);
                  } else if (canPreview) {
                    setPreviewAsset(asset);
                  }
                };

                return (
                  <div
                    key={assetKey}
                    draggable
                    onDragStart={(e) => handleDragStartAsset(e, assetKey)}
                    onDragEnd={handleDragEndAsset}
                    className={`otv-card otv-asset-card ${isSelected ? 'is-selected' : ''} ${isBeingDragged ? 'is-dragging' : ''}`}
                    data-testid="asset-card"
                  >
                    <div
                      className="otv-media-stage"
                      onClick={onCardPrimaryClick}
                      style={{ cursor: selectionActive || canPreview ? 'pointer' : undefined }}
                    >
                      <Button
                        type="button"
                        variant="plain"
                        className={`otv-asset-select-check ${isSelected ? 'is-checked' : ''}`}
                        aria-label={isSelected ? (isZh ? '取消选择' : 'Deselect') : (isZh ? '选择资产' : 'Select asset')}
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectAsset(assetKey, e.shiftKey);
                        }}
                      >
                        {isSelected && <RiCheckLine size={14} aria-hidden="true" />}
                      </Button>

                      {canPreview && (
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="otv-asset-preview-btn"
                          title={t.assets.preview}
                          aria-label={`${t.assets.preview} ${asset.name}`}
                          icon={<RiEyeLine size={14} aria-hidden="true" />}
                          onClick={(e) => {
                            e.stopPropagation();
                            setPreviewAsset(asset);
                          }}
                        />
                      )}

                      {(asset.kind === 'image' || asset.kind === 'video') && (
                        <MediaThumbnail src={mediaUrl} kind={asset.kind} alt={asset.name} />
                      )}
                      {asset.kind === 'audio' && (
                        <div className="otv-audio-stage" onClick={(e) => { if (!selectionActive) e.stopPropagation(); }}>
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

                    <div
                      className="otv-asset-body"
                      onClick={selectionActive ? (e) => {
                        e.stopPropagation();
                        handleSelectAsset(assetKey, e.shiftKey);
                      } : undefined}
                    >
                      <div className="otv-asset-title" title={asset.name}>
                        {asset.name}
                      </div>

                      {assignedFolder ? (
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-asset-folder-pill"
                          title={isZh ? `进入「${assignedFolder.name}」` : assignedFolder.name}
                          onClick={(e) => {
                            e.stopPropagation();
                            switchScope({ kind: 'folder', folderId: assignedFolder.id });
                          }}
                        >
                          <RiFolderLine size={11} aria-hidden="true" />
                          <span className="otv-asset-folder-pill-name">{assignedFolder.name}</span>
                        </Button>
                      ) : (
                        <Button
                          type="button"
                          variant="plain"
                          className="otv-asset-folder-pill is-unfiled"
                          data-testid="asset-card-unfiled-pill"
                          title={isZh ? '点击立即归类到文件夹' : 'Click to file into folder'}
                          onClick={(e) => {
                            e.stopPropagation();
                            setMoveDialog({
                              assetKeys: [assetKey],
                              targetLabel: asset.name,
                              currentFolderId: null,
                            });
                          }}
                        >
                          <RiInboxLine size={11} aria-hidden="true" />
                          <span className="otv-asset-folder-pill-name">
                            {isZh ? '未归类 · 点击归类' : 'Unfiled · File'}
                          </span>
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
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            data-testid="asset-card-move-btn"
                            title={isZh ? '归类 / 移动到文件夹' : 'Move to folder'}
                            aria-label={isZh ? '归类 / 移动到文件夹' : 'Move to folder'}
                            icon={<RiFolderTransferLine size={13} aria-hidden="true" />}
                            onClick={(e) => {
                              e.stopPropagation();
                              setMoveDialog({
                                assetKeys: [assetKey],
                                targetLabel: asset.name,
                                currentFolderId: assignedFolder?.id ?? null,
                              });
                            }}
                          />

                          <Button
                            type="button"
                            variant="plain"
                            className="otv-link-action"
                            onClick={(e) => {
                              e.stopPropagation();
                              void navigate(buildWorkspacePath(asset.projectId, 'canvas', asset.canvasId));
                            }}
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

          {/* Bottom Sticky Quick-File Dock when >= 1 asset is selected */}
          {selectedKeys.length > 0 && (
            <div className="otv-assets-floating-dock" data-testid="assets-floating-dock">
              <div className="otv-assets-floating-group">
                <span style={{ fontWeight: 600, fontSize: 'var(--od-text-sm)' }}>
                  {isZh ? `已选 ${selectedKeys.length} 项` : `${selectedKeys.length} selected`}
                </span>
                {quickTargetFolders.length > 0 && (
                  <>
                    <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                      {isZh ? '一键移入：' : 'Quick move:'}
                    </span>
                    {quickTargetFolders.map((folder) => (
                      <Button
                        key={folder.id}
                        type="button"
                        variant="secondary"
                        size="sm"
                        data-testid={`quick-move-folder-${folder.id}`}
                        icon={<RiFolderLine size={13} aria-hidden="true" />}
                        onClick={() => void handleMoveAssets(selectedKeys, folder.id)}
                      >
                        <span>{folder.name}</span>
                      </Button>
                    ))}
                  </>
                )}
              </div>

              <div className="otv-assets-floating-group">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  icon={<RiFolderTransferLine size={14} aria-hidden="true" />}
                  onClick={() =>
                    setMoveDialog({
                      assetKeys: selectedKeys,
                      currentFolderId: selectedCommonFolderId,
                    })
                  }
                >
                  <span>{isZh ? '选择 / 新建文件夹...' : 'More / New...'}</span>
                </Button>
                {anySelectedHasFolder && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<RiInboxLine size={14} aria-hidden="true" />}
                    onClick={() => void handleMoveAssets(selectedKeys, null)}
                  >
                    <span>{isZh ? '移至未归类' : 'Unfile'}</span>
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSelectedKeys([]);
                    setLastSelectedKey(null);
                  }}
                >
                  {isZh ? '取消选择' : 'Clear'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Media Preview Dialog */}
      <Dialog.Root open={previewAsset !== null} onOpenChange={(open) => { if (!open) setPreviewAsset(null); }}>
        {previewAsset && (
          <Dialog.Portal container={portal}>
            <Dialog.Viewport className="otv-modal-backdrop">
              <Dialog.Popup className="otv-modal otv-asset-dialog">
                <div className="otv-modal-header">
                  <Dialog.Title className="otv-modal-title" title={previewAsset.name}>{previewAsset.name}</Dialog.Title>
                  <Dialog.Close render={
                    <IconButton variant="ghost" size="sm" aria-label={t.app.close} icon={<RiCloseLine size={16} />} />
                  } />
                </div>
                {previewAsset.kind === 'video'
                  ? <video src={api.getAssetFileUrl(previewAsset.projectId, previewAsset)} controls autoPlay playsInline />
                  : <img src={api.getAssetFileUrl(previewAsset.projectId, previewAsset)} alt={previewAsset.name} />}
              </Dialog.Popup>
            </Dialog.Viewport>
          </Dialog.Portal>
        )}
      </Dialog.Root>

      {/* Searchable Move / Quick-Create Folder Picker Dialog */}
      <AssetFolderMoveDialog
        open={moveDialog !== null}
        onOpenChange={(open) => {
          if (!open) setMoveDialog(null);
        }}
        assetKeys={moveDialog?.assetKeys ?? []}
        targetLabel={moveDialog?.targetLabel}
        currentFolderId={moveDialog?.currentFolderId}
        defaultParentId={scope.kind === 'folder' ? scope.folderId : null}
        onMoved={(targetFolderId) => {
          rememberRecentFolder(targetFolderId);
          setSelectedKeys((prev) =>
            prev.filter((k) => !(moveDialog?.assetKeys ?? []).includes(k)),
          );
        }}
      />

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

                  {folderModal?.mode === 'create' && (
                    <div className="otv-folder-field">
                      <span className="otv-folder-field-label">
                        {isZh ? '常用名称快填（点击填入）：' : 'Quick presets:'}
                      </span>
                      <div className="otv-folder-presets">
                        {(isZh ? STARTER_PRESET_FOLDERS.zh : STARTER_PRESET_FOLDERS.en).map((preset) => (
                          <Button
                            key={preset}
                            type="button"
                            variant="secondary"
                            size="xs"
                            onClick={() => {
                              setFolderNameInput(preset);
                              if (folderModalError) setFolderModalError('');
                            }}
                          >
                            {preset}
                          </Button>
                        ))}
                      </div>
                    </div>
                  )}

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
