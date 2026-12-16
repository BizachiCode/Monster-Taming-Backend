import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import mysql, { type Connection, type RowDataPacket } from "mysql2/promise";

/**
 * The private development database: a MySQL or MariaDB server process of this checkout, its files in one folder
 * (ignored by git), root without a password, reachable from this machine only. It keeps running in the background
 * (across `npm start` restarts) until `npm run db:stop`.
 */
export interface PrivateDatabase {
  /** Folder of the instance: data/, mysqld.log and instance.json. */
  dir: string;
  /** Port it listens on, on 127.0.0.1. */
  port: number;
}

export type Flavor = "mysql" | "mariadb";

/** A server program found on this machine. */
export interface ServerProgram {
  /** mysqld or mariadbd. */
  mysqld: string;
  /** The installation folder (the parent of its bin folder). */
  basedir: string;
  flavor: Flavor;
  version: string;
}

/** What instance.json remembers: the program that owns the data folder and the port it was started on. */
interface InstanceRecord {
  mysqld: string;
  flavor: Flavor;
  version: string;
  port: number;
}

/** Seconds a starting server gets before the start counts as failed. */
const START_TIMEOUT_SECONDS = 90;
/** Seconds a stopping server gets to close its port. */
const STOP_TIMEOUT_SECONDS = 60;

const EXE = process.platform === "win32" ? ".exe" : "";

const dataDirOf = (db: PrivateDatabase) => path.join(db.dir, "data");
const logFileOf = (db: PrivateDatabase) => path.join(db.dir, "mysqld.log");
const recordFileOf = (db: PrivateDatabase) => path.join(db.dir, "instance.json");

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** True for 127.0.0.1 / localhost / ::1: the only hosts a private database can stand in for. */
export function isLoopback(host: string): boolean {
  const name = host.trim().toLowerCase();
  return name === "localhost" || name === "::1" || name === "[::1]" || /^127(\.\d{1,3}){3}$/.test(name);
}

/** True when something accepts TCP connections on host:port. */
export function isListening(host: string, port: number, timeoutMs = 1500): Promise<boolean> {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Reads `mysqld --version`: MySQL or MariaDB, and its version. Null when the program does not run. */
export function inspectProgram(mysqld: string): ServerProgram | null {
  if (!fs.existsSync(mysqld)) return null;
  const result = spawnSync(mysqld, ["--version"], { encoding: "utf8", timeout: 20_000, windowsHide: true });
  const output = `${result.stdout ?? ""} ${result.stderr ?? ""}`;
  const version = /Ver\s+(\d+\.\d+\.\d+)/i.exec(output)?.[1];
  if (result.status !== 0 || !version) return null;
  return {
    mysqld,
    basedir: path.dirname(path.dirname(mysqld)),
    flavor: /mariadb/i.test(output) ? "mariadb" : "mysql",
    version,
  };
}

/** Subfolders of `parent` whose name starts with `prefix`, highest version first. */
function versionedDirs(parent: string, prefix: string): string[] {
  if (!fs.existsSync(parent)) return [];
  return fs
    .readdirSync(parent)
    .filter(name => name.toLowerCase().startsWith(prefix.toLowerCase()))
    .sort((first, second) => second.localeCompare(first, undefined, { numeric: true }))
    .map(name => path.join(parent, name));
}

/** Where MySQL and MariaDB usually live: MySQL installer, MariaDB installer, XAMPP, Homebrew, packages, then PATH. */
function candidatePrograms(): string[] {
  const out: string[] = [];
  if (process.platform === "win32") {
    for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
      if (!root) continue;
      for (const dir of versionedDirs(path.join(root, "MySQL"), "MySQL Server")) out.push(path.join(dir, "bin"));
      for (const dir of versionedDirs(root, "MariaDB")) out.push(path.join(dir, "bin"));
    }
    out.push("C:\\xampp\\mysql\\bin");
  } else {
    out.push(
      "/usr/local/mysql/bin",
      "/opt/homebrew/opt/mysql@8.4/bin",
      "/opt/homebrew/bin",
      "/usr/local/opt/mysql@8.4/bin",
      "/usr/local/bin",
      "/usr/sbin",
      "/usr/bin",
      "/Applications/XAMPP/xamppfiles/bin",
      "/opt/lampp/sbin",
    );
  }
  out.push(...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean));
  return out.flatMap(dir => [path.join(dir, `mysqld${EXE}`), path.join(dir, `mariadbd${EXE}`)]);
}

