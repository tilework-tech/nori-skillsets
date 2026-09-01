/**
 * Resolving agent conditionals and path variables in skillset prose.
 *
 * Spec §6.5 fixes the scope: agent conditionals plus a small closed set of variables, and no loops,
 * includes or user-defined variables. Every escalation is a new DSL, so the closed set has to be
 * argued against rather than drifted past — if somebody needs generative logic they write two
 * skillsets.
 *
 * Expansion happens against an **audience**: the set of agents that read the file being produced.
 * Codex and Cursor both read a root `AGENTS.md`, so a shared file has two readers and no branch of
 * it can be delivered to one of them alone. For every file with a single reader the audience is a
 * singleton and this is the ordinary per-agent behaviour.
 */

import { AGENT_NAMES, type AgentName } from "./agents.js";

export const TEMPLATE_VARIABLES = [
  "skills_dir",
  "subagents_dir",
  "commands_dir",
  "project_dir",
  "skillsets_dir",
] as const;

export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

export type ExpandRequest = {
  text: string;
  audience: ReadonlySet<AgentName>;
  /** A variable the target has no location for is absent, never an empty string. */
  variables: Readonly<Partial<Record<TemplateVariable, string>>>;
};

export type ExpandResult = { text: string; problems: Array<string> };

const AGENT_SET: ReadonlySet<string> = new Set(AGENT_NAMES);

const NAME = "[A-Za-z][A-Za-z0-9_.-]*";
const NAME_LIST = `${NAME}(?:,${NAME})*`;

const OPEN_TAG = new RegExp(`^\\{\\{([#^])(${NAME_LIST})\\}\\}$`);
const ELSE_TAG = new RegExp(`^\\{\\{else(?:[ \\t]+(${NAME_LIST}))?\\}\\}$`);
const CLOSE_TAG = new RegExp(`^\\{\\{/(${NAME_LIST})?\\}\\}$`);
/** The payload is required and may not span lines, so an unterminated tag cannot swallow the file. */
const INLINE_TAG = new RegExp(`\\{\\{(\\^?)(${NAME_LIST})[ \\t]+([^{}\\n]+?)\\}\\}`, "g");

/** A sentinel no markdown carries, standing in for a lifted-out escaped tag. */
const ESCAPE = "\u0000NORI_ESCAPED\u0000";

/**
 * One source line, carrying its own terminator.
 *
 * `literal` marks the reconstructed tags of a section nobody closed. They are not eligible for tag
 * recognition again, which is what stops the inline pass from half-consuming a section the block
 * pass already gave up on.
 */
type Line = { text: string; literal: boolean };

/** A single branch of a conditional. `names` is null for the `{{else}}` that names nobody. */
type Branch<T> = { names: ReadonlyArray<string> | null; negated: boolean; body: T };

const toLines = (text: string): Array<Line> =>
  text.length === 0 ? [] : text.split(/(?<=\n)/).map((line) => ({ text: line, literal: false }));

/** A name list, or null when it is not made entirely of agent names this build knows. */
const parseNameList = (token: string): ReadonlyArray<string> | null => {
  const names = token.split(",");
  return names.every((name) => AGENT_SET.has(name)) ? names : null;
};

/**
 * The first branch that applies to any member of the audience.
 *
 * Source order decides when a file has two readers and both match, so the result is the same on
 * every machine rather than depending on how the agent list happened to be ordered.
 */
const resolveBranches = <T>(
  audience: ReadonlySet<AgentName>,
  branches: ReadonlyArray<Branch<T>>,
): T | null => {
  for (const branch of branches) {
    if (branch.names === null) {
      return branch.body;
    }
    const listed = branch.names.some((name) => audience.has(name as AgentName));
    if (branch.negated ? !listed : listed) {
      return branch.body;
    }
  }
  return null;
};

type Frame = { branches: Array<Branch<Array<Line>>>; raw: Array<Line>; opener: string };

/**
 * Resolves conditionals written as whole lines.
 *
 * Tag lines are removed entirely rather than blanked, or every conditional an author writes would
 * leave a stray blank line in the middle of the compiled instruction file.
 */
