import type { Route, TransportMode } from '../types';

export function retryDelay(failures: number, random = Math.random()) {
  const ms = Math.min(20_000, 1000 * 2 ** Math.min(5, Math.max(0, failures)));
  return Math.round(ms * (0.85 + random * 0.3));
}

export function routesFor(mode: TransportMode, relay: string | null, preferTcp = false): Route[] {
  const routes: Route[] = mode === 'tcp' ? ['tcp'] : preferTcp ? ['tcp', 'auto'] : ['auto', 'tcp'];
  if (relay) routes.push('relay');
  return routes;
}

export function routeLabel(route: Route) {
  return route === 'relay' ? 'TURN/TLS' : route === 'tcp' ? 'TCP' : 'UDP или TCP';
}

export function cleanIce(config: RTCConfiguration, route: Route, relay: string | null): RTCConfiguration {
  const iceServers: RTCIceServer[] = [];
  if (route === 'relay' && relay) {
    for (const server of config.iceServers || []) {
      const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
      const accepted = urls.filter(url => {
        const lower = url.toLowerCase();
        // Embedded LiveKit advertises port 443 even behind a local TLS terminator.
        // Only reuse credentials for the exact hostname announced by this server.
        return /^turns:[a-z0-9.-]+:\d{1,5}(\?transport=tcp)?$/.test(lower) &&
          lower.split(':')[1] === relay.split(':')[1];
      });
      if (accepted.length && server.username && server.credential) {
        iceServers.push({ ...server, urls: [relay] });
      }
    }
  }
  return { ...config, iceServers, iceTransportPolicy: route === 'relay' ? 'relay' : 'all' };
}

export function selectedPath(report: RTCStatsReport) {
  const pairs: any[] = [];
  let selected: any;
  report.forEach(stat => {
    if (stat.type === 'transport' && stat.selectedCandidatePairId) selected = report.get(stat.selectedCandidatePairId);
    if (stat.type === 'candidate-pair' && stat.state === 'succeeded' && (stat.nominated || stat.selected)) pairs.push(stat);
  });
  const pair = selected || (pairs.length === 1 ? pairs[0] : undefined);
  const local = pair && report.get(pair.localCandidateId);
  const remote = pair && report.get(pair.remoteCandidateId);
  const proto = String(local?.protocol || remote?.protocol || '').toUpperCase();
  const protocol: 'UDP' | 'TCP' | 'TURN/TLS' | '—' =
    local?.candidateType === 'relay' && (local.relayProtocol === 'tls' || local.url?.startsWith('turns:'))
      ? 'TURN/TLS' : proto === 'TCP' || proto === 'UDP' ? proto : '—';
  return {
    protocol,
    rttMs: typeof pair?.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null,
  };
}

export function shouldRetryVoice(state: string | undefined, busy: boolean, manualLeave: boolean) {
  return !manualLeave && !busy && (state === undefined || state === 'disconnected');
}
