import type { AcademicEngine } from './contracts';

export interface EmbeddedBrowserBounds { x: number; y: number; width: number; height: number }
export interface EmbeddedBrowserDownload {
  id: string; filename: string;
  state: 'downloading' | 'completed' | 'cancelled' | 'error' | 'imported';
  receivedBytes: number; totalBytes: number; error?: string;
}
export interface EmbeddedBrowserState {
  open: boolean; engine: AcademicEngine | null; url: string; title: string;
  loading: boolean; canGoBack: boolean; canGoForward: boolean;
  error: string | null; downloads: EmbeddedBrowserDownload[];
}
