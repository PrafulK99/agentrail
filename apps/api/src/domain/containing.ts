/** A LIKE pattern that matches the text anywhere. `%` and `_` stay literal. */
export function containing(text: string): string {
  return `%${text.replace(/[\\%_]/gu, (character) => `\\${character}`)}%`;
}
