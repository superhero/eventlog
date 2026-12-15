import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// The positions of the backlog (docs/backlog/README.md): exact decimals, with no float. A file
// name is the positions of the item and of its parents, joined with dashes, then the short
// title: 2-parent.md, 2-1-first-subtask.md, 2-1.1-inserted-subtask.md.
export const DIRECTORIES = ["1-urgent-important", "2-important", "3-urgent", "4-neither"];
const POSITION = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/u;
const NAME = /^((?:\d+(?:\.\d+)?-)+)([a-z][a-z0-9]*(?:-[a-z0-9]+)*)\.md$/u;

// Splits a position into its integer part and its fraction digits, with no trailing zero, so
// 1.10 and 1.1 are the same position.
function parts(position)
{
  if (!/^\d+(?:\.\d+)?$/u.test(position)) throw new Error(`Not a position: ${position}`);
  const [whole, fraction = ""] = position.split(".");
  return { whole: BigInt(whole), fraction: fraction.replace(/0+$/u, "") };
}

export function canonical(position)
{
  const { whole, fraction } = parts(position);
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

export function compare(a, b)
{
  const x = parts(a);
  const y = parts(b);
  if (x.whole !== y.whole) return x.whole < y.whole ? -1 : 1;
  const width = Math.max(x.fraction.length, y.fraction.length);
  const f = x.fraction.padEnd(width, "0");
  const g = y.fraction.padEnd(width, "0");
  return f === g ? 0 : f < g ? -1 : 1;
}

// The position for a new item between two neighbors: the lowest position above `after` that
// has the fewest decimals and is below `before`. With no `before`, the next integer. With no
// `after`, the item goes before the first, above 0. Examples: 4 and 5 give 4.1, 4.3 and 5 give
// 4.4, 4.1 and 4.2 give 4.11, 4 and 4.1 give 4.01, 1.9 and 2 give 1.91, 1.9 and 1.91 give 1.901.
export function between(after, before)
{
  const low = parts(after ?? "0");
  if (before === undefined) return `${low.whole + 1n}`;
  if (compare(after ?? "0", before) >= 0)
    throw new Error(`No position between ${after} and ${before}`);
  for (let depth = 0;; depth++)
  {
    const scale = 10n ** BigInt(depth);
    const digits = low.fraction.padEnd(depth, "0").slice(0, depth);
    const truncated = low.whole * scale + BigInt(digits || "0");
    const next = truncated + 1n;
    const text = depth === 0
      ? `${next}`
      : `${next / scale}.${`${next % scale}`.padStart(depth, "0")}`;
    if (compare(text, before) < 0) return canonical(text);
  }
}

export function parse(name)
{
  const match = NAME.exec(name);
  if (!match) return undefined;
  const positions = match[1].slice(0, -1).split("-");
  return { positions, title: match[2] };
}

export function sortKey(a, b)
{
  for (let i = 0; i < Math.min(a.length, b.length); i++)
  {
    const order = compare(a[i], b[i]);
    if (order) return order;
  }
  return a.length - b.length;
}

// Reads the items of each directory in priority order, and reports each name that breaks the
// rules: a bad name, two items at one position, or a subtask with no parent.
export function readBacklog(root = "docs/backlog")
{
  const errors = [];
  const directories = DIRECTORIES.map(directory =>
  {
    const items = [];
    // Git keeps no empty directory, so a directory with no item is missing.
    const names = existsSync(join(root, directory)) ? readdirSync(join(root, directory)) : [];
    for (const name of names)
    {
      const item = parse(name);
      if (!item)
        errors.push(
          `${directory}/${name}: expected positions, then a short title, such as 2-1-short-title.md`,
        );
      else if (item.positions.some(p => !POSITION.test(p)))
        errors.push(`${directory}/${name}: a position has a leading or trailing zero`);
      else items.push({ name, ...item });
    }
    items.sort((a, b) => sortKey(a.positions, b.positions));
    const seen = new Map();
    for (const item of items)
    {
      const key = item.positions.join("-");
      if (seen.has(key))
        errors.push(`${directory}/${item.name}: same position as ${seen.get(key)}`);
      seen.set(key, item.name);
      if (item.positions.length > 1 && !seen.has(item.positions.slice(0, -1).join("-")))
        errors.push(
          `${directory}/${item.name}: no parent item ${item.positions.slice(0, -1).join("-")}-*.md`,
        );
    }
    return { directory, items };
  });
  return { directories, errors };
}

export function checkBacklog()
{
  const { errors } = readBacklog();
  if (errors.length) throw new Error(`Backlog names:\n${errors.join("\n")}`);
}

if (import.meta.url === `file://${process.argv[1]}`)
{
  const { directories, errors } = readBacklog();
  for (const { directory, items } of directories)
  {
    console.log(`${directory}/`);
    for (const item of items)
      console.log(`  ${"  ".repeat(item.positions.length - 1)}${item.name}`);
  }
  if (errors.length)
  {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  }
}
