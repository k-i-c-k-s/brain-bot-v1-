import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {root} from './preferences.mjs';

export const ids = ['openai','google','claude'];
const idSet = new Set(ids);
const session = new Map();
export const persistent = process.platform === 'win32';
let rootEnsured = false;

function keyFile(id) {
  if (!idSet.has(id)) throw Error('Unknown provider.');
  return path.join(root, 'api-' + id + '.protected');
}

// The key travels over stdin. DPAPI binds the encrypted bytes to the Windows user.
function protect(value, decrypt = false) {
  const script = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; " +
    "$v=[Console]::In.ReadToEnd(); $scope=[System.Security.Cryptography.DataProtectionScope]::CurrentUser; " +
    (decrypt
      ? "$b=[System.Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($v),$null,$scope); [Console]::Write([Text.Encoding]::UTF8.GetString($b))"
      : "$b=[System.Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($v),$null,$scope); [Console]::Write([Convert]::ToBase64String($b))");
  const exe = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(exe, ['-NoProfile','-NonInteractive','-Command',script], {input:value, encoding:'utf8', windowsHide:true, timeout:12000});
  if (result.status !== 0 || !result.stdout) throw Error('Windows could not unlock or save this key. Reconnect it in Accounts.');
  return result.stdout;
}

export function getKey(id) {
  if (!idSet.has(id)) throw Error('Unknown provider.');
  if (session.has(id)) return session.get(id) || undefined;
  if (persistent) {
    const file = keyFile(id);
    try {
      const decrypted = protect(readFileSync(file, 'utf8'), true);
      session.set(id, decrypted);
      return decrypted;
    } catch (err) {
      if (err.code === 'ENOENT') {
        // Cache negative lookup to avoid repeated disk misses on every /api/status poll.
        session.set(id, '');
        return undefined;
      }
      throw err;
    }
  }
  return undefined;
}

export function saveKey(id, key) {
  const file = keyFile(id);
  if (persistent) {
    if (key) {
      const encrypted = protect(key);
      if (!rootEnsured) {
        mkdirSync(root, {recursive:true, mode:0o700});
        rootEnsured = true;
      }
      const temp = file + '.' + randomUUID();
      try {
        writeFileSync(temp, encrypted, {mode:0o600});
        renameSync(temp, file);
      } finally { rmSync(temp, {force:true}); }
    } else rmSync(file, {force:true});
  }
  session.set(id, key || '');
}
