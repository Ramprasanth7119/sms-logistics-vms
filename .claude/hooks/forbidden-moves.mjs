// The developer's own forbidden moves in .claude/dojo/forbidden.json: the guard enforces them and
// the agent dojo edits them. They can only add refusals: the built-in ones are code in guard.mjs,
// so a broken or missing file never removes one.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const MOVES_FILE = join('.claude', 'dojo', 'forbidden.json');
export const MAX_MOVES = 100;

// Control characters (code 0 to 31, and 127), which a fragment or message never needs.
const hasControl = (text) =>
  [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const squash = (text) => text.replace(/\s+/g, ' ').trim();

/** Why a list of moves is refused, or null when it is valid. */
export function movesProblem(moves) {
  if (!Array.isArray(moves)) return 'The moves must be a list.';
  if (moves.length > MAX_MOVES) return `At most ${String(MAX_MOVES)} moves.`;
  const seen = new Set();
  for (const move of moves) {
    const { name, fragment, message } = move ?? {};
    if (typeof name !== 'string' || typeof fragment !== 'string' || typeof message !== 'string')
      return 'Every move needs a name, a fragment and a message.';
    const text = squash(fragment);
    if (text.length < 3 || text.length > 200)
      return `"${text.slice(0, 40)}" must be 3 to 200 characters.`;
    if (squash(name).length < 1 || squash(name).length > 80) return 'A name is 1 to 80 characters.';
    if (squash(message).length < 1 || squash(message).length > 300)
      return 'A message is 1 to 300 characters.';
    if ([name, fragment, message].some(hasControl))
      return 'Moves may not contain control characters.';
    if (seen.has(text)) return `"${text.slice(0, 40)}" is listed twice.`;
    seen.add(text);
  }
  return null;
}

/** The file's moves, or none with the reason when it is missing, unreadable or invalid. */
export function readUserMoves(root) {
  let text;
  try {
    text = readFileSync(join(root, MOVES_FILE), 'utf8');
  } catch {
    return { moves: [], text: null, problem: null };
  }
  let moves;
  try {
    moves = JSON.parse(text)?.moves;
  } catch {
    return { moves: [], text, problem: 'forbidden.json is not valid JSON.' };
  }
  const problem = movesProblem(moves);
  return problem ? { moves: [], text, problem } : { moves, text, problem: null };
}

/** The first move whose fragment the command contains; whitespace runs count as one space. */
export function moveIn(command, moves) {
  const flat = squash(command);
  return moves.find((move) => flat.includes(squash(move.fragment))) ?? null;
}
