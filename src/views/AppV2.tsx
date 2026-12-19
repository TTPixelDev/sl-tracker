import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { RefreshCw } from 'lucide-react';
import { slService } from '../services/slService';
import { SLVehicle, SLLineRoute, SLStop, HistoryPoint } from '../types';
import LiveMap from '../components/LiveMap';
import { NavbarV2 } from '../components/v2/NavbarV2';
import { LineChipsBar } from '../components/v2/LineChipsBar';
import { VehicleSidebar } from '../components/v2/VehicleSidebar';
import { computeStopPassagesAndEvents } from '../utils/stopPassages';
import L from 'leaflet';

export default function AppV2() {
  const [loading, setLoading] = useState(true);

  // Map style: standard (detailed) or minimal (sleek). Default off/minimal unless saved
  const [mapStyle, setMapStyle] = useState<'standard' | 'minimal'>(() => {
    try {
      const saved = localStorage.getItem('sl_mapStyle');
      if (saved === 'standard' || saved === 'minimal') return saved;
    } catch (e) {}
    return 'minimal';
  });

  useEffect(() => {
    try {
      localStorage.setItem('sl_mapStyle', mapStyle);
    } catch (e) {}
  }, [mapStyle]);

  // Agency: SL or WAAB
  const [agency, setAgency] = useState<'SL' | 'WAAB'>(() => {
    const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    const a = params.get('agency');
    return a === 'WAAB' ? 'WAAB' : 'SL';
  });

  // Show all vehicles toggle (default off/false unless saved in localStorage)
  const [showAll, setShowAll] = useState(() => {
    try {
      const saved = localStorage.getItem('sl_showAll');
      if (saved !== null) return saved === 'true';
    } catch (e) {}
    return false;
  });

  useEffect(() => {
    try {
      localStorage.setItem('sl_showAll', String(showAll));
    } catch (e) {}
  }, [showAll]);

  // Auto-follow vehicle (default off/false unless saved in localStorage)
  const [isFollowingVehicle, setIsFollowingVehicle] = useState(() => {
    try {
      const saved = localStorage.getItem('sl_isFollowingVehicle');
      if (saved !== null) return saved === 'true';
    } catch (e) {}
    return false;
  });

  useEffect(() => {
    try {
      localStorage.setItem('sl_isFollowingVehicle', String(isFollowingVehicle));
    } catch (e) {}
  }, [isFollowingVehicle]);

  // Data state
  const [vehicles, setVehicles] = useState<SLVehicle[]>([]);
  const [selectedVehicleId, setSelectedVehicleId] = useState<string | null>(null);
  const [selectedRoutes, setSelectedRoutes] = useState<SLLineRoute[]>([]);
  const [activeStop, setActiveStop] = useState<SLStop | null>(null);
  const [mapConfig, setMapConfig] = useState<any>({ center: [59.3293, 18.0686], zoom: 12 });
  const [routeManifest, setRouteManifest] = useState<Map<string, any>>(new Map());
  const [history, setHistory] = useState<HistoryPoint[]>([]);
  const [tripEvents, setTripEvents] = useState<any[]>([]);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const activeTripIdRef = useRef<string | null>(null);
  const lastHistoryFetchRef = useRef<number>(0);
  const currentTripIdRef = useRef<string | null>(null);

  // Initialize data and load URL parameters
  useEffect(() => {
    (async () => {
      await slService.initialize();
      const m = await slService.getManifest();
      setRouteManifest(new Map(m.map((x: any) => [x.id, x])));

      const updatedDate = await slService.getLastUpdated();
      if (updatedDate) setLastUpdated(updatedDate);

      const params = new URLSearchParams(window.location.search);
      const linesParam = params.get('lines');
      const stopParam = params.get('stop');
      const vehicleParam = params.get('vehicle');
      const urlAgency = params.get('agency') || 'SL';

      if (linesParam) {
        const lineNamesOrIds = linesParam.split(',');
        const loadedRoutes: SLLineRoute[] = [];
        for (const item of lineNamesOrIds) {
          let targetRouteId = item;
          const matched = m.find((x: any) => x.line === item && x.agency === urlAgency) ||
                          m.find((x: any) => x.line === item);
          if (matched) {
            targetRouteId = matched.id;
          }
          const r = await slService.getLineRoute(targetRouteId);
          if (r) loadedRoutes.push(r);
        }
        if (loadedRoutes.length > 0) {
          setSelectedRoutes(loadedRoutes);
          const b = L.latLngBounds(loadedRoutes.flatMap(route => route.path));
          setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b });
        }
      }

      if (stopParam) {
        const s = await slService.getStopInfo(stopParam);
        if (s) {
          setActiveStop(s);
          if (!linesParam) {
            setMapConfig({ center: [s.lat, s.lng], zoom: 16 });
          }
        }
      }

      if (vehicleParam) {
        setSelectedVehicleId(vehicleParam);
      }

      setLoading(false);
    })();
  }, []);

  // Resolve short vehicleNumber from URL to full vehicle ID
  useEffect(() => {
    if (selectedVehicleId && vehicles.length > 0) {
      const matched = vehicles.find(v => v.vehicleNumber === selectedVehicleId || v.id === selectedVehicleId);
      if (matched && matched.id !== selectedVehicleId) {
        setSelectedVehicleId(matched.id);
      }
    }
  }, [vehicles, selectedVehicleId]);

  // Update document title
  useEffect(() => {
    let newTitle = 'SL Tracker';
    if (selectedRoutes.length > 0 && selectedVehicleId) {
      const linesStr = selectedRoutes.map(r => r.line || r.id).join(', ');
      const matchedVehicle = vehicles.find(v => v.id === selectedVehicleId);
      const vId = matchedVehicle ? matchedVehicle.vehicleNumber : selectedVehicleId;
      newTitle = `SL Tracker - Linje ${linesStr} Vagn ${vId}`;
    } else if (selectedRoutes.length > 0) {
      const linesStr = selectedRoutes.map(r => r.line || r.id).join(', ');
      newTitle = `SL Tracker - Linje ${linesStr}`;
    } else if (selectedVehicleId) {
      const matchedVehicle = vehicles.find(v => v.id === selectedVehicleId);
      const vId = matchedVehicle ? matchedVehicle.vehicleNumber : selectedVehicleId;
      newTitle = `SL Tracker - Vagn ${vId}`;
    }
    document.title = newTitle;
  }, [selectedRoutes, selectedVehicleId, vehicles]);

  // Sync state to URL query parameters
  useEffect(() => {
    if (loading) return;
    const params = new URLSearchParams(window.location.search);

    params.set('agency', agency);
    params.delete('view');

    if (selectedRoutes.length > 0) {
      params.set('lines', selectedRoutes.map(r => r.line || r.id).join(','));
    } else {
      params.delete('lines');
    }

    if (activeStop) {
      params.set('stop', activeStop.id);
    } else {
      params.delete('stop');
    }

    if (selectedVehicleId) {
      const matchedVehicle = vehicles.find(v => v.id === selectedVehicleId);
      const displayVehicleId = matchedVehicle ? matchedVehicle.vehicleNumber : selectedVehicleId;
      params.set('vehicle', displayVehicleId);
    } else {
      params.delete('vehicle');
    }

    params.delete('hDate');
    params.delete('hTime');
    params.delete('hLine');
    params.delete('hStop');

    const newUrl = `${window.location.pathname}?${params.toString()}`;
    window.history.replaceState({}, '', newUrl);
  }, [agency, selectedRoutes, activeStop, selectedVehicleId, vehicles, loading]);

  // Reset selection on agency switch
  const prevAgencyRef = useRef(agency);
  useEffect(() => {
    if (prevAgencyRef.current !== agency) {
      prevAgencyRef.current = agency;
      setSelectedVehicleId(null);
      setSelectedRoutes([]);
      setActiveStop(null);
      setHistory([]);
      setTripEvents([]);
      setMapConfig({
        center: agency === 'WAAB' ? [59.35, 18.65] : [59.3293, 18.0686],
        zoom: agency === 'WAAB' ? 10 : 12
      });
    }
  }, [agency]);

  // Live vehicles poller (pure real-time from Trafiklab)
  useEffect(() => {
    if (loading) return;
    const fetchData = async () => {
      const v = await slService.getLiveVehicles(agency);
      setVehicles(v);
    };
    fetchData();
    const interval = setInterval(fetchData, 3000);
    return () => clearInterval(interval);
  }, [loading, agency]);

  // Route auto-loader for selected vehicle
  useEffect(() => {
    if (selectedVehicleId) {
      const v = vehicles.find(x => x.id === selectedVehicleId);
      if (v && v.line && !selectedRoutes.some(r => r.id === v.line)) {
        slService.getLineRoute(v.line).then((r: any) => {
          if (r) {
            setSelectedRoutes(prev => prev.some(pr => pr.id === r.id) ? prev : [...prev, r]);
          }
        });
      }
    }
  }, [selectedVehicleId, vehicles, selectedRoutes]);

  // Poll vehicle trail and stop events for currently selected vehicle
  const selectedVehicleTripId = useMemo(() => {
    if (!selectedVehicleId) return null;
    return vehicles.find(x => x.id === selectedVehicleId)?.tripId || null;
  }, [selectedVehicleId, vehicles]);

  useEffect(() => {
    if (!selectedVehicleId || !selectedVehicleTripId) {
      setHistory([]);
      setTripEvents([]);
      activeTripIdRef.current = null;
      return;
    }

    const tripId = selectedVehicleTripId;
    activeTripIdRef.current = tripId;

    let isMounted = true;
    const fetchTrailAndEvents = async () => {
      try {
        const [hist, events] = await Promise.all([
          slService.getVehicleHistory(tripId),
          slService.getTripEvents(tripId)
        ]);
        if (isMounted) {
          setHistory(hist);
          setTripEvents(events);
        }
      } catch (err) {
        console.warn("Kunde inte hämta spår/händelser för vald buss:", err);
      }
    };

    fetchTrailAndEvents();
    const interval = setInterval(fetchTrailAndEvents, 3500);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [selectedVehicleId, selectedVehicleTripId]);

  const selectedVehicleObj = useMemo(() => {
    if (!selectedVehicleId) return null;
    return vehicles.find(v => v.id === selectedVehicleId) || null;
  }, [selectedVehicleId, vehicles]);

  // Calculated stop passages & merged driven stops (server events + GPS trail fallback)
  const { stopPassages, mergedTripEvents } = useMemo(
    () => computeStopPassagesAndEvents(selectedVehicleObj, selectedRoutes, history, tripEvents),
    [selectedVehicleObj, selectedRoutes, history, tripEvents]
  );

  // Helper to get default map config (restores panning to overview)
  const getDefaultMapConfig = useCallback(() => ({
    center: (agency === 'WAAB' ? [59.35, 18.65] : [59.3293, 18.0686]) as [number, number],
    zoom: agency === 'WAAB' ? 10 : 12,
    bounds: undefined,
    timestamp: Date.now()
  }), [agency]);

  // Handler: Select a line from search
  const handleSelectRoute = async (routeId: string) => {
    setSelectedVehicleId(null);
    if (selectedRoutes.some(r => r.id === routeId)) return;

    const r = await slService.getLineRoute(routeId);
    if (r) {
      const newRoutes = [...selectedRoutes, r];
      setSelectedRoutes(newRoutes);
      setActiveStop(null);
      const b = L.latLngBounds(newRoutes.flatMap(route => route.path));
      setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b, timestamp: Date.now() });
    }
  };

  // Handler: Select a stop from search (preserves vehicle marking!)
  const handleSelectStop = (stop: SLStop) => {
    setIsFollowingVehicle(false);
    setActiveStop(stop);
    setMapConfig({ center: [stop.lat, stop.lng], zoom: 16, bounds: undefined, timestamp: Date.now() });
  };

  // Handler: Deselect / remove active stop search (restores panning, preserves vehicle!)
  const handleRemoveStop = () => {
    setActiveStop(null);
    if (selectedVehicleId) {
      const v = vehicles.find(veh => veh.id === selectedVehicleId);
      if (v) {
        setIsFollowingVehicle(true);
        setMapConfig({ center: [v.lat, v.lng], zoom: 14, bounds: undefined, timestamp: Date.now() });
        return;
      }
    }
    if (selectedRoutes.length > 0) {
      const b = L.latLngBounds(selectedRoutes.flatMap(route => route.path));
      setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b, timestamp: Date.now() });
    } else {
      setMapConfig(getDefaultMapConfig());
    }
  };

  // Handler: Select a vehicle (e.g. from 4-digit search or map click)
  const handleSelectVehicle = async (v: SLVehicle, routeId: string) => {
    setSelectedVehicleId(null);

    if (!selectedRoutes.some(r => r.id === routeId)) {
      const r = await slService.getLineRoute(routeId);
      if (r) {
        setSelectedRoutes(prev => [...prev, r]);
        const b = L.latLngBounds(r.path);
        setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b, timestamp: Date.now() });
      }
    } else {
      setMapConfig({ center: [v.lat, v.lng], zoom: 14, bounds: undefined, timestamp: Date.now() });
    }

    setTimeout(() => setSelectedVehicleId(v.id), 50);
  };

  // Handler: Remove route (restores panning)
  const handleRemoveRoute = (routeId: string) => {
    const updated = selectedRoutes.filter(r => r.id !== routeId);
    setSelectedRoutes(updated);
    if (updated.length === 0) {
      setSelectedVehicleId(null);
      setActiveStop(null);
      activeTripIdRef.current = null;
      setMapConfig(getDefaultMapConfig());
    } else {
      const b = L.latLngBounds(updated.flatMap(route => route.path));
      setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b, timestamp: Date.now() });
    }
  };

  // Handler: Clear all routes, stops, and vehicle selection (restores panning)
  const handleClearAll = () => {
    setSelectedRoutes([]);
    setSelectedVehicleId(null);
    setActiveStop(null);
    activeTripIdRef.current = null;
    setMapConfig(getDefaultMapConfig());
  };

  // Map click handler: Deselecting active stop or vehicle (restores panning)
  const handleMapClick = () => {
    if (activeStop) {
      // If a stop was active, clicking map deselects the stop and restores panning
      handleRemoveStop();
    } else if (selectedVehicleId) {
      setSelectedVehicleId(null);
      if (selectedRoutes.length > 0) {
        const b = L.latLngBounds(selectedRoutes.flatMap(route => route.path));
        setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b, timestamp: Date.now() });
      } else {
        setMapConfig(getDefaultMapConfig());
      }
    }
  };

  if (loading) {
    return (
      <div className="h-screen flex flex-col items-center justify-center bg-slate-900 text-white">
        <RefreshCw className="w-10 h-10 animate-spin text-blue-500 mb-4" />
        <span className="font-semibold text-sm">Laddar SL Tracker v2...</span>
      </div>
    );
  }

  return (
    <div className="relative w-full h-screen flex flex-col overflow-hidden bg-slate-950 text-white">
      {/* Top Navbar */}
      <NavbarV2
        agency={agency}
        onAgencyChange={setAgency}
        showAll={showAll}
        onToggleShowAll={setShowAll}
        mapStyle={mapStyle}
        onToggleMapStyle={setMapStyle}
        isFollowingVehicle={isFollowingVehicle}
        onToggleFollow={() => setIsFollowingVehicle(prev => !prev)}
        onSelectRoute={handleSelectRoute}
        onSelectStop={handleSelectStop}
        onSelectVehicle={handleSelectVehicle}
        selectedRoutes={selectedRoutes}
        vehicles={vehicles}
        lastUpdated={lastUpdated}
      />

      {/* Selected line chips bar directly below navbar */}
      <LineChipsBar
        selectedRoutes={selectedRoutes}
        onRemoveRoute={handleRemoveRoute}
        onClearAll={handleClearAll}
        vehicles={vehicles}
        activeStop={activeStop}
        onRemoveStop={handleRemoveStop}
      />

      {/* Docked Left Sidebar for Vehicle & Driven Stops */}
      {selectedVehicleObj && (
        <VehicleSidebar
          vehicle={selectedVehicleObj}
          lineShortName={routeManifest.get(selectedVehicleObj.line || '')?.line || '?'}
          tripEvents={mergedTripEvents}
          onClose={() => {
            setSelectedVehicleId(null);
            if (selectedRoutes.length > 0) {
              const b = L.latLngBounds(selectedRoutes.flatMap(route => route.path));
              setMapConfig({ center: [b.getCenter().lat, b.getCenter().lng], zoom: 12, bounds: b });
            } else if (!activeStop) {
              setMapConfig(getDefaultMapConfig());
            }
          }}
          selectedRoutes={selectedRoutes}
          isFollowingVehicle={isFollowingVehicle}
          onToggleFollow={() => setIsFollowingVehicle(prev => !prev)}
        />
      )}

      {/* Interactive Live Map */}
      <div className="flex-1 w-full h-full pt-14">
        <LiveMap
          mapStyle={mapStyle}
          vehicles={vehicles}
          showAll={showAll}
          selectedRoutes={selectedRoutes}
          selectedVehicleId={selectedVehicleId}
          setSelectedVehicleId={setSelectedVehicleId}
          routeManifest={routeManifest}
          mapConfig={mapConfig}
          activeStop={activeStop}
          setActiveStop={setActiveStop}
          stopPassages={stopPassages}
          history={history}
          tripEvents={mergedTripEvents}
          isFollowingVehicle={isFollowingVehicle}
          onMapClick={handleMapClick}
        />
      </div>
    </div>
  );
}
