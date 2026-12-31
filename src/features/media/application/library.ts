import 'server-only';

import type { MediaAsset, MediaFolder, Prisma } from '@prisma/client';

import { prisma } from '@/lib/db';
import { DomainError, NotFoundError } from '@/lib/errors';
import { mediaUrlForKey } from '../domain/keys';
import { publicMediaUrlForAsset } from '../domain/public-url';
import type { MediaAssetDto, MediaContext, MediaFolderDto } from './context';
import { isFolderTrashed } from './folders';
import { labelReferences, type MediaReferenceLabel } from './references';

export type MediaKindFilter = 'all' | 'images' | 'documents' | 'media';

export function kindWhere(kind: MediaKindFilter): Prisma.MediaAssetWhereInput {
  if (kind === 'images') return { mimeType: { startsWith: 'image/' } };
  if (kind === 'media') return { OR: [{ mimeType: { startsWith: 'video/' } }, { mimeType: { startsWith: 'audio/' } }] };
  if (kind === 'documents') {
    return {
      mimeType: { in: ['application/pdf', 'text/plain', 'text/markdown', 'text/csv', 'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/zip'] },
    };
  }
  return {};
}

async function referenceCounts(assetIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (assetIds.length === 0) return map;
  const grouped = await prisma.mediaReference.groupBy({
    by: ['assetId'],
    where: { assetId: { in: assetIds } },
    _count: { assetId: true },
  });
  for (const row of grouped) map.set(row.assetId, row._count.assetId);
  return map;
}

export function toAssetDto(asset: MediaAsset, referenceCount: number, context: MediaContext): MediaAssetDto {
  return {
    id: asset.id,
    folderId: asset.folderId,
    filename: asset.filename,
    originalFilename: asset.originalFilename,
    storageKey: asset.storageKey,
    extension: asset.extension,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    altText: asset.altText,
    url: mediaUrlForKey(asset.storageKey, context.urlConfig),
    visibility: asset.visibility,
    publicUrl:
      asset.visibility === 'PUBLIC' && context.publicUrl.enabled && !asset.deletedAt
        ? publicMediaUrlForAsset(asset.id, context.publicUrl.config)
        : null,
    referenceCount,
    deletedAt: asset.deletedAt?.toISOString() ?? null,
    createdAt: asset.createdAt.toISOString(),
    updatedAt: asset.updatedAt.toISOString(),
  };
}

export function toFolderDto(folder: MediaFolder): MediaFolderDto {
  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    path: folder.path,
    deletedAt: folder.deletedAt?.toISOString() ?? null,
    createdAt: folder.createdAt.toISOString(),
    updatedAt: folder.updatedAt.toISOString(),
  };
}

async function visibleFolderOrThrow(folderId: string | null): Promise<MediaFolder | null> {
  if (!folderId) return null;
  const folder = await prisma.mediaFolder.findUnique({ where: { id: folderId } });
  if (!folder) throw new NotFoundError('Media folder');
  const trashed = await isFolderTrashed(prisma as never, folder);
  if (trashed) throw new DomainError('That folder is in the recycle bin.', 'MEDIA_FOLDER_TRASHED');
  return folder;
}

export type FolderListing = {
  folder: MediaFolderDto | null;
  breadcrumbs: Array<{ id: string | null; name: string }>;
  folders: MediaFolderDto[];
  assets: MediaAssetDto[];
};

/** Direct children of a folder (the file-browser grid). */
export async function listMediaFolder(
  context: MediaContext,
  folderId: string | null,
  options: { kind?: MediaKindFilter; sort?: 'name' | 'size' | 'date' | 'type'; sortDir?: 'asc' | 'desc' } = {},
): Promise<FolderListing> {
  const folder = await visibleFolderOrThrow(folderId);
  const breadcrumbs: Array<{ id: string | null; name: string }> = [{ id: null, name: 'All files' }];
  if (folder) {
    const chain: MediaFolder[] = [folder];
    let current: MediaFolder | null = folder;
    while (current?.parentId) {
      const parent: MediaFolder | null = await prisma.mediaFolder.findUnique({ where: { id: current.parentId } });
      if (!parent) break;
      chain.unshift(parent);
      current = parent;
    }
    for (const row of chain) breadcrumbs.push({ id: row.id, name: row.name });
  }
  const folders = await prisma.mediaFolder.findMany({
    where: { parentId: folderId, deletedAt: null },
    orderBy: { name: 'asc' },
  });
  const sort = options.sort ?? 'name';
  const dir = (legacyDefault: 'asc' | 'desc'): 'asc' | 'desc' => options.sortDir ?? legacyDefault;
  const assets = await prisma.mediaAsset.findMany({
    where: { folderId, deletedAt: null, ...kindWhere(options.kind ?? 'all') },
    orderBy:
      sort === 'size' ? [{ sizeBytes: dir('desc') }, { filename: dir('asc') }]
      : sort === 'date' ? [{ createdAt: dir('desc') }]
      : sort === 'type' ? [{ mimeType: dir('asc') }, { filename: dir('asc') }]
      : [{ filename: dir('asc') }],
    take: 500,
  });
  const counts = await referenceCounts(assets.map((a) => a.id));
  return {
    folder: folder ? toFolderDto(folder) : null,
    breadcrumbs,
    folders: folders.map(toFolderDto),
    assets: assets.map((a) => toAssetDto(a, counts.get(a.id) ?? 0, context)),
  };
}

