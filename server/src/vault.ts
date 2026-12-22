import { execFileSync } from 'node:child_process';
import path from 'node:path';

// Secrets travel through anonymous pipes, never arguments or temporary plaintext files.
function dpapi(input: string, operation: 'Protect' | 'Unprotect') {
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$out=[Security.Cryptography.ProtectedData]::' + operation + '($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($out))',
  ].join('; ');
  try {
    return execFileSync(path.join(process.env.SystemRoot!, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile', '-NonInteractive', '-Command', script], {
        input, encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['pipe', 'pipe', 'pipe'],
      }).trim();
  } catch {
    throw new Error('Не удалось открыть хранилище Windows. Запустите сервер из исходной учётной записи.');
  }
}
export function protect(data: object) {
  return dpapi(Buffer.from(JSON.stringify(data)).toString('base64'), 'Protect');
}
export function unprotect<T>(blob: string): T {
  return JSON.parse(Buffer.from(dpapi(blob, 'Unprotect'), 'base64').toString('utf8'));
}
