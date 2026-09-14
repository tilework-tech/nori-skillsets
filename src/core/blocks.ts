/**
 * Delimited regions inside files nori-skillsets shares with the user.
 *
 * `CLAUDE.md`, `AGENTS.md` and `.gitignore` all pre-exist and belong to the user; nori-skillsets writes one
 * block per layer into them and must leave every other byte alone. Spec §6.2 wants ordered
 * concatenation with earlier layers first, and §6.3 wants sentinels rather than ownership.
 *
 * Nothing here touches the filesystem. Text goes in and text comes out, so the whole of the
 * marker logic is testable without a temp directory.
 */

/** How a comment is written in the file being edited. Markdown hides one; `.gitignore` does not. */
export type BlockStyle = "html" | "hash";

export type ManagedBlock = { name: string; body: string };

export type BlockFailureCode = "BLOCK_MALFORMED" | "BLOCK_INTERLEAVED" | "BLOCK_BODY_HAS_SENTINEL";

export type ParseBlocksResult =
  | { ok: true; blocks: Array<ManagedBlock> }
  | { ok: false; code: BlockFailureCode; message: string };

export type SpliceBlocksResult =
  { ok: true; text: string } | { ok: false; code: BlockFailureCode; message: string };

/**
 * The layer name appears in *both* sentinels.
 *
 * Every tool that names only the opening marker carries the same latent bug: with a shared closing
 * marker, rewriting one block spans to the next block's close and deletes it outright
 * (ansible/ansible#47192). HTML comments are the markdown form because Claude Code strips
 * block-level HTML comments before injecting an instruction file, so the sentinels cost no context
 * — the v1 client's `#` form rendered as a level-one heading instead.
 */
const sentinel = (style: BlockStyle, edge: "BEGIN" | "END", name: string): string =>
  style === "html"
    ? `<!-- ${edge} NORI MANAGED BLOCK: ${name} -->`
    : `# ${edge} NORI MANAGED BLOCK: ${name}`;

/** Anchored at column zero and covering the whole line; see {@link scanFences} for why that matters. */
const SENTINEL_PATTERNS: Record<BlockStyle, RegExp> = {
  html: /^<!-- (BEGIN|END) NORI MANAGED BLOCK: (\S+) -->$/,
  hash: /^# (BEGIN|END) NORI MANAGED BLOCK: (\S+)$/,
};

/**
 * A line and the ending it carried, so that lines copied through keep their own bytes.
 *
 * Rejoining a whole file with one separator would rewrite line endings the user never touched,
 * which is a change outside the sentinels.
 */
type Line = { text: string; eol: string };

const toLines = (text: string): Array<Line> => {
  const lines: Array<Line> = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] !== "\n") {
      continue;
    }
    const carriageReturn = index > start && text[index - 1] === "\r";
    lines.push({
      text: text.slice(start, carriageReturn ? index - 1 : index),
      eol: carriageReturn ? "\r\n" : "\n",
    });
    start = index + 1;
  }
  if (start < text.length) {
    lines.push({ text: text.slice(start), eol: "" });
  }
  return lines;
};

const renderLines = (lines: ReadonlyArray<Line>): string =>
  lines.map((line) => line.text + line.eol).join("");

/**
 * The ending a newly written line should use, taken from the ending the file already prefers.
 *
 * Splitting on `/\r?\n/` and rejoining on `\n` is what makes a CRLF file gain a duplicate block on
 * every run, because the markers written last time no longer match. doctoc's rule — detect the
 * dominant ending, fall back to a default when there is none — is the one that survives contact.
 */
const dominantEol = (lines: ReadonlyArray<Line>): string => {
  let crlf = 0;
  let lf = 0;
  for (const line of lines) {
    if (line.eol === "\r\n") {
      crlf += 1;
    } else if (line.eol === "\n") {
      lf += 1;
    }
  }
  return crlf > lf ? "\r\n" : "\n";
};

