import { HistoryPoint, SLLineRoute, SLStop, SLVehicle } from '../types';

export interface StopPassageInfo {
  time: string;
  stopped: boolean;
  duration?: string;
  departureTime?: string;
  stopName?: string;
}

export interface MergedTripEvent {
  stopId: string;
  stopName: string;
  stopped: boolean;
  isReglering: boolean;
  delay?: number;
  actualArrival: string | null;
  actualDeparture: string | null;
  scheduledArrival?: string | null;
  scheduledDeparture?: string | null;
  ts?: number;
  source?: 'server' | 'trail';
}

const stockholmTimeFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
});

function formatTsStockholm(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  try {
    return stockholmTimeFormatter.format(new Date(ts));
  } catch {
    return new Date(ts).toLocaleTimeString('sv-SE');
  }
}

function toSec(t: string | number | null | undefined): number | null {
  if (t === null || t === undefined) return null;
  if (typeof t === 'number') return Number.isFinite(t) ? t : null;
  if (typeof t !== 'string' || !t.includes(':')) return null;
  const parts = t.split(':');
  const hRaw = Number(parts[0]);
  const m = Number(parts[1]) || 0;
  const s = Number(parts[2]) || 0;
  if (Number.isNaN(hRaw)) return null;
  const h = hRaw >= 24 ? hRaw - 24 : hRaw;
  return h * 3600 + m * 60 + s;
}

