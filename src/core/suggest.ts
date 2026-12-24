/**
 * Thresholds copied from commander's own `suggestSimilar`.
 *
 * Commander suggests replacements for unknown commands and options; these suggest replacements for
 * unknown *values*, which commander never sees. Sharing the thresholds keeps a near-miss reading
 * the same wherever in the CLI it was typed.
 */
const MAX_DISTANCE = 3;
const MIN_SIMILARITY = 0.4;

/**
 * Optimal string alignment distance: edits, plus transposition of two adjacent characters.
 *
 * Transposition matters because it is the typo a keyboard actually produces — without it,
 * "cluade" is two edits from "claude" and ranks no better than a genuinely different word.
 */
const distance = (a: string, b: string): number => {
  const width = b.length + 1;
  const grid = new Array<number>((a.length + 1) * width).fill(0);
  // Every cell is written before it is read, so the fallback below is unreachable; it exists only
  // because an array read is typed as possibly-absent.
  const at = (row: number, column: number): number => grid[row * width + column] ?? 0;
  const put = (row: number, column: number, value: number): void => {
    grid[row * width + column] = value;
  };

  for (let row = 0; row <= a.length; row += 1) {
    put(row, 0, row);
  }
  for (let column = 0; column <= b.length; column += 1) {
    put(0, column, column);
  }

  for (let row = 1; row <= a.length; row += 1) {
    for (let column = 1; column <= b.length; column += 1) {
      const substitution = a[row - 1] === b[column - 1] ? 0 : 1;
      let best = Math.min(
        at(row - 1, column) + 1,
        at(row, column - 1) + 1,
        at(row - 1, column - 1) + substitution,
      );
      if (row > 1 && column > 1 && a[row - 1] === b[column - 2] && a[row - 2] === b[column - 1]) {
        best = Math.min(best, at(row - 2, column - 2) + 1);
      }
      put(row, column, best);
    }
  }

  return at(a.length, b.length);
};

/**
 * The candidates closest to `input`, or none when nothing is close enough to be worth offering.
 *
 * Judging distance against length as well as against a fixed budget is what stops three short
 * unrelated words from all looking like plausible corrections of each other.
 */
export const nearestMatches = (input: string, candidates: ReadonlyArray<string>): Array<string> => {
  const folded = input.toLowerCase();
  const scored = candidates
    .map((candidate) => {
      const foldedCandidate = candidate.toLowerCase();
      // Length is measured on the same folded strings the distance was, since a fold can change
      // it — otherwise the ratio below compares two different scales.
      return {
        candidate,
        distance: distance(folded, foldedCandidate),
        length: Math.max(folded.length, foldedCandidate.length),
      };
    })
    .filter(
      (scored) =>
        scored.distance <= MAX_DISTANCE && 1 - scored.distance / scored.length > MIN_SIMILARITY,
    );

  if (scored.length === 0) {
    return [];
  }

  const nearest = Math.min(...scored.map((each) => each.distance));
  return scored.filter((each) => each.distance === nearest).map((each) => each.candidate);
};