/** Up to three spaces of indentation, then a run of one fence character. A tab is four columns. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

/**
 * Which lines are inside a fenced code block, and whether one is still open at the end.
 *
 * A skillset that documents this CLI quotes these markers, and the compiled instruction file then
 * contains them; reading the quoted copy as real corrupts the file it documents. doctoc shipped the
 * one-line version of this — toggle a boolean on any line of three backticks — and replaced it
 * wholesale three years later, in a commit that closes five separate bug reports.
 *
 * The conditions are CommonMark's: the closing run must use the same character, be at least as
 * long, and be followed by nothing but whitespace, and a backtick fence's opening line may not
 * contain a further backtick. Tracking the character and the run length rather than a boolean is
 * what makes the tilde case and the nested-shorter-run case come out right.
 *
 * What this deliberately does not model: fences opened inside a list item or a blockquote, and
 * indented code blocks. Those can only ever hide a sentinel that is itself indented or sharing its
 * line, and {@link SENTINEL_PATTERNS} matches neither. Loosening that anchoring would reintroduce
 * all of them at once.
 */
const scanFences = (lines: ReadonlyArray<Line>): { mask: Array<boolean>; endsOpen: boolean } => {
  const mask = new Array<boolean>(lines.length).fill(false);
  let open: { char: string; length: number } | undefined;

  lines.forEach((line, index) => {
    const match = FENCE.exec(line.text);
    if (open === undefined) {
      if (match === null) {
        return;
      }
      const run = match[1] as string;
      const char = run[0] as string;
      if (char === "`" && (match[2] as string).includes("`")) {
        return;
      }
      open = { char, length: run.length };
      mask[index] = true;
      return;
    }

    mask[index] = true;
    if (match === null) {
      return;
    }
    const run = match[1] as string;
    const closes =
      run[0] === open.char && run.length >= open.length && (match[2] as string).trim() === "";
    if (closes) {
      open = undefined;
    }
  });

  return { mask, endsOpen: open !== undefined };
};

type FoundBlock = { name: string; body: string; start: number; end: number };

type ScanResult =
  { ok: true; blocks: Array<FoundBlock> } | { ok: false; code: BlockFailureCode; message: string };

type BlockRefusal = { ok: false; code: BlockFailureCode; message: string };

const malformed = (fileName: string, detail: string): BlockRefusal => ({
  ok: false,
  code: "BLOCK_MALFORMED",
  message:
    `${fileName} has nori-skillsets sentinels that do not pair up: ${detail}. ` +
    "Repair the sentinels by hand, or delete them and compile again",
});

/**
 * Locates every managed block, refusing rather than repairing anything ambiguous.
 *
 * This is terraform-docs' posture and the opposite of Ansible's, which appends a second complete
 * block when the closing marker is missing and silently deletes everything between the two when
 * they appear in the wrong order.
 */
const scan = (lines: ReadonlyArray<Line>, style: BlockStyle, fileName: string): ScanResult => {
  const mask = style === "html" ? scanFences(lines).mask : undefined;
  const pattern = SENTINEL_PATTERNS[style];
  const blocks: Array<FoundBlock> = [];
  const seen = new Set<string>();
  let open: { name: string; start: number } | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    if (mask?.[index] === true) {
      continue;
    }
    const match = pattern.exec((lines[index] as Line).text);
    if (match === null) {
      continue;
    }
    const name = match[2] as string;

    if (match[1] === "BEGIN") {
      if (open !== undefined) {
        return malformed(
          fileName,
          `the block for "${name}" opens inside the one for "${open.name}"`,
        );
      }
      if (seen.has(name)) {
        return malformed(fileName, `the block for "${name}" appears more than once`);
      }
      seen.add(name);
      open = { name, start: index };
      continue;
    }

    if (open === undefined) {
      return malformed(fileName, `the block for "${name}" is closed without being opened`);
    }
    if (open.name !== name) {
      return malformed(fileName, `the block for "${open.name}" is closed under the name "${name}"`);
    }
    blocks.push({
      name,
      body: lines
        .slice(open.start + 1, index)
        .map((line) => line.text)
        .join("\n"),
      start: open.start,
      end: index,
    });
    open = undefined;
  }

  if (open !== undefined) {
    return malformed(fileName, `the block for "${open.name}" is opened and never closed`);
  }

  // Reported here rather than only where the file is rewritten, so that a reader and a writer
  // cannot disagree about it: a `status` that called this file clean would say nothing is wrong
  // right up until the next compile refuses it.
  const interleaved = interleavedLine(lines, blocks);
  if (interleaved !== undefined) {
    return {
      ok: false,
      code: "BLOCK_INTERLEAVED",
      message:
        `${fileName} has text of its own between two nori-skillsets blocks, and rewriting them would ` +
        "move it. Move that text above or below nori-skillsets' blocks and compile again",
    };
  }
  return { ok: true, blocks };
};