function formatTimeString(t: string | number | null | undefined): string {
  if (t === null || t === undefined) return '';
  if (typeof t === 'string') return t;
  let h = Math.floor(t / 3600) % 24;
  if (h < 0) h += 24;
  const m = Math.floor((t % 3600) / 60);
  const sec = Math.floor(t % 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${sec.toString().padStart(2, '0')}`;
}

function getMeters(p1lat: number, p1lng: number, p2lat: number, p2lng: number): number {
  const R = 6371e3;
  const dLat = ((p2lat - p1lat) * Math.PI) / 180;
  const dLon = ((p2lng - p1lng) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((p1lat * Math.PI) / 180) *
      Math.cos((p2lat * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeName(name?: string): string {
  return (name || '').trim().toLowerCase();
}

function parsePointMs(pt: HistoryPoint): number | null {
  if (typeof pt.ts === 'number' && Number.isFinite(pt.ts)) return pt.ts;
  if (pt.time) {
    const parsed = new Date(pt.time).getTime();
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function computeStopDuration(arr: string | number | null | undefined, dep: string | number | null | undefined): number {
  const arrSec = toSec(arr);
  const depSec = toSec(dep);
  if (arrSec === null || depSec === null) return 0;
  let durationSec = depSec - arrSec;
  if (durationSec < -43200) durationSec += 86400;
  return durationSec > 0 ? durationSec : 0;
}

function formatDuration(durationSec: number): string {
  if (durationSec <= 0) return '';
  const mins = Math.floor(durationSec / 60);
  const secs = Math.round(durationSec % 60);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

/**
 * Computes both map stop passages (for green/orange markers & popups) and the
 * chronological list of driven stops for the vehicle sidebar by merging server
 * stop_events with GPS trail-derived stop passages.
 */
export function computeStopPassagesAndEvents(
  selectedVehicle: SLVehicle | null,
  selectedRoutes: SLLineRoute[],
  history: HistoryPoint[],
  serverTripEvents: any[]
): {
  stopPassages: Map<string, StopPassageInfo>;
  mergedTripEvents: MergedTripEvent[];
} {
  const passages = new Map<string, StopPassageInfo>();
  const rawServerEvents = Array.isArray(serverTripEvents) ? serverTripEvents : [];

  if (!selectedVehicle || (selectedRoutes.length === 0 && rawServerEvents.length === 0)) {
    return { stopPassages: passages, mergedTripEvents: [] };
  }

  // Scope trail-derived stop detection to the selected vehicle's own route when available
  const matchingRoutes = selectedRoutes.filter(
    (r) =>
      (selectedVehicle.line && (r.id === selectedVehicle.line || r.line === selectedVehicle.line))
  );
  const vehicleRoutes = matchingRoutes.length > 0 ? matchingRoutes : selectedRoutes;

  // Build quick lookup of route stops by id and normalized name for isReglering & names
  const routeStopById = new Map<string, SLStop>();
  const routeStopByName = new Map<string, SLStop>();
  for (const route of vehicleRoutes) {
    for (const stop of route.stops || []) {
      routeStopById.set(String(stop.id), stop);
      const norm = normalizeName(stop.name);
      if (norm && !routeStopByName.has(norm)) {
        routeStopByName.set(norm, stop);
      }
    }
  }

  // Index server events by stopId and normalized stopName
  const serverById = new Map<string, any>();
  const serverByName = new Map<string, any>();
  const mergedList: MergedTripEvent[] = [];

  for (const ev of rawServerEvents) {
    const stopIdStr = String(ev.stopId ?? ev.s ?? '');
    if (!stopIdStr) continue;

    const routeStop = routeStopById.get(stopIdStr) || routeStopByName.get(normalizeName(ev.stopName || ev.dn));
    const stopName = ev.stopName || ev.dn || routeStop?.name || '';
    const normName = normalizeName(stopName);

    const arrStr = ev.actualArrival ? formatTimeString(ev.actualArrival) : ev.aa != null ? formatTimeString(ev.aa) : null;
    const depStr = ev.actualDeparture ? formatTimeString(ev.actualDeparture) : ev.ad != null ? formatTimeString(ev.ad) : null;
    const durationSec = computeStopDuration(arrStr, depStr);
    const isStopped = Boolean(ev.stopped ?? ev.st) || durationSec >= 25;

    // isReglering strictly comes from the route stop metadata when available
    const isReglering = routeStop ? Boolean(routeStop.isReglering) : Boolean(ev.isReglering ?? ev.reg);

    const normalizedEvent: MergedTripEvent = {
      stopId: stopIdStr,
      stopName,
      stopped: isStopped,
      isReglering,
      delay: ev.delay,
      actualArrival: arrStr,
      actualDeparture: depStr || arrStr,
      scheduledArrival: ev.scheduledArrival ?? null,
      scheduledDeparture: ev.scheduledDeparture ?? null,
      ts: typeof ev.ts === 'number' && Number.isFinite(ev.ts) ? ev.ts : undefined,
      source: 'server'
    };

    serverById.set(stopIdStr, normalizedEvent);
    if (normName) serverByName.set(normName, normalizedEvent);
    mergedList.push(normalizedEvent);
  }

  const seenTrailStopIds = new Set<string>();
  const seenTrailStopNames = new Set<string>();

  // Evaluate stops on vehicleRoutes for both map passages and missing sidebar events
  for (const route of vehicleRoutes) {
    const threshold = route.agency === 'WAAB' ? 120 : 65;

    for (const stop of route.stops || []) {
      const stopIdStr = String(stop.id);
      const normName = normalizeName(stop.name);

      // 1. Check if server already recorded this stop (by ID or opposite-platform stop name)
      const serverEv = serverById.get(stopIdStr) || (normName ? serverByName.get(normName) : undefined);
      if (serverEv) {
        const durationSec = computeStopDuration(serverEv.actualArrival, serverEv.actualDeparture);
        const passageObj: StopPassageInfo = {
          time: serverEv.actualArrival || '',
          stopped: serverEv.stopped,
          duration: serverEv.stopped ? formatDuration(durationSec) : '',
          departureTime: serverEv.actualDeparture || undefined,
          stopName: stop.name
        };
        passages.set(stop.id, passageObj);
        passages.set(stopIdStr, passageObj);
        continue;
      }

      if (history.length === 0) continue;

      // 2. Fallback: derive passage directly from the vehicle's GPS trail
      let closestPt: HistoryPoint | null = null;
      let minDist = Infinity;
      const insidePoints: HistoryPoint[] = [];

      for (const pt of history) {
        const d = getMeters(pt.lat, pt.lng, stop.lat, stop.lng);
        if (d <= threshold) {
          insidePoints.push(pt);
        }
        if (d < minDist) {
          minDist = d;
          closestPt = pt;
        }
      }

      let derivedPassage: StopPassageInfo | null = null;
      let derivedEvent: MergedTripEvent | null = null;

      if (insidePoints.length > 0) {
        const firstPt = insidePoints[0];
        const lastPt = insidePoints[insidePoints.length - 1];
        const firstMs = parsePointMs(firstPt);
        const lastMs = parsePointMs(lastPt);
        const passageTime = firstPt.time || formatTsStockholm(firstMs ?? undefined);
        const lastTime = lastPt.time || formatTsStockholm(lastMs ?? undefined);

        let stopped = false;
        let durationStr = '';
        let departureTime: string | undefined = undefined;

        if (insidePoints.length >= 2 && firstMs !== null && lastMs !== null) {
          const diffSeconds = Math.abs(Math.round((lastMs - firstMs) / 1000));
          if (diffSeconds >= 25) {
            stopped = true;
            departureTime = lastTime || undefined;
            durationStr = formatDuration(diffSeconds);
          }
        }

        if (!stopped) {
          stopped = insidePoints.some((pt) => (pt.speed != null ? pt.speed < 3.0 : false));
        }

        const eventDelay = lastPt.delay ?? firstPt.delay;

        derivedPassage = {
          time: passageTime,
          stopped,
          duration: durationStr,
          departureTime,
          stopName: stop.name
        };

        derivedEvent = {
          stopId: stopIdStr,
          stopName: stop.name,
          stopped,
          isReglering: Boolean(stop.isReglering),
          delay: eventDelay,
          actualArrival: passageTime || null,
          actualDeparture: departureTime || lastTime || passageTime || null,
          ts: firstMs ?? undefined,
          source: 'trail'
        };
      } else if (minDist < threshold + 15 && closestPt) {
        const closestMs = parsePointMs(closestPt);
        const passageTime = closestPt.time || formatTsStockholm(closestMs ?? undefined);
        const stopped = closestPt.speed != null ? closestPt.speed < 3.0 : false;

        derivedPassage = {
          time: passageTime,
          stopped,
          stopName: stop.name
        };

        derivedEvent = {
          stopId: stopIdStr,
          stopName: stop.name,
          stopped,
          isReglering: Boolean(stop.isReglering),
          delay: closestPt.delay,
          actualArrival: passageTime || null,
          actualDeparture: passageTime || null,
          ts: closestMs ?? undefined,
          source: 'trail'
        };
      }

      if (derivedPassage) {
        passages.set(stop.id, derivedPassage);
        passages.set(stopIdStr, derivedPassage);
      }

      if (
        derivedEvent &&
        !seenTrailStopIds.has(stopIdStr) &&
        (!normName || !seenTrailStopNames.has(normName))
      ) {
        seenTrailStopIds.add(stopIdStr);
        if (normName) seenTrailStopNames.add(normName);
        mergedList.push(derivedEvent);
      }
    }
  }

  // Sort mergedTripEvents chronologically (oldest -> newest) so sidebars reversing it show latest first
  const referenceTs = history.length > 0 ? parsePointMs(history[history.length - 1]) : Date.now();
  const getSortKey = (ev: MergedTripEvent): number => {
    if (typeof ev.ts === 'number' && Number.isFinite(ev.ts)) return ev.ts;
    const sec = toSec(ev.actualArrival || ev.actualDeparture);
    if (sec === null) return 0;
    // Anchor time-of-day to referenceTs handling midnight wrap cleanly
    const ref = referenceTs || Date.now();
    const refDate = new Date(ref);
    const refStockholm = formatTsStockholm(ref);
    const refSec = toSec(refStockholm) ?? 0;
    let deltaSec = sec - refSec;
    if (deltaSec > 43200) deltaSec -= 86400;
    else if (deltaSec < -43200) deltaSec += 86400;
    return refDate.getTime() + deltaSec * 1000;
  };

  mergedList.sort((a, b) => getSortKey(a) - getSortKey(b));

  return { stopPassages: passages, mergedTripEvents: mergedList };
}
