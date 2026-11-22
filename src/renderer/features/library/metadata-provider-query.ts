import type { PaperPatch } from '../../../shared/contracts';
import { formalPaperTitle } from './metadata-editor';

export interface MetadataProviderQuery { doi: string; title: string }
/** Only canonical bibliographic fields are eligible; a personal label is not a query. */
export function initialProviderQuery(current: PaperPatch): MetadataProviderQuery {
  return { doi: current.doi ?? '', title: formalPaperTitle(current) };
}
export function providerQueryDirty(query: MetadataProviderQuery, baseline: MetadataProviderQuery): boolean {
  return query.doi !== baseline.doi || query.title !== baseline.title;
}