/**
 * The first line of the user's own text sitting between two blocks, if there is one.
 *
 * nori-skillsets' blocks form one contiguous region that is replaced as a unit, so anything inside it that
 * nori-skillsets did not write would be moved by a rewrite. Blank lines do not count: nothing is lost by
 * moving one.
 */
const interleavedLine = (
  lines: ReadonlyArray<Line>,
  blocks: ReadonlyArray<FoundBlock>,
): number | undefined => {
  const first = blocks[0];
  const last = blocks[blocks.length - 1];
  if (first === undefined || last === undefined) {
    return undefined;
  }
  const covered = new Set<number>();
  for (const block of blocks) {
    for (let index = block.start; index <= block.end; index += 1) {
      covered.add(index);
    }
  }
  for (let index = first.start; index <= last.end; index += 1) {
    if (!covered.has(index) && (lines[index] as Line).text.trim() !== "") {
      return index;
    }
  }
  return undefined;
};

/**
 * Reads back the blocks a file holds.
 *
 * Bodies come back joined with `\n` whatever the file uses, because callers hash them: a body that
 * read as CRLF on a Windows checkout and LF everywhere else would report an edit nobody made.
 *
 * Everything {@link spliceBlocks} would refuse the file for is refused here too, interleaved user
 * prose included. A reader that was more permissive than the writer would report a file as healthy
 * that the next compile then refuses, which is the one thing an inspection verb must not do.
 */
export const parseBlocks = (
  text: string,
  style: BlockStyle,
  fileName: string,
): ParseBlocksResult => {
  const result = scan(toLines(text), style, fileName);
  if (!result.ok) {
    return result;
  }
  return { ok: true, blocks: result.blocks.map(({ name, body }) => ({ name, body })) };
};

/** A body's lines, without the empty ones a trailing newline would otherwise produce. */
const bodyLines = (body: string): Array<string> => {
  const lines = body.split(/\r?\n/);
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
};

/**
 * A body in the form {@link parseBlocks} will report it back in.
 *
 * Callers hash a block's body to detect edits, and the two sides have to agree on the same string
 * or every block refuses itself on the run after it was written. They do not agree by default:
 * compiled text ends with a newline, and reading it back cannot recover one because the closing
 * sentinel is on its own line. Hashing this instead of the raw body is what closes that.
 *
 * *Every* trailing blank line goes, not just the last, because this has to be a fixed point.
 * Dropping one turns `"a\n\n"` into `"a\n"` on the way in and `"a"` on the way out, which is a
 * digest the reader can never reproduce — and a body built by joining sections with a blank line
 * and terminating with a newline is the ordinary shape, not an unusual one.
 */
export const canonicalBody = (body: string): string => bodyLines(body).join("\n");

/**
 * Rewrites nori-skillsets' region so that it holds exactly `desired`, in the order given.
 *
 * The blocks form a single contiguous region running from the first opening sentinel to the last
 * closing one, and that region is replaced as a unit. Rewriting it wholesale is what makes layer
 * order hold under insertion, removal and reordering rather than only on the first write — but it
 * also means anything the user put *between* two blocks would move, so that is refused instead.
 *
 * With no region and nothing wanted, the text comes back untouched. With no region and something
 * wanted, the region is appended after a blank line, which removal takes away again so that
 * switch, clear, switch does not accumulate one blank line per cycle.
 */
