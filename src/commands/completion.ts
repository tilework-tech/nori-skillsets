/**
 * `completion` — print a shell completion script for this CLI.
 *
 * Two things are worth knowing before reading the rest.
 *
 * **This is a human affordance, not agent tooling.** An agent emits a whole command line at once
 * and never presses Tab, and the harnesses that run agents use a non-interactive `bash -c`, which
 * does not read `~/.bashrc` at all. The agent-facing equivalent of completion is already here and
 * is `nearestMatches` in `core/suggest.ts`. This verb exists because spec §9 lists it and because a
 * developer installs this CLI into their own shell.
 *
 * **Nothing a candidate contains may reach anything the shell expands.** `compgen -W` runs brace
 * expansion, parameter expansion and *command substitution* over its word list, and the candidates
 * here are cache directory names, which `cachedNames` deliberately does not validate. That is
 * CVE-2026-25063 exactly — a Gradle task description with backticks in it ran when Tab was pressed
 * in that directory. So the generated scripts contain no `compgen -W` and no `eval`: prefix
 * matching is `[[ $candidate == "$cur"* ]]`, which is literal in both operands, and candidates go
 * straight into `COMPREPLY` or through zsh's `compadd --`.
 *
 * The structure of the script — verbs, their subcommands, their flags, how many arguments each
 * takes — is baked in from the live commander tree when the script is generated, so it is correct
 * then and stale only across an upgrade, which the header says and names the command to fix. The
 * one thing that changes without an upgrade is the skillset list, so that alone is fetched at
 * completion time by calling back into `list`.
 */

import { AGENT_NAMES } from "../core/agents.js";
import { CONFIG_KEYS } from "../core/config.js";
import { nearestMatches } from "../core/suggest.js";

export const SHELLS = ["bash", "zsh"] as const;

export type Shell = (typeof SHELLS)[number];

export type ArgSpec = { name: string; variadic: boolean };

export type OptionSpec = {
  long?: string;
  short?: string;
  description: string;
  /** True when the flag consumes the next word, which decides where the arguments after it start. */
  takesValue: boolean;
};

export type CommandNode = {
  /** The words a user types to reach this command, joined by spaces; empty at the root. */
  path: string;
  name: string;
  description: string;
  args: Array<ArgSpec>;
  options: Array<OptionSpec>;
  subcommands: Array<CommandNode>;
};

export type CompletionOptions = {
  shell: string;
  tree: CommandNode;
  /** Every name this package installs, so one script serves all of them. */
  binNames: Array<string>;
  version: string;
};

export type CompletionSuccess = {
  ok: true;
  shell: Shell;
  /** The script, carrying no trailing newline: the reporting layer adds exactly one. */
  script: string;
  /** How to install what was just printed. */
  install: string;
};