/** Every live folder, for the tree navigation. */
export async function listMediaFolderTree(context: MediaContext): Promise<MediaFolderDto[]> {
  void context;
  const folders = await prisma.mediaFolder.findMany({ orderBy: [{ path: 'asc' }] });
  const byId = new Map(folders.map((f) => [f.id, f]));
  const chainTrashed = (folder: MediaFolder): boolean => {
    let current: MediaFolder | undefined = folder;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      if (current.deletedAt) return true;
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return false;
  };
  return folders.filter((f) => !chainTrashed(f)).map(toFolderDto);
}

/**
 * Loads the folder table once and returns a predicate: true when the
 * folder (or any ancestor) is live. Assets under a trashed ancestor are
 * not openable from library-wide surfaces (search, recent).
 */
async function liveFolderPredicate(): Promise<(folderId: string | null) => boolean> {
  const allFolders = await prisma.mediaFolder.findMany({ select: { id: true, parentId: true, deletedAt: true } });
  const byId = new Map(allFolders.map((f) => [f.id, f]));
  return (folderId) => {
    if (!folderId) return true;
    let current = byId.get(folderId);
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      if (current.deletedAt) return false;
      seen.add(current.id);
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    return true;
  };
}

/**
 * Recently uploaded/modified files across the whole library (the
 * manager's "Recent" shortcut). Newest first by `updatedAt`; trashed
 * chains are excluded exactly like search results.
 */
export async function listRecentMedia(
  context: MediaContext,
  kind: MediaKindFilter = 'all',
  limit = 60,
): Promise<{ folders: MediaFolderDto[]; assets: MediaAssetDto[] }> {
  const assets = await prisma.mediaAsset.findMany({
    where: { deletedAt: null, ...kindWhere(kind) },
    orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    take: limit,
  });
  const counts = await referenceCounts(assets.map((a) => a.id));
  const isLive = await liveFolderPredicate();
  const visible = assets
    .filter((a) => isLive(a.folderId))
    .map((a) => toAssetDto(a, counts.get(a.id) ?? 0, context));
  return { folders: [], assets: visible };
}

export async function searchMedia(
  context: MediaContext,
  query: string,
  kind: MediaKindFilter = 'all',
): Promise<{ folders: MediaFolderDto[]; assets: MediaAssetDto[] }> {
  const term = query.trim();
  if (!term) return { folders: [], assets: [] };
  const folders = await prisma.mediaFolder.findMany({
    where: { deletedAt: null, name: { contains: term, mode: 'insensitive' } },
    orderBy: { path: 'asc' },
    take: 50,
  });
  const assets = await prisma.mediaAsset.findMany({
    where: { deletedAt: null, filename: { contains: term, mode: 'insensitive' }, ...kindWhere(kind) },
    orderBy: { filename: 'asc' },
    take: 200,
  });
  // A live row under a trashed ancestor is not openable from search results;
  // filter the whole chain in one pass over the folder table.
  const isLive = await liveFolderPredicate();
  const counts = await referenceCounts(assets.map((a) => a.id));
  return {
    folders: folders.filter((f) => isLive(f.id)).map(toFolderDto),
    assets: assets.filter((a) => isLive(a.folderId)).map((a) => toAssetDto(a, counts.get(a.id) ?? 0, context)),
  };
}

export type MediaAssetDetail = {
  asset: MediaAssetDto;
  references: MediaReferenceLabel[];
  folderPath: string;
};