function readRecord(db: PrivateDatabase): InstanceRecord | null {
  try {
    return JSON.parse(fs.readFileSync(recordFileOf(db), "utf8")) as InstanceRecord;
  } catch {
    return null;
  }
}

/**
 * The program to run: `preferred` (DEV_DB_MYSQLD) when given, else the one that created the data folder, else the
 * first installation found. Null when there is none.
 */
export function findProgram(db: PrivateDatabase, preferred?: string): ServerProgram | null {
  if (preferred) return inspectProgram(path.resolve(preferred));
  const recorded = readRecord(db);
  if (recorded && fs.existsSync(dataDirOf(db))) {
    const program = inspectProgram(recorded.mysqld);
    if (program) return program;
  }
  const seen = new Set<string>();
  for (const candidate of candidatePrograms()) {
    const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) continue;
    seen.add(key);
    const program = inspectProgram(candidate);
    if (program) return program;
  }
  return null;
}

function tail(file: string, lines = 15): string {
  try {
    return fs.readFileSync(file, "utf8").trimEnd().split(/\r?\n/).slice(-lines).join("\n");
  } catch {
    return "(no log)";
  }
}

/** Runs a setup program to the end; throws with its output when it fails. */
function runToEnd(program: string, args: string[], what: string) {
  const result = spawnSync(program, args, { encoding: "utf8", timeout: 300_000, windowsHide: true });
  if (result.status !== 0) {
    const output = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.trim().split(/\r?\n/).slice(-15).join("\n");
    throw new Error(`${what} failed (${program}):\n${output || result.error?.message || "no output"}`);
  }
}

/** MariaDB's data folder installer next to (or near) mariadbd. */
function mariadbInstaller(program: ServerProgram): string {
  const bin = path.dirname(program.mysqld);
  const names = ["mariadb-install-db", "mysql_install_db"].map(name => name + EXE);
  const dirs = [bin, path.join(program.basedir, "scripts"), path.join(program.basedir, "bin")];
  for (const dir of dirs)
    for (const name of names) if (fs.existsSync(path.join(dir, name))) return path.join(dir, name);
  throw new Error(`mariadb-install-db not found next to ${program.mysqld}`);
}

/** Creates an empty data folder (root without a password). */
function initialize(db: PrivateDatabase, program: ServerProgram) {
  const dataDir = dataDirOf(db);
  fs.mkdirSync(db.dir, { recursive: true });
  if (program.flavor === "mysql") {
    runToEnd(
      program.mysqld,
      ["--no-defaults", "--initialize-insecure", `--basedir=${program.basedir}`, `--datadir=${dataDir}`],
      "mysqld --initialize-insecure",
    );
  } else if (process.platform === "win32") {
    runToEnd(mariadbInstaller(program), [`--datadir=${dataDir}`], "mysql_install_db");
  } else {
    runToEnd(
      mariadbInstaller(program),
      [
        "--no-defaults",
        "--auth-root-authentication-method=normal",
        "--skip-test-db",
        `--basedir=${program.basedir}`,
        `--datadir=${dataDir}`,
      ],
      "mariadb-install-db",
    );
  }
}

/** Connects as root without a password, or returns null. */
async function connectRoot(port: number): Promise<Connection | null> {
  try {
    return await mysql.createConnection({ host: "127.0.0.1", port, user: "root", connectTimeout: 3000 });
  } catch {
    return null;
  }
}

/**
 * Starts the private database in the background (creating its data folder the first time) and waits until it
 * accepts connections. The caller checked that nothing listens on the port.
 */