const expandBlocks = (
  audience: ReadonlySet<AgentName>,
  lines: ReadonlyArray<Line>,
  problems: Array<string>,
): Array<Line> => {
  const root: Array<Line> = [];
  const stack: Array<Frame> = [];

  const sink = (): Array<Line> => {
    const frame = stack[stack.length - 1];
    return frame === undefined
      ? root
      : (frame.branches[frame.branches.length - 1] as Branch<Array<Line>>).body;
  };

  for (const line of lines) {
    const trimmed = line.text.trim();
    const tagLine: Line = { ...line, literal: true };

    if (!line.literal) {
      const open = OPEN_TAG.exec(trimmed);
      if (open !== null) {
        const names = parseNameList(open[2] as string);
        if (names !== null) {
          stack.push({
            branches: [{ names, negated: open[1] === "^", body: [] }],
            raw: [tagLine],
            opener: trimmed,
          });
          continue;
        }
      }

      const otherwise = ELSE_TAG.exec(trimmed);
      const frame = stack[stack.length - 1];
      if (otherwise !== null && frame !== undefined) {
        const token = otherwise[1];
        const names = token === undefined ? null : parseNameList(token);
        if (token === undefined || names !== null) {
          frame.raw.push(tagLine);
          frame.branches.push({ names, negated: false, body: [] });
          continue;
        }
      }

      const close = CLOSE_TAG.exec(trimmed);
      if (close !== null && frame !== undefined) {
        const token = close[1];
        if (token === undefined || parseNameList(token) !== null) {
          stack.pop();
          frame.raw.push(tagLine);
          sink().push(...(resolveBranches(audience, frame.branches) ?? []));
          // The enclosing section may still turn out to be unclosed, in which case it is emitted
          // verbatim — so it has to carry this one's raw lines. Without this, a closed conditional
          // nested inside an unclosed one is deleted outright: the resolved copy goes into a branch
          // body nobody reads, and the literal copy was never recorded anywhere.
          const parent = stack[stack.length - 1];
          if (parent !== undefined) {
            parent.raw.push(...frame.raw);
          }
          continue;
        }
      }
    }

    sink().push(line);
    const frame = stack[stack.length - 1];
    if (frame !== undefined) {
      frame.raw.push(line);
    }
  }

  // A section nobody closed is emitted exactly as written. Its tag lines stay literal so the inline
  // pass cannot consume half of what the block pass already declined to interpret.
  while (stack.length > 0) {
    const frame = stack.pop() as Frame;
    problems.push(`${frame.opener} is never closed, so it was left as literal text`);
    const target = stack.length > 0 ? (stack[stack.length - 1] as Frame).raw : root;
    target.push(...frame.raw);
  }

  return root;
};

type InlineTag = { start: number; end: number; branch: Branch<string>; isElse: boolean };

const collectInlineTags = (text: string): Array<InlineTag> => {
  const tags: Array<InlineTag> = [];
  const scanner = new RegExp(INLINE_TAG.source, "g");

  let match = scanner.exec(text);
  while (match !== null) {
    const [full, negation, token, payload] = match as unknown as [string, string, string, string];
    const isElse = token === "else" && negation === "";
    const names = isElse ? null : parseNameList(token);
    if (isElse || names !== null) {
      tags.push({
        start: match.index,
        end: match.index + full.length,
        branch: { names, negated: negation === "^", body: payload },
        isElse,
      });
    }
    match = scanner.exec(text);
  }

  return tags;
};

/**
 * Resolves conditionals written inside a line.
 *
 * Adjacent tags separated only by horizontal whitespace form one choice, so a trailing
 * `{{else ...}}` binds to the tags immediately before it rather than to the start of the line.
 */
const expandInline = (audience: ReadonlySet<AgentName>, text: string): string => {
  const tags = collectInlineTags(text);
  if (tags.length === 0) {
    return text;
  }

  const runs: Array<Array<InlineTag>> = [];
  for (const tag of tags) {
    const current = runs[runs.length - 1];
    const previous = current?.[current.length - 1];
    if (
      current !== undefined &&
      previous !== undefined &&
      /^[ \t]*$/.test(text.slice(previous.end, tag.start))
    ) {
      current.push(tag);
    } else {
      runs.push([tag]);
    }
  }

  let result = "";
  let cursor = 0;
  for (const run of runs) {
    if (run.every((tag) => tag.isElse)) {
      continue;
    }
    const start = (run[0] as InlineTag).start;
    const end = (run[run.length - 1] as InlineTag).end;
    const replacement =
      resolveBranches(
        audience,
        run.map((tag) => tag.branch),
      ) ?? "";
    // Dropping a run outright would otherwise leave a doubled space where it stood.
    const consumeSpace = replacement.length === 0 && /[ \t]/.test(text[start - 1] ?? "");
    result += text.slice(cursor, consumeSpace ? start - 1 : start);
    result += replacement;
    cursor = end;
  }

  return result + text.slice(cursor);
};

