import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ServerConfig } from './config.js';
import type { SecureEndpoint } from './secureEndpoint.js';

export interface LiveKitRuntime {
  process: ChildProcess;
  stop: () => Promise<void>;
}

export function resolveLiveKitBinary(baseDir: string): string {
  if (process.argv.includes('--embedded') && process.send && process.env.SPOKE_MEDIA_EXE) {
    return process.env.SPOKE_MEDIA_EXE;
  }
  const candidates = [
    path.join(baseDir, 'bin', 'livekit-server.exe'),
    path.join(baseDir, 'livekit-server.exe'),
    path.join(baseDir, '..', 'bin', 'livekit-server.exe'),
  ];

  for (const file of candidates) {
    if (fs.existsSync(file)) {
      return file;
    }
  }

  throw new Error(
    `livekit-server.exe не найден. Проверены пути:\n${candidates.map((c) => `  - ${c}`).join('\n')}`,
  );
}

export function buildLiveKitYaml(config: ServerConfig, nodeIp: string, turn?: SecureEndpoint['turn'], lan?: string): string {
  // Always enable loopback candidate so the host PC can connect via 127.0.0.1 even if the home router lacks NAT Hairpinning
  return [
    `port: ${config.livekitPort}`,
    `bind_addresses:`,
    `  - "127.0.0.1"`,
    `rtc:`,
    `  tcp_port: ${config.tcpPort}`,
    `  udp_port: ${config.udpPort}`,
    `  use_external_ip: false`,
    `  node_ip: "${nodeIp}"`,
    `  enable_loopback_candidate: true`,
    ...(lan ? [
      '  advertise_internal_ip: true',
      '  ips:',
      '    includes: ' + JSON.stringify([...lan.split(',').map(ip => ip + '/32'), '127.0.0.0/8']),
    ] : []),
    ...(nodeIp.startsWith('127.') ? ['  ips:', '    includes: ["127.0.0.0/8"]'] : []),
    ...(turn ? [
      'turn:',
      '  enabled: true',
      '  udp_port: 0',
      `  tls_port: ${turn.internalPort ?? turn.port}`,
      `  domain: ${JSON.stringify(turn.domain)}`,
      ...(turn.internalPort ? [
        '  bind_addresses: ["127.0.0.1"]',
        '  external_tls: true',
      ] : [
        `  cert_file: ${JSON.stringify(turn.certFile)}`,
        `  key_file: ${JSON.stringify(turn.keyFile)}`,
      ]),
    ] : []),
    `keys:`,
    `  ${JSON.stringify(config.apiKey)}: ${JSON.stringify(config.apiSecret)}`,
    `room:`,
    `  auto_create: true`,
    `  empty_timeout: 300`,
    `  max_participants: 32`,
    `logging:`,
    `  level: warn`,
    '',
  ].join('\n');
}

export async function startLiveKitServer(
  baseDir: string,
  config: ServerConfig,
  nodeIp: string,
  turn?: SecureEndpoint['turn'],
  lan?: string,
): Promise<LiveKitRuntime> {
  const binPath = resolveLiveKitBinary(baseDir);
  const child = spawn(binPath, [], {
    cwd: baseDir,
    env: { ...process.env, LIVEKIT_CONFIG: buildLiveKitYaml(config, nodeIp, turn, lan) },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  child.stdout?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (text) {
      for (const line of text.split(/\r?\n/)) {
        if (line.includes('ERROR') || line.includes('FATAL') || line.includes('starting LiveKit')) {
          console.log(`[LiveKit] ${line}`);
        }
      }
    }
  });

  let skipCpuStack = false;
  child.stderr?.on('data', (chunk: Buffer) => {
    const text = chunk.toString('utf8').trim();
    if (!text) return;
    for (const line of text.split(/\r?\n/)) {
      if (line.includes('hwstats/cpu_null.go') || line.includes('CPU monitoring unsupported on current platform')) {
        skipCpuStack = true;
        continue;
      }
      if (skipCpuStack) {
        if (line.startsWith('\t') || line.startsWith('github.com/') || line.startsWith('main.') || line.startsWith('runtime.')) {
          continue;
        }
        skipCpuStack = false;
      }
      console.error(`[LiveKit] ${line}`);
    }
  });

  // Wait until LiveKit HTTP endpoint responds (up to 10s)
  const startedAt = Date.now();
  let ready = false;
  let earlyExitCode: number | null = null;
  let spawnFailure: Error | undefined;
  child.once('error', (err) => { spawnFailure = err; });

  child.once('exit', (code) => {
    earlyExitCode = code ?? 1;
  });

  while (Date.now() - startedAt < 10_000) {
    if (spawnFailure) throw spawnFailure;
    if (earlyExitCode !== null) {
      throw new Error(`livekit-server.exe завершился при старте с кодом ${earlyExitCode}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${config.livekitPort}/`, {
        signal: AbortSignal.timeout(500),
      });
      if (res.ok && (await res.text()).trim() === 'OK') {
        ready = true;
        break;
      }
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }

  if (!ready) {
    child.kill();
    throw new Error(`LiveKit не поднялся на порту ${config.livekitPort} за 10 секунд.`);
  }

  const stop = async (): Promise<void> => {
    if (child.killed || child.exitCode !== null) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
        resolve();
      }, 2500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try {
        child.kill('SIGTERM');
      } catch {
        clearTimeout(timer);
        resolve();
      }
    });
  };

  return { process: child, stop };
}

// Keep the coordinator and the lobby alive while the local SFU restarts.
export async function superviseLiveKit(
  base: string, config: ServerConfig, nodeIp: string, turn?: SecureEndpoint['turn'], lan?: string,
) {
  const start = () => startLiveKitServer(base, config, nodeIp, turn, lan);
  let current = await start();
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let failures = 0;
  const schedule = () => {
    if (stopping || timer) return;
    const delay = Math.min(20, 2 ** Math.min(failures++, 5));
    console.warn(`[LiveKit] Медиа недоступно. Перезапуск через ${delay} с.`);
    timer = setTimeout(() => {
      timer = undefined;
      pending = start().then(async (child) => {
        if (stopping) return child.stop();
        current = child;
        watch();
        console.log('[LiveKit] Голосовой сервер снова доступен.');
      }).catch((err) => {
        console.error('[LiveKit] Ошибка перезапуска:', err.message);
        schedule();
      });
    }, delay * 1000);
  };
  const watch = () => {
    const since = Date.now();
    if (current.process.exitCode !== null || current.process.signalCode) return schedule();
    current.process.once('exit', () => {
      if (Date.now() - since > 60_000) failures = 0;
      schedule();
    });
  };
  watch();
  return {
    restart() {
      if (!stopping && !timer && !pending) current.process.kill();
      else if (!stopping && !timer) void pending?.then(() => current.process.kill());
    },
    online: () => !stopping && !timer && current.process.exitCode === null && !current.process.signalCode,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await current.stop();
      await pending;
    },
  };
}
