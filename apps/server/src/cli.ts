import { createInterface } from "node:readline/promises";
import { join } from "node:path";
import { loadServerConfig } from "./config.ts";
import { ServerDb } from "./serverdb.ts";
import { UserError, Users } from "./users.ts";

const USAGE = `Usage: npm run server:user -- <command>
  add <name> [--admin]   add a user (asks for a password)
  list                   list users
  passwd <name>          set a new password (signs the user out everywhere)
  disable <name>         turn an account off and sign it out; its data stays
  enable <name>          turn it back on`;

/** Asks for a password without echoing it when there is a terminal. */
async function askPassword(prompt: string): Promise<string> {
  if (process.env.WHIFF_PASSWORD) return process.env.WHIFF_PASSWORD;
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  if (process.stdin.isTTY) {
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s) => {
      if (s.includes(prompt)) process.stdout.write(s);
    };
  }
  try {
    const answer = await rl.question(prompt);
    if (process.stdin.isTTY) process.stdout.write("\n");
    return answer;
  } finally {
    rl.close();
  }
}

const [command, name, ...flags] = process.argv.slice(2);
const config = loadServerConfig();
const db = new ServerDb(join(config.dataDir, "server.db"));
const users = new Users(db);
try {
  switch (command) {
    case "add": {
      if (!name) throw new UserError(USAGE);
      const password = await askPassword(`Password for ${name}: `);
      const u = await users.add(name, password, flags.includes("--admin"));
      console.log(`Added ${u.username}${u.isAdmin ? " (admin)" : ""}.`);
      break;
    }
    case "list":
      for (const u of users.list()) console.log(`${u.username}${u.isAdmin ? "  admin" : ""}${u.disabled ? "  disabled" : ""}  ${u.id}`);
      break;
    case "passwd": {
      if (!name) throw new UserError(USAGE);
      await users.setPassword(name, await askPassword(`New password for ${name}: `));
      console.log("Password changed.");
      break;
    }
    case "disable":
    case "enable":
      if (!name) throw new UserError(USAGE);
      users.setDisabled(name, command === "disable");
      console.log(`${name} is ${command}d.`);
      break;
    default:
      console.log(USAGE);
      process.exitCode = command ? 1 : 0;
  }
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
} finally {
  db.close();
}