export async function startPrivateDatabase(
  db: PrivateDatabase,
  program: ServerProgram,
  log: (line: string) => void,
): Promise<void> {
  const dataDir = dataDirOf(db);
  const recorded = readRecord(db);
  if (fs.existsSync(dataDir) && recorded && recorded.flavor !== program.flavor) {
    throw new Error(
      `${dataDir} was created by ${recorded.flavor} ${recorded.version}; ${program.mysqld} is ${program.flavor}. ` +
        "Point DEV_DB_MYSQLD at a matching server, or delete that folder to start over.",
    );
  }
  if (!fs.existsSync(dataDir)) {
    log(`creating the private database in ${dataDir} (${program.flavor} ${program.version}, first start only)`);
    try {
      initialize(db, program);
    } catch (error) {
      // A half-created data folder would be taken for a ready one on the next start.
      fs.rmSync(dataDir, { recursive: true, force: true });
      throw error;
    }
  }

  const args = [
    "--no-defaults",
    `--basedir=${program.basedir}`,
    `--datadir=${dataDir}`,
    `--port=${db.port}`,
    "--bind-address=127.0.0.1",
    `--log-error=${logFileOf(db)}`,
    `--pid-file=${path.join(db.dir, "mysqld.pid")}`,
    "--character-set-server=utf8mb4",
    "--collation-server=utf8mb4_unicode_ci",
  ];
  if (program.flavor === "mysql") args.push("--mysqlx=OFF");
  if (process.platform !== "win32")
    args.push(`--socket=${path.join(os.tmpdir(), `monster-taming-db-${db.port}.sock`)}`);

  log(`starting ${program.flavor} ${program.version} on 127.0.0.1:${db.port} (${program.mysqld})`);
  const child = spawn(program.mysqld, args, { detached: true, stdio: "ignore", windowsHide: true });
  let exited = false;
  child.once("exit", () => (exited = true));
  child.once("error", () => (exited = true));
  child.unref();

  const record: InstanceRecord = {
    mysqld: program.mysqld,
    flavor: program.flavor,
    version: program.version,
    port: db.port,
  };
  fs.writeFileSync(recordFileOf(db), JSON.stringify(record, null, 2) + "\n");

  const deadline = Date.now() + START_TIMEOUT_SECONDS * 1000;
  while (Date.now() < deadline) {
    if (exited) break;
    const connection = await connectRoot(db.port);
    if (connection) {
      await connection.end();
      log(`private database ready on 127.0.0.1:${db.port} (stop it with npm run db:stop)`);
      return;
    }
    await wait(500);
  }
  throw new Error(`The private database did not start. Last lines of ${logFileOf(db)}:\n${tail(logFileOf(db))}`);
}

const samePath = (first: string, second: string) => {
  const normalize = (value: string) => {
    const resolved = path.resolve(value).replace(/[\\/]+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase().replace(/\//g, "\\") : resolved;
  };
  return normalize(first) === normalize(second);
};

/**
 * Stops the private database (a clean SHUTDOWN). Only a server whose data folder is this instance's is stopped, so
 * another server on the same port is never touched. False when it was not running.
 */
export async function stopPrivateDatabase(db: PrivateDatabase, log: (line: string) => void): Promise<boolean> {
  const port = readRecord(db)?.port ?? db.port;
  const connection = await connectRoot(port);
  if (!connection) return false;
  try {
    const [rows] = await connection.query<RowDataPacket[]>("SELECT @@datadir AS datadir");
    const serverDataDir = String(rows[0]?.datadir ?? "");
    if (!samePath(serverDataDir, dataDirOf(db))) {
      log(`the server on 127.0.0.1:${port} is not the private database (${serverDataDir}): left running`);
      return false;
    }
    await connection.query("SHUTDOWN");
  } finally {
    connection.destroy();
  }
  const deadline = Date.now() + STOP_TIMEOUT_SECONDS * 1000;
  while (Date.now() < deadline && (await isListening("127.0.0.1", port))) await wait(500);
  return true;
}
