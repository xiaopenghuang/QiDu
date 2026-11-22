declare module 'citeproc' {
  export interface CslName { given?: string; family?: string; literal?: string }
  export interface CslItem {
    id: string; type: 'article' | 'article-journal' | 'paper-conference' | 'book' | 'chapter'; title: string;
    author?: CslName[]; issued?: { 'date-parts': number[][] }; 'container-title'?: string;
    volume?: string; issue?: string; page?: string; publisher?: string; DOI?: string; URL?: string; genre?: string;
  }
  export interface BibliographyParams { entry_ids: string[][]; bibstart: string; bibend: string }
  export interface Engine {
    setOutputFormat(format: 'text'): void;
    updateItems(ids: string[]): void;
    makeBibliography(): [BibliographyParams, string[]] | false;
  }
  const CSL: { Engine: new (sys: { retrieveLocale(language: string): string; retrieveItem(id: string): CslItem }, style: string, language?: string, forceLanguage?: boolean) => Engine };
  export default CSL;
}
