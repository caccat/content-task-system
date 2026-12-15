/** Count visible non-whitespace characters; a Unicode character counts once. */
export function countArticleCharacters(plainText: string): number {
  let count = 0;
  for (const character of plainText) {
    if (!/\s/u.test(character)) count++;
  }
  return count;
}
