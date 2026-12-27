import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { promisify } from 'node:util';

export const WINDOWS_CUA_TASK_NAME = 'HogAgent-CuaDriver';
export const WINDOWS_CUA_PIPE = String.raw`\\.\pipe\cua-driver`;
const TASK_OWNER = 'HogAgent managed Cua Driver v1';
const DRIVER_ARGUMENTS = `serve --permission-mode standard --grant existing-profile --socket "${WINDOWS_CUA_PIPE}"`;
const exec = promisify(execFile);
export interface WindowsDriverAutostartResult { status: 'configured' | 'unavailable'; reason?: string }
interface TaskSnapshot {
  author: string; description: string; userId: string; logonType: number; runLevel: number;
  actionCount: number; actionType: number; command: string; arguments: string; directory: string;
  triggerCount: number; triggerType: number; triggerUser: string; enabled: boolean; state: number; fingerprint: string;
}
interface HostSnapshot {
  sid: string; activeSessions: number[]; task: TaskSnapshot | null; pipeExists: boolean;
  drivers: Array<{ path: string | null; sessionId: number }>;
}

// All PowerShell is static. Paths/fingerprints are environment values, never source code.
// WTS queries let a same-user Gateway service/SSH process locate the real logged-in
// desktop without running the driver in its own (possibly Session 0) context.
const PRELUDE = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$taskName = 'HogAgent-CuaDriver'
$marker = 'HogAgent managed Cua Driver v1'
$driverArgs = 'serve --permission-mode standard --grant existing-profile --socket "\\.\pipe\cua-driver"'
function TaskFingerprint($task) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($task.Xml)))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
}
function ExistingTask($folder) {
  try { return $folder.GetTask($taskName) } catch {
    $errorCode = $_.Exception.HResult
    if ($_.Exception.InnerException) { $errorCode = $_.Exception.InnerException.HResult }
    if ($errorCode -eq -2147024894) { return $null }
    throw
  }
}
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Security.Principal;
public static class HogAgentInteractiveSessions {
  [StructLayout(LayoutKind.Sequential)] struct Session { public int Id; public IntPtr Station; public int State; }
  [DllImport("wtsapi32.dll", EntryPoint="WTSEnumerateSessionsW", SetLastError=true)] static extern bool Enumerate(IntPtr server, int reserved, int version, out IntPtr sessions, out int count);
  [DllImport("wtsapi32.dll", EntryPoint="WTSQuerySessionInformationW", SetLastError=true)] static extern bool Query(IntPtr server, int id, int kind, out IntPtr buffer, out int bytes);
  [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr buffer);
  static string Info(int id, int kind) { IntPtr p; int n; if (!Query(IntPtr.Zero,id,kind,out p,out n)) throw new InvalidOperationException("Cannot inspect interactive Windows session"); try { return Marshal.PtrToStringUni(p) ?? ""; } finally { WTSFreeMemory(p); } }
  public static int[] ForUser(string sid) {
    IntPtr p; int count; if (!Enumerate(IntPtr.Zero,0,1,out p,out count)) throw new InvalidOperationException("Cannot enumerate interactive Windows sessions");
    try { var result = new List<int>(); int size = Marshal.SizeOf(typeof(Session));
      for (int i=0;i<count;i++) { var session = (Session)Marshal.PtrToStructure(IntPtr.Add(p,i*size),typeof(Session));
        if (session.Id <= 0 || session.State != 0) continue;
        string user = Info(session.Id,5), domain = Info(session.Id,7); if (user.Length == 0) continue;
        var account = new NTAccount(domain.Length == 0 ? user : domain + "\\" + user);
        if (account.Translate(typeof(SecurityIdentifier)).Value == sid) result.Add(session.Id);
      } return result.ToArray();
    } finally { WTSFreeMemory(p); }
  }
}
'@
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$sid = $identity.User.Value
if ($identity.IsSystem -or $sid -in @('S-1-5-18','S-1-5-19','S-1-5-20') -or $sid.StartsWith('S-1-5-80-')) { throw 'System/service identities cannot own the interactive Cua task' }
$activeSessions = @([HogAgentInteractiveSessions]::ForUser($sid))
if ($activeSessions.Count -ne 1) { throw 'Exactly one active desktop for the same Windows account is required; log in or resolve multiple sessions' }
$service = New-Object -ComObject 'Schedule.Service'
$service.Connect()
$folder = $service.GetFolder('\')
$task = ExistingTask $folder
$pipeExists = @([IO.Directory]::GetFiles('\\.\pipe\') | Where-Object { $_ -ieq '\\.\pipe\cua-driver' }).Count -gt 0
$drivers = @(Get-CimInstance Win32_Process -Filter "Name = 'cua-driver.exe'" | ForEach-Object { @{ path = $_.ExecutablePath; sessionId = $_.SessionId } })
`;

const INSPECT_SCRIPT = `try { ${PRELUDE}
  $record = $null
  if ($task) {
    $definition = $task.Definition
    $action = if ($definition.Actions.Count -eq 1) { $definition.Actions.Item(1) } else { $null }
    $trigger = if ($definition.Triggers.Count -eq 1) { $definition.Triggers.Item(1) } else { $null }
    $record = @{ author = $definition.RegistrationInfo.Author; description = $definition.RegistrationInfo.Description;
      userId = $definition.Principal.UserId; logonType = $definition.Principal.LogonType; runLevel = $definition.Principal.RunLevel;
      actionCount = $definition.Actions.Count; actionType = if ($action) { $action.Type } else { -1 };
      command = $action.Path; arguments = $action.Arguments; directory = $action.WorkingDirectory;
      triggerCount = $definition.Triggers.Count; triggerType = if ($trigger) { $trigger.Type } else { -1 }; triggerUser = $trigger.UserId;
      enabled = $task.Enabled; state = $task.State; fingerprint = (TaskFingerprint $task) }
  }
  @{ sid = $sid; activeSessions = @($activeSessions); task = $record; pipeExists = $pipeExists; drivers = @($drivers) } | ConvertTo-Json -Compress -Depth 5
} catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
`;

const APPLY_SCRIPT = `try { ${PRELUDE}
  if ($sid -ne $env:HOGAGENT_CUA_TASK_SID) { throw 'Windows account changed during Cua task registration' }
  if ($pipeExists -or $drivers.Count -gt 0 -or ($task -and $task.State -in @(2,4))) { throw 'A Cua driver appeared during registration; leave it running and retry after it is stopped explicitly' }
  $expected = $env:HOGAGENT_CUA_TASK_FINGERPRINT
  if ($expected) {
    if (!$task -or (TaskFingerprint $task) -ne $expected) { throw 'The existing startup task changed; it will not be overwritten' }
  } elseif ($task) { throw 'The startup task name is already owned; it will not be overwritten' }
  $command = $env:HOGAGENT_CUA_TASK_COMMAND
  if (!(Test-Path -LiteralPath $command -PathType Leaf)) { throw 'Verified Cua executable is unavailable' }
  $definition = $service.NewTask(0)
  $definition.RegistrationInfo.Author = 'HogAgent'
  $definition.RegistrationInfo.Description = $marker + '; user=' + $sid
  $definition.Principal.UserId = $sid
  $definition.Principal.LogonType = 3
  $definition.Principal.RunLevel = 0
  $definition.Settings.Enabled = $true
  $definition.Settings.AllowDemandStart = $true
  $definition.Settings.DisallowStartIfOnBatteries = $false
  $definition.Settings.StopIfGoingOnBatteries = $false
  $definition.Settings.ExecutionTimeLimit = 'PT0S'
  $definition.Settings.MultipleInstances = 2
  $trigger = $definition.Triggers.Create(9)
  $trigger.UserId = $sid
  $trigger.Enabled = $true
  $action = $definition.Actions.Create(0)
  $action.Path = $command
  $action.Arguments = $driverArgs
  $action.WorkingDirectory = [IO.Path]::GetDirectoryName($command)
  $flags = if ($expected) { 4 } else { 2 }
  $registered = $folder.RegisterTaskDefinition($taskName, $definition, $flags, $sid, $null, 3, $null)
  $null = $registered.Run($null)
  @{ status = 'configured' } | ConvertTo-Json -Compress
} catch { @{ error = $_.Exception.Message } | ConvertTo-Json -Compress }
`;

function unavailable(reason: string): WindowsDriverAutostartResult { return { status: 'unavailable', reason }; }
function ownedTask(task: TaskSnapshot, sid: string): boolean {
  return task.author === 'HogAgent' && task.description === `${TASK_OWNER}; user=${sid}`
    && task.userId === sid && task.logonType === 3 && task.runLevel === 0
    && task.actionCount === 1 && task.actionType === 0 && task.arguments === DRIVER_ARGUMENTS
    && win32.isAbsolute(task.command) && win32.basename(task.command).toLowerCase() === 'cua-driver.exe'
    && win32.dirname(task.command).toLowerCase() === task.directory.toLowerCase()
    && task.triggerCount === 1 && task.triggerType === 9 && task.triggerUser === sid
    && /^[a-f0-9]{64}$/.test(task.fingerprint);
}

/** Configures only HogAgent's logon process. Caller must still probe actual desktop availability. */
export async function ensureWindowsDriverAutostart(cuaCommand: string, signal?: AbortSignal): Promise<WindowsDriverAutostartResult> {
  if (process.platform !== 'win32') return unavailable('Windows interactive task is supported only on Windows');
  signal?.throwIfAborted();
  try {
    if (!win32.isAbsolute(cuaCommand) || win32.basename(cuaCommand).toLowerCase() !== 'cua-driver.exe') return unavailable('A verified absolute cua-driver.exe path is required');
    const command = await realpath(cuaCommand);
    if (!(await stat(command)).isFile() || !win32.isAbsolute(command) || win32.basename(command).toLowerCase() !== 'cua-driver.exe') return unavailable('Verified Cua executable is unavailable');
    const powershell = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const invoke = async (script: string, environment: Record<string, string> = {}) => {
      signal?.throwIfAborted();
      const { stdout } = await exec(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
        windowsHide: true, timeout: 30_000, maxBuffer: 256 * 1024, signal, env: { ...process.env, ...environment },
      });
      signal?.throwIfAborted();
      const result = JSON.parse(stdout.trim()) as Record<string, unknown>;
      if (typeof result.error === 'string') throw new Error(result.error);
      return result;
    };
    const snapshot = await invoke(INSPECT_SCRIPT) as unknown as HostSnapshot;
    if (typeof snapshot.sid !== 'string' || !/^S-1-(?:\d+-)+\d+$/.test(snapshot.sid)
      || /^S-1-5-(?:18|19|20|80)(?:-|$)/.test(snapshot.sid)
      || !Array.isArray(snapshot.activeSessions) || snapshot.activeSessions.length !== 1 || !(snapshot.activeSessions[0]! > 0)
      || !Array.isArray(snapshot.drivers) || typeof snapshot.pipeExists !== 'boolean') return unavailable('A verified active desktop for the same Windows account is required');
    const task = snapshot.task;
    if (task && !ownedTask(task, snapshot.sid)) return unavailable('The HogAgent startup task name belongs to a different or modified task; it will not be overwritten');
    if (task?.state === 4 && task.enabled && task.command.toLowerCase() === command.toLowerCase()
      && snapshot.pipeExists && snapshot.drivers.some(driver => driver.sessionId === snapshot.activeSessions[0] && driver.path?.toLowerCase() === command.toLowerCase())) return { status: 'configured' };
    if (snapshot.pipeExists || snapshot.drivers.length || (task && [2, 4].includes(task.state))) return unavailable('An existing Cua driver is running or starting; it will not be stopped or replaced. Stop it explicitly before changing the managed startup path');
    const applied = await invoke(APPLY_SCRIPT, { HOGAGENT_CUA_TASK_COMMAND: command, HOGAGENT_CUA_TASK_SID: snapshot.sid, HOGAGENT_CUA_TASK_FINGERPRINT: task?.fingerprint ?? '' });
    return applied.status === 'configured' ? { status: 'configured' } : unavailable('Windows did not confirm the managed Cua startup task');
  } catch (error) {
    signal?.throwIfAborted();
    // execFile errors include the full encoded command; do not expose them.
    return unavailable(error instanceof Error && !('cmd' in error) ? error.message : 'Windows interactive Cua task could not be configured; check Task Scheduler access and the logged-in desktop');
  }
}
