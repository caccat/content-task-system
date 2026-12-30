import { articleTextBlocks } from './articleReview.ts';

/** Count visible non-whitespace characters; a Unicode character counts once. */
export function countArticleCharacters(plainText: string): number {
  let count = 0;
  for (const character of plainText) {
    if (!/\s/u.test(character)) count++;
  }
  return count;
}

/** The first non-empty visible line is the article title in the shared editor. */
export function countArticleTitleCharacters(html: string): number {
  const firstLine = articleTextBlocks(html)[0] || '';
  return countArticleCharacters(firstLine.replace(/^#{1,6}\s+/u, ''));
}
