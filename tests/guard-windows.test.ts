import { EventEmitter, once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { spawnWindowsGuard } from "../src/request-guard-windows";
import { requestGuard } from "../src/request-guard";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));
afterEach(() => vi.unstubAllEnvs());

it("passes the Windows guard path as data to the system PowerShell executable", () => {
  vi.stubEnv("SystemRoot", "D:\\Windows Folder");
  const file = "C:\\Users\\Sam's Workspace\\luxafor-request.guard";
  spawnWindowsGuard(file);
  expect(spawn).toHaveBeenCalledWith(
    "D:\\Windows Folder\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", expect.any(String)],
    expect.objectContaining({ windowsHide: true, env: expect.objectContaining({ LUXAFOR_GUARD_FILE: file }) }),
  );
});

it("uses system PowerShell when the worker omits SystemRoot", () => {
  vi.stubEnv("SystemRoot", undefined);
  vi.stubEnv("PATH", "C:\\Users\\Public");
  spawnWindowsGuard("guard");
  expect(spawn).toHaveBeenCalledWith(
    "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    expect.any(Array),
    expect.objectContaining({ env: expect.objectContaining({ SystemRoot: "C:\\Windows" }) }),
  );
});

it.each(["", "Windows", "C:Windows", "\\Windows", "\\\\host\\Windows", "C:\\Windows\\..\\Temp", "C:\\Users\\Public"])(
  "rejects unsafe SystemRoot %s",
  (root) => {
    vi.stubEnv("SystemRoot", root);
    expect(() => spawnWindowsGuard("unused")).toThrow("Request guard unavailable");
    expect(spawn).not.toHaveBeenCalled();
  },
);

it("waits for the Windows acknowledgement and releases via stdin", async () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  const directory = await mkdtemp(join(tmpdir(), "luxafor guard test-"));
  try {
    vi.stubEnv("SystemRoot", "C:\\Windows");
    Object.defineProperty(process, "platform", { value: "win32" });
    const events = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    spawn.mockImplementationOnce(() => {
      events.emit("spawned");
      return child;
    });
    child.stdin.on("finish", () => child.emit("exit", 0));
    const lost = vi.fn();
    const started = once(events, "spawned");
    const acquired = requestGuard(directory)(lost);
    await started;
    child.stdout.write("locked\r");
    child.stdout.write("\n");
    await (
      await acquired
    )();
    expect(child.stdin.writableEnded).toBe(true);
    expect(lost).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, "platform", original);
    await rm(directory, { recursive: true, force: true });
  }
});

it("refuses the request when Windows denies permission to launch PowerShell", async () => {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  const directory = await mkdtemp(join(tmpdir(), "luxafor guard denied-"));
  try {
    vi.stubEnv("SystemRoot", "C:\\Windows");
    Object.defineProperty(process, "platform", { value: "win32" });
    spawn.mockImplementationOnce(() => {
      const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
      queueMicrotask(() => child.emit("error", Object.assign(new Error("Access denied"), { code: "EACCES" })));
      return child;
    });
    await expect(requestGuard(directory)(vi.fn())).rejects.toThrow("Request guard unavailable");
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(process, "platform", original);
    await rm(directory, { recursive: true, force: true });
  }
});