export const spliceBlocks = (
  text: string,
  desired: ReadonlyArray<ManagedBlock>,
  style: BlockStyle,
  fileName: string,
): SpliceBlocksResult => {
  const pattern = SENTINEL_PATTERNS[style];
  const wanted = new Set<string>();
  for (const block of desired) {
    // A sentinel is matched by a pattern that stops at whitespace, so a name carrying any would be
    // written and then never recognised: the file would read as having no region, and every run
    // would append another copy with nothing to show for it. Refusing here means a caller cannot
    // reach that state by forgetting to validate a name first.
    if (block.name === "" || /\s/.test(block.name)) {
      return malformed(
        fileName,
        `the block name ${JSON.stringify(block.name)} could not be read back from a sentinel; ` +
          "layer names must not be empty or contain whitespace",
      );
    }
    if (wanted.has(block.name)) {
      return malformed(fileName, `the block for "${block.name}" was asked for more than once`);
    }
    wanted.add(block.name);

    const body = toLines(canonicalBody(block.body));
    const fences = style === "html" ? scanFences(body) : undefined;
    // A sentinel the body quotes inside a fence of its own is fine, and is the case the fence scan
    // exists for. One that reads as real is not: written out, the file's sentinels stop pairing up.
    const offending = body.find(
      (line, index) => fences?.mask[index] !== true && pattern.test(line.text),
    );
    if (offending !== undefined) {
      return {
        ok: false,
        code: "BLOCK_BODY_HAS_SENTINEL",
        message:
          `the block for "${block.name}" carries a nori-skillsets sentinel of its own (${offending.text}), ` +
          `so writing it into ${fileName} would produce sentinels that no longer pair up`,
      };
    }
    if (fences?.endsOpen === true) {
      return {
        ok: false,
        code: "BLOCK_BODY_HAS_SENTINEL",
        message:
          `the block for "${block.name}" opens a code fence it never closes, so writing it into ` +
          `${fileName} would hide its own closing sentinel from the next read`,
      };
    }
  }

  const lines = toLines(text);
  const found = scan(lines, style, fileName);
  if (!found.ok) {
    return found;
  }
  // A fence the file never closes swallows everything after it, so an existing region reads as no
  // region and a newly appended one would be invisible to the next run — which then appends
  // another, for ever. This is the duplicate-block failure the sentinels exist to prevent, so it is
  // refused rather than accepted. A *balanced* fence is not a problem: its sentinels really are
  // quoted, and appending below it is correct.
  if (found.blocks.length === 0 && desired.length > 0 && style === "html") {
    if (scanFences(lines).endsOpen) {
      return malformed(
        fileName,
        "it opens a code fence it never closes, so nori-skillsets cannot tell a real sentinel from a quoted " +
          "one anywhere below that point",
      );
    }
  }

  const eol = dominantEol(lines);
  const rendered: Array<Line> = [];
  for (const block of desired) {
    rendered.push({ text: sentinel(style, "BEGIN", block.name), eol });
    for (const line of bodyLines(block.body)) {
      rendered.push({ text: line, eol });
    }
    rendered.push({ text: sentinel(style, "END", block.name), eol });
  }

  if (found.blocks.length === 0) {
    if (desired.length === 0) {
      return { ok: true, text };
    }
    if (lines.length === 0) {
      return { ok: true, text: renderLines(rendered) };
    }
    const copied = lines.map((line) => ({ ...line }));
    const last = copied[copied.length - 1] as Line;
    if (last.eol === "") {
      last.eol = eol;
    }
    return { ok: true, text: renderLines([...copied, { text: "", eol }, ...rendered]) };
  }

  const regionStart = (found.blocks[0] as FoundBlock).start;
  const regionEnd = (found.blocks[found.blocks.length - 1] as FoundBlock).end;

  const before = lines.slice(0, regionStart);
  const after = lines.slice(regionEnd + 1);
  if (desired.length === 0) {
    if (before.length > 0 && (before[before.length - 1] as Line).text.trim() === "") {
      before.pop();
    }
    return { ok: true, text: renderLines([...before, ...after]) };
  }
  return { ok: true, text: renderLines([...before, ...rendered, ...after]) };
};