/** Full detail for the inspector panel, including the reference list. */
export async function getMediaAssetDetail(context: MediaContext, assetId: string): Promise<MediaAssetDetail> {
  const asset = await prisma.mediaAsset.findUnique({ where: { id: assetId } });
  if (!asset) throw new NotFoundError('Media file');
  const refs = await prisma.mediaReference.findMany({ where: { assetId }, orderBy: { createdAt: 'asc' } });
  const labels = await labelReferences(refs);
  const folder = asset.folderId ? await prisma.mediaFolder.findUnique({ where: { id: asset.folderId } }) : null;
  return {
    asset: toAssetDto(asset, refs.length, context),
    references: labels,
    folderPath: folder?.path ?? '',
  };
}

export type RecycleBinEntry = {
  kind: 'asset' | 'folder';
  id: string;
  name: string;
  originalPath: string;
  deletedAt: string;
  sizeBytes: number | null;
  referenceCount: number;
};

/**
 * Recycle-bin contents: individually trashed assets and trashed folders.
 * Assets that sit inside a trashed folder are represented by that folder's
 * entry only — listing them again as standalone entries would duplicate
 * them and offer a restore that secretly resurrects the whole folder.
 */
export async function listRecycleBin(
  context: MediaContext,
  options: { limit?: number; before?: string } = {},
): Promise<{ entries: RecycleBinEntry[]; nextBefore: string | null }> {
  void context;
  // Cursor pagination: `before` is the deletedAt timestamp of the LAST
  // entry of the previous page, so deep bins load in bounded pages
  // instead of a single 500-row cap.
  const limit = Math.min(Math.max(options.limit ?? 100, 10), 200);
  const before = options.before ? new Date(options.before) : null;
  const pageWhere = before && !Number.isNaN(before.getTime()) ? { deletedAt: { not: null, lt: before } } : { deletedAt: { not: null } };
  const [assets, folders] = await Promise.all([
    prisma.mediaAsset.findMany({ where: pageWhere, orderBy: { deletedAt: 'desc' }, take: limit }),
    prisma.mediaFolder.findMany({ where: pageWhere, orderBy: { deletedAt: 'desc' }, take: limit }),
  ]);
  const hasMore = assets.length === limit || folders.length === limit;
  const nextBefore = hasMore
    ? [...assets.map((a) => a.deletedAt!.toISOString()), ...folders.map((f) => f.deletedAt!.toISOString())]
        .sort((a, b) => b.localeCompare(a))
        .slice(-1)[0] ?? null
    : null;
  // Shallowest trashed folder first: a contained asset belongs to the
  // topmost trashed ancestor so sizes/references are never double-counted
  // when nested folders were trashed independently.
  const trashedByPathLength = [...folders].sort((a, b) => a.path.length - b.path.length);
  const insideTrashedFolder = (storageKey: string): boolean =>
    trashedByPathLength.some((f) => storageKey.startsWith(`${f.path}/`));

  const contained = trashedByPathLength.length > 0
    ? await prisma.mediaAsset.findMany({
        where: { OR: trashedByPathLength.map((f) => ({ storageKey: { startsWith: `${f.path}/` } })) },
        select: { id: true, storageKey: true, sizeBytes: true },
      })
    : [];
  const containedCounts = await referenceCounts(contained.map((a) => a.id));
  const folderRollup = new Map<string, { sizeBytes: number; referenceCount: number }>();
  for (const asset of contained) {
    const owner = trashedByPathLength.find((f) => asset.storageKey.startsWith(`${f.path}/`));
    if (!owner) continue;
    const rollup = folderRollup.get(owner.id) ?? { sizeBytes: 0, referenceCount: 0 };
    rollup.sizeBytes += asset.sizeBytes;
    rollup.referenceCount += containedCounts.get(asset.id) ?? 0;
    folderRollup.set(owner.id, rollup);
  }

  const entries: RecycleBinEntry[] = folders.map((folder) => ({
    kind: 'folder' as const,
    id: folder.id,
    name: folder.name,
    originalPath: folder.path,
    deletedAt: folder.deletedAt!.toISOString(),
    sizeBytes: folderRollup.get(folder.id)?.sizeBytes ?? 0,
    referenceCount: folderRollup.get(folder.id)?.referenceCount ?? 0,
  }));
  const counts = await referenceCounts(assets.map((a) => a.id));
  for (const asset of assets) {
    if (insideTrashedFolder(asset.storageKey)) continue;
    entries.push({
      kind: 'asset',
      id: asset.id,
      name: asset.filename,
      originalPath: asset.storageKey,
      deletedAt: asset.deletedAt!.toISOString(),
      sizeBytes: asset.sizeBytes,
      referenceCount: counts.get(asset.id) ?? 0,
    });
  }
  return { entries: entries.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)), nextBefore };
}
