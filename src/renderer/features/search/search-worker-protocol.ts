import type { TextPage } from '../../../shared/contracts';
import type { PdfSearchMatch } from './matching';

export type SearchWorkerRequest =
  | { type: 'load'; pages: readonly TextPage[] }
  | { type: 'query'; id: number; term: string };
export type SearchWorkerReply =
  | { type: 'loaded'; hasText: boolean }
  | { type: 'matches'; id: number; matches: PdfSearchMatch[] }
  | { type: 'error'; id: number | null; error: string };
