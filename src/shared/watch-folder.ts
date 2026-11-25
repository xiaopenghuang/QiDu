export interface WatchFolderSettings {
  enabled: boolean;
  folderPath: string;
  collectionId: string | null;
  autoImportedCount: number;
  lastImportedAt: string | null;
  lastError: string | null;
}

export interface WatchFolderPatch {
  enabled?: boolean;
  folderPath?: string;
  collectionId?: string | null;
}

export interface WatchFolderEvent {
  imported: number;
  duplicates: number;
  errors: string[];
  folderPath: string;
}
