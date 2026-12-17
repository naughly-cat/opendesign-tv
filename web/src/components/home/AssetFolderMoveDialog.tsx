import { use, useEffect, useMemo, useState } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import {
  buildAssetFolderTree,
  flattenAssetFolderTree,
  makeAssetFolderKey,
  type AssetFolderNode,
} from '@shared/asset-folders';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloseLine from 'open-design-ui/icons/close-line';
import RiFolderAddLine from 'open-design-ui/icons/folder-add-line';
import RiFolderLine from 'open-design-ui/icons/folder-line';
import RiInboxLine from 'open-design-ui/icons/inbox-line';
import RiSearchLine from 'open-design-ui/icons/search-line';
import { Button } from 'open-design-ui/button';
import { IconButton } from 'open-design-ui/icon-button';
import { PortalContainer } from '../../productRoot';
import { useAppStore } from '../../store/useAppStore';

export interface AssetFolderMoveDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assetKeys: string[];
  targetLabel?: string;
  currentFolderId?: string | null;
  defaultParentId?: string | null;
  onMoved?: (targetFolderId: string | null) => void;
}

export function AssetFolderMoveDialog({
  open,
  onOpenChange,
  assetKeys,
  targetLabel,
  currentFolderId,
  defaultParentId = null,
  onMoved,
}: AssetFolderMoveDialogProps) {
  const portal = use(PortalContainer);
  const locale = useAppStore((s) => s.locale);
  const isZh = locale === 'zh-CN';
  const allAssets = useAppStore((s) => s.allAssets);
  const assetFolders = useAppStore((s) => s.assetFolders);
  const assetFolderAssignments = useAppStore((s) => s.assetFolderAssignments);
  const createAssetFolder = useAppStore((s) => s.createAssetFolder);
  const assignAssetsToFolder = useAppStore((s) => s.assignAssetsToFolder);
  const pushToast = useAppStore((s) => s.pushToast);

  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    if (open) {
      setSearch('');
      setErrorMsg('');
      setBusy(false);
    }
  }, [open]);

  const folderTree = useMemo(() => buildAssetFolderTree(assetFolders), [assetFolders]);
  const flatFolders = useMemo(() => flattenAssetFolderTree(folderTree), [folderTree]);
  const folderById = useMemo(
    () => new Map(assetFolders.map((f) => [f.id, f])),
    [assetFolders],
  );

  // Recursive count per folder for context
  const folderCounts = useMemo(() => {
    const direct = new Map<string, number>();
    for (const a of allAssets) {
      const fid = assetFolderAssignments[makeAssetFolderKey(a.projectId, a.relativePath)];
      if (fid && folderById.has(fid)) {
        direct.set(fid, (direct.get(fid) ?? 0) + 1);
      }
    }
    const totals = new Map<string, number>();
    const sumNode = (node: AssetFolderNode): number => {
      let total = direct.get(node.folder.id) ?? 0;
      for (const child of node.children) total += sumNode(child);
      totals.set(node.folder.id, total);
      return total;
    };
    for (const root of folderTree) sumNode(root);
    return totals;
  }, [allAssets, assetFolderAssignments, folderById, folderTree]);

  const trimmed = search.trim();
  const matchingFolders = useMemo(() => {
    if (!trimmed) return flatFolders;
    const q = trimmed.toLowerCase();
    return flatFolders.filter(({ folder }) => folder.name.toLowerCase().includes(q));
  }, [flatFolders, trimmed]);

  const exactMatchExists = useMemo(() => {
    if (!trimmed) return true;
    const lower = trimmed.toLowerCase();
    return assetFolders.some((f) => f.name.toLowerCase() === lower);
  }, [assetFolders, trimmed]);

  const canUnfile = useMemo(() => {
    if (currentFolderId) return true;
    return assetKeys.some((k) => Boolean(assetFolderAssignments[k]));
  }, [currentFolderId, assetKeys, assetFolderAssignments]);

  const moveToFolder = async (folderId: string | null) => {
    if (busy || assetKeys.length === 0) return;
    setBusy(true);
    setErrorMsg('');
    try {
      await assignAssetsToFolder(assetKeys, folderId);
      const folderName = folderId ? folderById.get(folderId)?.name : null;
      pushToast(
        folderId
          ? isZh
            ? `已将 ${assetKeys.length} 项资产归类到「${folderName ?? '文件夹'}」`
            : `Filed ${assetKeys.length} asset(s) to "${folderName ?? 'folder'}"`
          : isZh
            ? `已将 ${assetKeys.length} 项资产移至未归类`
            : `Moved ${assetKeys.length} asset(s) to Unfiled`,
        'success',
      );
      onMoved?.(folderId);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : isZh ? '移动失败' : 'Move failed');
    } finally {
      setBusy(false);
    }
  };

  const quickCreateAndMove = async () => {
    if (busy || !trimmed || assetKeys.length === 0) return;
    setBusy(true);
    setErrorMsg('');
    try {
      const created = await createAssetFolder({ name: trimmed, parentId: defaultParentId });
      await assignAssetsToFolder(assetKeys, created.id);
      pushToast(
        isZh
          ? `已新建「${created.name}」并移入 ${assetKeys.length} 项资产`
          : `Created "${created.name}" and filed ${assetKeys.length} asset(s)`,
        'success',
      );
      onMoved?.(created.id);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : isZh ? '创建失败' : 'Create failed');
    } finally {
      setBusy(false);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (trimmed && !exactMatchExists && matchingFolders.length === 0) {
      void quickCreateAndMove();
    } else if (trimmed && matchingFolders.length === 1) {
      void moveToFolder(matchingFolders[0].folder.id);
    } else if (trimmed && !exactMatchExists) {
      void quickCreateAndMove();
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal container={portal}>
        <Dialog.Viewport className="otv-modal-backdrop">
          <Dialog.Popup className="otv-modal otv-modal-sm" style={{ maxWidth: 440 }} data-testid="asset-move-dialog">
            <div className="otv-modal-header">
              <Dialog.Title className="otv-modal-title">
                {targetLabel
                  ? isZh ? `归类 · ${targetLabel}` : `Move · ${targetLabel}`
                  : isZh
                    ? `归类 ${assetKeys.length} 项资产到文件夹`
                    : `Move ${assetKeys.length} asset(s) to folder`}
              </Dialog.Title>
              <Dialog.Close
                render={
                  <IconButton
                    variant="ghost"
                    size="sm"
                    aria-label={isZh ? '关闭' : 'Close'}
                    icon={<RiCloseLine size={16} />}
                  />
                }
              />
            </div>

            <div className="otv-modal-body" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-10)' }}>
              <div className="otv-search-wrap" style={{ width: '100%' }}>
                <RiSearchLine size={14} className="otv-subtle" aria-hidden="true" />
                <input
                  type="text"
                  data-testid="asset-move-search-input"
                  placeholder={
                    isZh
                      ? '搜索文件夹，或输入新名称按回车直接新建并归类...'
                      : 'Filter folders, or type new name + Enter to create...'
                  }
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    if (errorMsg) setErrorMsg('');
                  }}
                  onKeyDown={handleInputKeyDown}
                  autoFocus
                  maxLength={80}
                />
              </div>

              {trimmed && !exactMatchExists && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  data-testid="asset-move-quick-create"
                  icon={<RiFolderAddLine size={14} aria-hidden="true" />}
                  onClick={() => void quickCreateAndMove()}
                  style={{ justifyContent: 'flex-start' }}
                >
                  <span>
                    {isZh ? `新建「${trimmed}」并立即移入` : `Create "${trimmed}" & move here`}
                  </span>
                </Button>
              )}

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--od-space-4)',
                  maxHeight: '280px',
                  overflowY: 'auto',
                }}
              >
                {matchingFolders.length === 0 ? (
                  <div
                    className="otv-muted"
                    style={{
                      padding: 'var(--od-space-16) var(--od-space-10)',
                      textAlign: 'center',
                      fontSize: 'var(--od-text-xs)',
                    }}
                  >
                    {trimmed
                      ? isZh
                        ? '没有匹配的文件夹，点击上方按钮或按回车即可新建并移入'
                        : 'No matching folder — press Enter above to create it right away'
                      : isZh
                        ? '暂无文件夹，直接在上方输入名称按回车即可新建并移入'
                        : 'No folders yet — type a folder name above and press Enter'}
                  </div>
                ) : (
                  matchingFolders.map(({ folder, depth }) => {
                    const isCurrent = currentFolderId === folder.id;
                    const count = folderCounts.get(folder.id) ?? 0;
                    return (
                      <Button
                        key={folder.id}
                        type="button"
                        variant="plain"
                        disabled={busy}
                        data-testid={`asset-move-option-${folder.id}`}
                        onClick={() => void moveToFolder(folder.id)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 'var(--od-space-8)',
                          width: '100%',
                          padding: `var(--od-space-8) var(--od-space-10) var(--od-space-8) calc(var(--od-space-10) + ${depth * 14}px)`,
                          borderRadius: 'var(--od-radius-md)',
                          background: isCurrent ? 'var(--otv-nav-selected)' : 'var(--otv-inset)',
                          color: 'var(--otv-text-1)',
                          fontWeight: isCurrent ? 600 : 400,
                        }}
                      >
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 'var(--od-space-6)',
                            minWidth: 0,
                          }}
                        >
                          <RiFolderLine size={14} aria-hidden="true" />
                          <span
                            style={{
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {folder.name}
                          </span>
                        </span>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 'var(--od-space-6)',
                            fontSize: 'var(--od-text-xs)',
                            color: 'var(--otv-text-3)',
                            flexShrink: 0,
                          }}
                        >
                          <span>{count}</span>
                          {isCurrent && <RiCheckLine size={14} aria-hidden="true" />}
                        </span>
                      </Button>
                    );
                  })
                )}
              </div>

              {errorMsg && (
                <div style={{ fontSize: 'var(--od-text-xs)', color: 'var(--od-danger)' }}>{errorMsg}</div>
              )}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: canUnfile ? 'space-between' : 'flex-end',
                gap: 'var(--od-space-8)',
                padding: '0 var(--od-space-16) var(--od-space-16)',
              }}
            >
              {canUnfile && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  data-testid="asset-move-unfile-btn"
                  icon={<RiInboxLine size={14} aria-hidden="true" />}
                  onClick={() => void moveToFolder(null)}
                >
                  <span>{isZh ? '移至未归类' : 'Move to Unfiled'}</span>
                </Button>
              )}
              <Button type="button" variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
                {isZh ? '取消' : 'Cancel'}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
