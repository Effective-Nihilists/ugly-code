// This desktop's identity for phone access: ~/.ugly-code/computer.json
// { v: 1, id, name }. The id is made once and never changes (it is in phone
// URLs); the name defaults to the hostname and can be renamed.
import { z } from 'zod';
import {
  ComputerIdSchema,
  ComputerNameSchema,
  defaultComputerName,
  makeComputerId,
} from '../../../shared/harness/remote';

export interface ComputerFs {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

export interface Computer {
  id: string;
  name: string;
}

const FileSchema = z.object({
  v: z.literal(1),
  id: ComputerIdSchema,
  name: ComputerNameSchema,
});

export function computerFile(home: string): string {
  return `${home}/.ugly-code/computer.json`;
}

async function write(fs: ComputerFs, home: string, c: Computer): Promise<void> {
  await fs.mkdir(`${home}/.ugly-code`);
  const tmp = `${computerFile(home)}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, JSON.stringify({ v: 1, ...c }, null, 2));
  await fs.rename(tmp, computerFile(home));
}

async function read(fs: ComputerFs, home: string): Promise<Computer | null> {
  let raw: string;
  try {
    raw = await fs.readFile(computerFile(home));
  } catch {
    return null;
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    json = null;
  }
  const r = FileSchema.safeParse(json);
  if (!r.success) {
    console.error(
      'remote: ~/.ugly-code/computer.json is not valid, making a new identity',
    );
    return null;
  }
  return { id: r.data.id, name: r.data.name };
}

export async function loadOrCreateComputer(
  fs: ComputerFs,
  home: string,
  hostname: string,
  random: () => string,
): Promise<Computer> {
  const existing = await read(fs, home);
  if (existing) return existing;
  const made = {
    id: makeComputerId(hostname, random),
    name: defaultComputerName(hostname),
  };
  await write(fs, home, made);
  return made;
}

export async function renameComputer(
  fs: ComputerFs,
  home: string,
  hostname: string,
  random: () => string,
  name: string,
): Promise<Computer> {
  const clean = ComputerNameSchema.parse(name);
  const c = await loadOrCreateComputer(fs, home, hostname, random);
  const next = { ...c, name: clean };
  await write(fs, home, next);
  return next;
}

/** A fresh id, same name: when the old id belongs to another account, or this
 *  computer is linked to a different account (its old phone URLs stop working). */
export async function renewComputerId(
  fs: ComputerFs,
  home: string,
  hostname: string,
  random: () => string,
): Promise<Computer> {
  const c = await loadOrCreateComputer(fs, home, hostname, random);
  let id = makeComputerId(hostname, random);
  for (let i = 0; id === c.id && i < 5; i++)
    id = makeComputerId(hostname, random);
  const next = { ...c, id };
  await write(fs, home, next);
  return next;
}
