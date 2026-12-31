import * as React from 'react';
import {
  Archive,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  Folder as FolderIcon,
  FolderPlus,
  Link2,
  MoveRight,
  Pencil,
  Scissors,
  Trash2,
  UploadCloud,
} from 'lucide-react';

import type { MediaAssetDto, MediaFolderDto } from '../../application/context';
import { toAssetItem, toFolderItem, type MediaItem } from './media-explorer';

/**
 * Central item-action definitions for the media explorer. The desktop
 * context menu, the details-inspector button list, the selection toolbar
 * and the touch action sheet all render THESE definitions — one place
 * decides which actions exist for a file/folder and which permission
 * gates each. The picker imports none of this: selection surfaces expose
 * no management actions.
 *
 * Permissions are the granular keys (server re-checks each action). The
 * legacy `media.edit` umbrella satisfies every one of them through the
 * catalogue's dependency closure, so existing roles keep their menus.
 */

export type MenuAction =
  | { key: string; label: string; icon: React.ReactNode; danger?: boolean; onClick: () => void }
  | { key: 'download'; label: string; icon: React.ReactNode; href: string; downloadName: string };

export type MediaClipboard = { mode: 'cut' | 'copy'; typedIds: string[] } | null;

export type MediaItemActionDeps = {
  canRename: boolean;
  canMove: boolean;
  canCopy: boolean;
  canManageFolders: boolean;
  canManageMetadata: boolean;
  canDelete: boolean;
  canWrite?: boolean;
  /** ZIP archive support enabled in settings (server-enforced again). */
  zipExtractionEnabled?: boolean;
  /** Folder currently being browsed (for folder-target paste labelling). */
  currentFolderId?: string | null;
  clipboard: MediaClipboard;
  onPreview: (asset: MediaAssetDto) => void;
  onOpenFolder: (folder: MediaFolderDto) => void;
  onRename: (item: MediaItem) => void;
  onMoveTo: (item: MediaItem) => void;
  onCopyTo: (item: MediaItem) => void;
  onCutItems: (typedIds: string[]) => void;
  onCopyItems: (typedIds: string[]) => void;
  onPaste: () => void;
  onCopyUrl: (asset: MediaAssetDto) => void;
  onTrashAsset: (asset: MediaAssetDto) => void;
  onTrashFolder: (folder: MediaFolderDto) => void;
  /** ZIP archives: extract this .zip asset into a folder. */
  onExtractArchive?: (asset: MediaAssetDto) => void;
  /** Optional folder-background actions (tree / folder context menus). */
  onUploadIntoFolder?: (folder: MediaFolderDto) => void;
  onNewSubfolder?: (folder: MediaFolderDto) => void;
  onPasteIntoFolder?: (folderId: string | null) => void;
};

function editActions(item: MediaItem, deps: MediaItemActionDeps): MenuAction[] {
  const canRename = deps.canRename;
  const canMove = deps.canMove;
  const canCopy = deps.canCopy;
  return [
    ...(canRename ? [{ key: 'rename', label: 'Rename', icon: <Pencil className="size-4" />, onClick: () => deps.onRename(item) } as MenuAction] : []),
    ...(canMove ? [{ key: 'cut', label: 'Cut', icon: <Scissors className="size-4" />, onClick: () => deps.onCutItems([item.typedId]) } as MenuAction] : []),
    ...(canCopy ? [{ key: 'copy', label: 'Copy', icon: <Copy className="size-4" />, onClick: () => deps.onCopyItems([item.typedId]) } as MenuAction] : []),
    ...(deps.clipboard && deps.canMove
      ? [{ key: 'paste', label: 'Paste', icon: <ClipboardPaste className="size-4" />, onClick: deps.onPaste } as MenuAction]
      : []),
    ...(canMove ? [{ key: 'move', label: 'Move to folder…', icon: <MoveRight className="size-4" />, onClick: () => deps.onMoveTo(item) } as MenuAction] : []),
    ...(canCopy ? [{ key: 'copy-to', label: 'Copy to folder…', icon: <Copy className="size-4" />, onClick: () => deps.onCopyTo(item) } as MenuAction] : []),
  ];
}

export function buildAssetMenuActions(asset: MediaAssetDto, deps: MediaItemActionDeps): MenuAction[] {
  const item = toAssetItem(asset);
  const isZip = asset.mimeType === 'application/zip' && Boolean(deps.zipExtractionEnabled) && Boolean(deps.canWrite);
  return [
    { key: 'preview', label: 'Preview', icon: <Eye className="size-4" />, onClick: () => deps.onPreview(asset) },
    ...editActions(item, deps),
    ...(isZip && deps.onExtractArchive
      ? [{ key: 'extract', label: 'Extract archive…', icon: <Archive className="size-4" />, onClick: () => deps.onExtractArchive?.(asset) } as MenuAction]
      : []),
    { key: 'copy-url', label: 'Copy URL', icon: <Link2 className="size-4" />, onClick: () => deps.onCopyUrl(asset) },
    { key: 'download', label: 'Download', icon: <Download className="size-4" />, href: asset.url, downloadName: asset.filename },
    ...(deps.canDelete
      ? [
          {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2 className="size-4" />,
            danger: true,
            onClick: () => deps.onTrashAsset(asset),
          } as MenuAction,
        ]
      : []),
  ];
}

export function buildFolderMenuActions(folder: MediaFolderDto, deps: MediaItemActionDeps): MenuAction[] {
  const item = toFolderItem(folder);
  const folderExtras: MenuAction[] = [];
  if (deps.canWrite && deps.onUploadIntoFolder) {
    folderExtras.push({ key: 'upload-into', label: `Upload into “${folder.name}”`, icon: <UploadCloud className="size-4" />, onClick: () => deps.onUploadIntoFolder?.(folder) });
  }
  if (deps.canManageFolders && deps.onNewSubfolder) {
    folderExtras.push({ key: 'new-subfolder', label: 'New subfolder', icon: <FolderPlus className="size-4" />, onClick: () => deps.onNewSubfolder?.(folder) });
  }
  if (deps.canMove && deps.clipboard && deps.onPasteIntoFolder && deps.currentFolderId !== folder.id) {
    folderExtras.push({ key: 'paste-into', label: `Paste into “${folder.name}”`, icon: <ClipboardPaste className="size-4" />, onClick: () => deps.onPasteIntoFolder?.(folder.id) });
  }
  return [
    { key: 'open', label: 'Open', icon: <FolderIcon className="size-4" />, onClick: () => deps.onOpenFolder(folder) },
    ...editActions(item, deps),
    ...folderExtras,
    ...(deps.canDelete
      ? [
          {
            key: 'delete',
            label: 'Delete',
            icon: <Trash2 className="size-4" />,
            danger: true,
            onClick: () => deps.onTrashFolder(folder),
          } as MenuAction,
        ]
      : []),
  ];
}

export function buildItemMenuActions(item: MediaItem, deps: MediaItemActionDeps): MenuAction[] {
  return item.kind === 'asset' ? buildAssetMenuActions(item.asset, deps) : buildFolderMenuActions(item.folder, deps);
}