/**
 * Lifts backtick-wrapped tags out, runs `transform`, and puts them back.
 *
 * A template engine runs before the markdown parser, so a code fence protects nothing — Jekyll's
 * users have been filing that bug since 2014, which is why `{% raw %}` exists. Rather than pretend
 * fences are safe, the escape is explicit and is the same one v1 used: wrap the tag in backticks.
 * Published skillsets put runnable commands in fences and expect the paths in them to resolve, so
 * making fences literal would break the case the syntax exists for.
 */
const withEscapedTagsPreserved = (text: string, transform: (text: string) => string): string => {
  const escaped: Array<string> = [];
  const lifted = text.replace(/`(\{\{[^}]+\}\})`/g, (_, tag: string) => {
    escaped.push(tag);
    return `${ESCAPE}${escaped.length - 1}${ESCAPE}`;
  });
  return transform(lifted).replace(
    new RegExp(`${ESCAPE}(\\d+)${ESCAPE}`, "g"),
    (whole, index: string) => {
      const tag = escaped[Number(index)];
      // Prose that already contained the sentinel shape would otherwise restore as the literal word
      // "undefined". Leaving the token alone is wrong-looking but lossless.
      return tag === undefined ? whole : `\`${tag}\``;
    },
  );
};

/**
 * The distinct markers in a text that expansion would act on, in the order they sort.
 *
 * For `init`, which adopts prose somebody wrote for one agent by hand: a `{{project_dir}}` or a
 * conditional in that prose means one thing on disk and another once it is compiled, so the reader
 * has to be told before the file changes under them. It lives here rather than in the adopter so
 * that "what the engine acts on" is stated once — a second scan with its own idea of the syntax
 * would start warning about text the compiler ignores, or stay silent about text it rewrites.
 *
 * A tag naming something that is not an agent is not a marker, because expansion leaves it alone,
 * and a backtick-escaped tag is invisible here for the same reason it is invisible to expansion.
 */
export const templateMarkers = (text: string): Array<string> => {
  const found = new Set<string>();

  withEscapedTagsPreserved(text, (lifted) => {
    for (const line of toLines(lifted)) {
      const trimmed = line.text.trim();
      const open = OPEN_TAG.exec(trimmed);
      if (open !== null && parseNameList(open[2] as string) !== null) {
        found.add(trimmed);
      }
    }
    for (const match of lifted.matchAll(INLINE_TAG)) {
      if (parseNameList(match[2] as string) !== null) {
        found.add(match[0]);
      }
    }
    for (const variable of TEMPLATE_VARIABLES) {
      const marker = `{{${variable}}}`;
      if (lifted.includes(marker)) {
        found.add(marker);
      }
    }
    return lifted;
  });

  return [...found].sort();
};

/**
 * Resolves a skillset's prose for one audience.
 *
 * A variable the target has no location for expands to nothing and is reported, rather than to a
 * plausible-looking path the agent never opens — that is the silent degradation §6.6 forbids, and
 * it is the same rule the agent table applies to a `null` location. A tag naming something that is
 * not an agent is left exactly as written: deleting text nobody recognised would be a silent
 * mutation of what the agent reads.
 */
export const expandTemplate = (request: ExpandRequest): ExpandResult => {
  const problems: Array<string> = [];

  const text = withEscapedTagsPreserved(request.text, (lifted) => {
    const resolved = expandBlocks(request.audience, toLines(lifted), problems)
      .map((line) => (line.literal ? line.text : expandInline(request.audience, line.text)))
      .join("");

    return TEMPLATE_VARIABLES.reduce((carried, variable) => {
      const marker = `{{${variable}}}`;
      if (!carried.includes(marker)) {
        return carried;
      }
      const value = request.variables[variable];
      if (value === undefined) {
        problems.push(`{{${variable}}} has no value here, so it expanded to nothing`);
        return carried.replaceAll(marker, "");
      }
      // A function replacement, because a path is data: as a replacement *string*, `$&` and its
      // siblings expand against the match. A directory legitimately named `p$&6` would otherwise
      // put the marker back into the file it was meant to replace.
      return carried.replaceAll(marker, () => value);
    }, resolved);
  });

  return { text, problems };
};