export type CompletionFailure = {
  ok: false;
  code: "UNKNOWN_SHELL";
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type CompletionResult = CompletionSuccess | CompletionFailure;

/**
 * Where the candidates for one slot come from.
 *
 * `none` is a real answer rather than a missing one: `new <name>` names a skillset that does not
 * exist yet, so offering the ones that do would be actively wrong.
 */
type ValueSource =
  "skillsets" | "agents" | "config-keys" | "shells" | "commands" | "directories" | "files" | "none";

/**
 * What each command's positional arguments mean, one entry per argument in the order typed.
 *
 * This cannot be derived from the argument names: `<name>` is an existing skillset for `edit`,
 * `layer` and `unlayer`, and a new one for `new`, `init` and `fork`'s second argument. What *is*
 * derived is whether the table still matches the CLI — see `unmappedValues`, which is the check
 * v1's completion did not have.
 */
const ARGUMENT_VALUES: Record<string, ReadonlyArray<ValueSource>> = {
  new: ["none"],
  list: [],
  dir: [],
  fork: ["skillsets", "none"],
  edit: ["skillsets"],
  export: ["skillsets", "directories"],
  download: ["none"],
  clone: ["none"],
  submit: ["skillsets"],
  publish: ["skillsets"],
  promote: ["skillsets", "none"],
  search: ["none"],
  sync: [],
  login: [],
  logout: [],
  completion: ["shells"],
  config: [],
  "config get": ["config-keys"],
  "config list": [],
  "config set": ["config-keys"],
  "config add": ["config-keys"],
  "config remove": ["config-keys"],
  "config unset": ["config-keys"],
  switch: ["skillsets"],
  layer: ["skillsets"],
  unlayer: ["skillsets"],
  init: ["none"],
  clear: [],
  status: [],
  explain: ["files"],
};

/**
 * What each value-taking flag accepts, by its long spelling.
 *
 * Global rather than per command, because this CLI's flag vocabulary is deliberately small and one
 * spelling means one thing everywhere in it.
 */
const OPTION_VALUES: Record<string, ValueSource> = {
  "--project": "directories",
  "--agent": "agents",
  "--assist": "none",
  // `config set agents --value <x>` could offer that key's allowed values, but the key is an
  // argument rather than part of the flag, so the flag alone cannot know which key it belongs to.
  "--value": "none",
  "--registrar": "none",
  "--token": "none",
  "--email": "none",
  "--password": "none",
  "--type": "none",
  "--limit": "none",
  "--version": "none",
  "--description": "none",
  "--owner": "none",
  "--license": "none",
  "--keywords": "none",
};

/** Commander adds this under every command that has subcommands, and it is not the CLI's to map. */
const HELP = "help";

const failure = (message: string, suggestions: Array<string>): CompletionFailure => ({
  ok: false,
  code: "UNKNOWN_SHELL",
  message,
  suggestions,
  usage: true,
});

const isShell = (candidate: string): candidate is Shell =>
  (SHELLS as ReadonlyArray<string>).includes(candidate);

/** Every command in the tree, the root included, flattened for the generators to walk once. */
const flatten = (node: CommandNode): Array<CommandNode> => [
  node,
  ...node.subcommands.flatMap(flatten),
];

/**
 * Everything about the CLI that the value tables do not account for.
 *
 * v1's completion did not fail because it had a hand-written table; it failed because nothing
 * noticed the table drifting away from what the CLI registered. This is that notice, and the test
 * that calls it is what makes the drift unmergeable.
 */
export const unmappedValues = (tree: CommandNode): Array<string> => {
  const problems: Array<string> = [];
  for (const node of flatten(tree)) {
    const declared = ARGUMENT_VALUES[node.path];
    if (node.name !== HELP && node.args.length > 0 && declared?.length !== node.args.length) {
      problems.push(
        `${node.path} takes ${node.args.length} argument(s) that ARGUMENT_VALUES does not account ` +
          `for: ${node.args.map((argument) => argument.name).join(", ")}`,
      );
    }
    for (const option of node.options) {
      if (option.takesValue && option.long !== undefined && !(option.long in OPTION_VALUES)) {
        problems.push(`${option.long} takes a value that OPTION_VALUES does not account for`);
      }
    }
  }
  return [...new Set(problems)];
};

/** The source for one argument slot, with a repeating argument claiming every later position. */
const argumentSource = (node: CommandNode, position: number): ValueSource | undefined => {
  if (node.name === HELP) {
    return position === 0 ? "commands" : undefined;
  }
  const declared = ARGUMENT_VALUES[node.path];
  if (declared === undefined || declared.length === 0) {
    return undefined;
  }
  const last = node.args.length - 1;
  const index = node.args[last]?.variadic === true && position > last ? last : position;
  return declared[index];
};

/** The flags a command accepts, long and short, as a script would offer them. */
const flagsOf = (node: CommandNode): Array<string> =>
  node.options.flatMap((option) =>
    [option.long, option.short].filter((flag) => flag !== undefined),
  );

/** Every value-taking flag anywhere in the tree, which is what a script must step over. */
const valueTakingFlags = (tree: CommandNode): Array<string> => [
  ...new Set(
    flatten(tree).flatMap((node) =>
      node.options
        .filter((option) => option.takesValue)
        .flatMap((option) => [option.long, option.short].filter((flag) => flag !== undefined)),
    ),
  ),
];

/** A shell function name derived from the command it completes, so two scripts cannot collide. */
const functionName = (binName: string): string => `_${binName.replaceAll(/[^A-Za-z0-9]/g, "_")}`;

const STATIC_VALUES: Partial<Record<ValueSource, ReadonlyArray<string>>> = {
  agents: AGENT_NAMES,
  "config-keys": CONFIG_KEYS,
  shells: SHELLS,
};

/** The parent of a command path, which is whose subcommands `help` answers about. */
const caseLabel = (path: string): string => (path === "" ? "''" : `'${path}'`);

/**
 * The dispatch tables, which are the same shell in both languages.
 *
 * `case` over a joined command path, plain array assignment from names this generator produced —
 * no word splitting, no expansion, nothing a candidate could influence. Sharing them is not only
 * brevity: v1 kept a bash copy and a zsh copy and they drifted, so `clear` was offered by one and
 * not the other.
 */
const dispatchTables = (fn: string, tree: CommandNode): Array<string> => {
  const commands = flatten(tree);
  return [
    `${fn}_children() {`,
    "  __words=()",
    '  case "$1" in',
    ...commands
      .filter((node) => node.subcommands.length > 0)
      .map(
        (node) =>
          `    ${caseLabel(node.path)}) __words=(${node.subcommands
            .map((child) => child.name)
            .join(" ")}) ;;`,
      ),
    "  esac",
    "}",
    "",
    `${fn}_flags() {`,
    "  __words=()",
    '  case "$1" in',
    ...commands
      .filter((node) => flagsOf(node).length > 0)
      .map((node) => `    ${caseLabel(node.path)}) __words=(${flagsOf(node).join(" ")}) ;;`),
    "  esac",
    "}",
    "",
    `${fn}_takes_value() {`,
    '  case "$1" in',
    `    ${valueTakingFlags(tree).join("|")}) return 0 ;;`,
    "  esac",
    "  return 1",
    "}",
    "",
    `${fn}_slot() {`,
    "  __value=none",
    '  case "$1:$2" in',
    ...slotLabels(commands).map((label) => `    ${label.pattern}) __value=${label.source} ;;`),
    "  esac",
    "}",
    "",
    `${fn}_option_slot() {`,
    "  __value=none",
    '  case "$1" in',
    ...Object.entries(OPTION_VALUES).map(([flag, source]) => `    ${flag}) __value=${source} ;;`),
    "  esac",
    "}",
  ];
};

/** Every `<path>:<position>` a script has to answer for, with a repeating argument as `:*`. */
const slotLabels = (
  commands: Array<CommandNode>,
): Array<{ pattern: string; source: ValueSource }> => {
  const labels: Array<{ pattern: string; source: ValueSource }> = [];
  for (const node of commands) {
    for (const [position, argument] of node.args.entries()) {
      const source = argumentSource(node, position);
      if (source === undefined || source === "none") {
        continue;
      }
      labels.push({
        pattern: argument.variadic ? `'${node.path}':*` : `'${node.path}':${position}`,
        source,
      });
    }
  }
  return labels;
};

/** How one shell names the words being completed, which is all the walk below differs by. */
type WordAccess = {
  /** The array holding the words typed so far. */
  words: string;
  /** The variable holding the index of the word the cursor is on. */
  cursor: string;
  /** The index of the first word after the command name: bash counts from 0, zsh from 1. */
  first: number;
  /** Anything the shell needs done before candidates are collected. */
  reset: Array<string>;
};

/**
 * The walk from the command name to the slot the cursor is in.
 *
 * It steps over a flag's value so the arguments after it are still counted from the right place,
 * and over the `=` that `COMP_WORDBREAKS` leaves behind when a flag was written `--agent=claude`.
 * A word that names a subcommand descends; anything else advances the argument position.
 */
const completionWalk = (fn: string, at: WordAccess): Array<string> => [
  `${fn}() {`,
  `  local __cur="\${${at.words}[${at.cursor}]}"`,
  '  local __path="" __previous="" __word="" __value="none" __parent=""',
  "  local -a __words=()",
  `  local -i __position=0 __index=${at.first} __skip=0`,
  ...at.reset,
  "",
  `  while (( __index < ${at.cursor} )); do`,
  `    __word="\${${at.words}[__index]}"`,
  "    if (( __skip )); then",
  '      if [[ $__word != "=" ]]; then __skip=0; fi',
  "      __index+=1",
  "      continue",
  "    fi",
  '    if [[ $__word == "=" ]]; then __index+=1; continue; fi',
  "    if [[ $__word == -* ]]; then",
  `      if ${fn}_takes_value "$__word"; then __skip=1; fi`,
  "      __index+=1",
  "      continue",
  "    fi",
  `    ${fn}_children "$__path"`,
  '    if [[ " ${__words[*]} " == *" $__word "* ]]; then',
  '      __path="${__path:+$__path }$__word"',
  "      __position=0",
  "    else",
  "      __position+=1",
  "    fi",
  "    __index+=1",
  "  done",
  "",
  `  if (( ${at.cursor} > ${at.first - 1} )); then __previous="\${${at.words}[${at.cursor}-1]}"; fi`,
  `  if [[ $__previous == "=" ]] && (( ${at.cursor} > ${at.first} )); then`,
  `    __previous="\${${at.words}[${at.cursor}-2]}"`,
  "  fi",
  `  if [[ $__previous == -* ]] && ${fn}_takes_value "$__previous"; then`,
  `    ${fn}_option_slot "$__previous"`,
  `    ${fn}_values "$__value" "$__path"`,
  "    return 0",
  "  fi",
  "",
  "  if [[ $__cur == -* ]]; then",
  `    ${fn}_flags "$__path"`,
  `    ${fn}_offer_words`,
  "    return 0",
  "  fi",
  "",
  "  if (( __position == 0 )); then",
  `    ${fn}_children "$__path"`,
  `    ${fn}_offer_words`,
  "  fi",
  `  ${fn}_slot "$__path" "$__position"`,
  `  ${fn}_values "$__value" "$__path"`,
  "  return 0",
  "}",
];

/** What each value source offers, in whichever way this shell offers things. */
const valueDispatch = (
  fn: string,
  paths: { directories: string; files: string },
): Array<string> => [
  `${fn}_values() {`,
  '  case "$1" in',
  ...Object.entries(STATIC_VALUES).map(
    ([source, values]) => `    ${source}) ${fn}_offer ${values.join(" ")} ;;`,
  ),
  `    skillsets) ${fn}_units ;;`,
  `    directories) ${paths.directories} ;;`,
  `    files) ${paths.files} ;;`,
  // `help` answers about whatever its parent holds, so it needs the path one level up.
  "    commands)",
  '      local __parent="$2"',
  '      case "$__parent" in',
  '        *" "*) __parent="${__parent% *}" ;;',
  '        *) __parent="" ;;',
  "      esac",
  `      ${fn}_children "$__parent"`,
  `      ${fn}_offer_words`,
  "      ;;",
  "  esac",
  "}",
];

const preamble = (primary: string, shell: Shell, version: string): Array<string> => [
  `# Completion for ${primary}, from ${primary} version ${version}.`,
  "#",
  "# The command list is a snapshot taken when this ran; regenerate it after upgrading:",
  `#   ${primary} completion ${shell}`,
  "",
];

type Generator = (options: {
  tree: CommandNode;
  binNames: Array<string>;
  version: string;
}) => Array<string>;

/**
 * The generated bash.
 *
 * `while IFS= read -r` rather than `mapfile`, which needs bash 4.0 — macOS still ships 3.2 as
 * `/bin/bash`. `compgen -d`/`-f` stay: they *generate* names rather than evaluating a word list
 * they were handed, which is the distinction the security note above turns on.
 */
const bashScript: Generator = ({ tree, binNames, version }) => {
  const primary = binNames[0] as string;
  const fn = functionName(primary);
  return [
    ...preamble(primary, "bash", version),
    `${fn}_offer() {`,
    "  local __candidate",
    '  for __candidate in "$@"; do',
    // No `compgen -W`: its word list is expanded by the shell, and these candidates are directory
    // names. Both operands here are literal.
    '    if [[ $__candidate == "$__cur"* ]]; then',
    '      COMPREPLY+=("$__candidate")',
    "    fi",
    "  done",
    "}",
    "",
    `${fn}_offer_words() {`,
    "  if (( ${#__words[@]} > 0 )); then",
    `    ${fn}_offer "\${__words[@]}"`,
    "  fi",
    "}",
    "",
    "# Asks the CLI for what it can see, so a skillset created since this script was generated still",
    "# completes. `${COMP_WORDS[0]}` rather than a fixed name, so every installed name, every shell",
    "# alias and a build that is not on PATH all work.",
    `${fn}_units() {`,
    "  local __line",
    "  while IFS= read -r __line; do",
    `    ${fn}_offer "$__line"`,
    '  done < <("${COMP_WORDS[0]}" list 2>/dev/null)',
    "}",
    "",
    `${fn}_paths() {`,
    "  local __candidate",
    "  while IFS= read -r __candidate; do",
    '    COMPREPLY+=("$__candidate")',
    '  done < <(compgen "$1" -- "$__cur")',
    "  if [[ $(type -t compopt) == builtin ]]; then compopt -o filenames 2>/dev/null; fi",
    "}",
    "",
    ...dispatchTables(fn, tree),
    "",
    ...valueDispatch(fn, { directories: `${fn}_paths -d`, files: `${fn}_paths -f` }),
    "",
    ...completionWalk(fn, {
      words: "COMP_WORDS",
      cursor: "COMP_CWORD",
      first: 1,
      reset: ["  COMPREPLY=()"],
    }),
    "",
    `complete -F ${fn} ${binNames.join(" ")}`,
  ];
};

/**
 * The generated zsh.
 *
 * The same walk as bash's, deliberately: v1 wrote zsh's half against `_arguments` and it acquired
 * both a global-`state` bug and a set of subcommand branches that had drifted from the bash ones.
 * Everything offered goes through `compadd --`, whose `--` is what keeps a candidate beginning with
 * `-` from being read as an option.
 *
 * The first line makes the file work dropped on `$fpath`; the last block makes the same bytes work
 * when `eval`-ed. `compdef` is called unguarded on purpose — `compdef: command not found` tells a
 * reader they have not run `compinit`, where the hardened `(( $+functions[compdef] ))` form fails
 * silently and leaves them with nothing to search for.
 */
const zshScript: Generator = ({ tree, binNames, version }) => {
  const primary = binNames[0] as string;
  const fn = functionName(primary);
  return [
    `#compdef ${binNames.join(" ")}`,
    ...preamble(primary, "zsh", version),
    `${fn}_offer() {`,
    "  local __candidate",
    "  local -a __matched",
    '  for __candidate in "$@"; do',
    '    if [[ $__candidate == "$__cur"* ]]; then',
    '      __matched+=("$__candidate")',
    "    fi",
    "  done",
    // The `--` is what keeps a candidate beginning with `-` from being read as an option.
    '  (( ${#__matched} )) && compadd -- "${__matched[@]}"',
    "}",
    "",
    `${fn}_offer_words() {`,
    `  (( \${#__words} )) && ${fn}_offer "\${__words[@]}"`,
    "}",
    "",
    "# `$words[1]` rather than a fixed name, so every installed name and every shell alias works.",
    `${fn}_units() {`,
    "  local -a __names",
    '  __names=("${(@f)$("${words[1]}" list 2>/dev/null)}")',
    `  (( \${#__names} )) && ${fn}_offer "\${__names[@]}"`,
    "}",
    "",
    ...dispatchTables(fn, tree),
    "",
    ...valueDispatch(fn, { directories: "_files -/", files: "_files" }),
    "",
    ...completionWalk(fn, { words: "words", cursor: "CURRENT", first: 2, reset: [] }),
    "",
    `if [ "$funcstack[1]" = "${fn}" ]; then`,
    `  ${fn} "$@"`,
    "else",
    `  compdef ${fn} ${binNames.join(" ")}`,
    "fi",
  ];
};

const GENERATORS: Record<Shell, Generator> = { bash: bashScript, zsh: zshScript };

const installNote = (shell: Shell, primary: string): string => {
  const generate = `${primary} completion ${shell}`;
  return shell === "bash"
    ? `save it with \`${generate} > ~/.local/share/bash-completion/completions/${primary}\`, ` +
        `or add \`eval "$(${generate})"\` to ~/.bashrc`
    : `save it as \`_${primary}\` somewhere on your fpath, ` +
        `or add \`eval "$(${generate})"\` to ~/.zshrc after \`autoload -Uz compinit && compinit\``;
};

export const completionScript = (options: CompletionOptions): CompletionResult => {
  if (!isShell(options.shell)) {
    return failure(
      `${JSON.stringify(options.shell)} is not a shell this can generate for; ` +
        `the shells it does generate for are: ${SHELLS.join(", ")}`,
      nearestMatches(options.shell, SHELLS),
    );
  }
  const primary = options.binNames[0];
  if (primary === undefined) {
    throw new Error("a completion script needs at least one command name to complete");
  }
  const script = GENERATORS[options.shell]({
    tree: options.tree,
    binNames: options.binNames,
    version: options.version,
  }).join("\n");
  return {
    ok: true,
    shell: options.shell,
    script,
    install: installNote(options.shell, primary),
  };
};
