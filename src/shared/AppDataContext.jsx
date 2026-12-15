import React, { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api';

const AppDataContext = createContext(null);
const emptyProfile = { name: '', role: '', firm: '', license: '', email: '' };

export function AppDataProvider({ children, session }) {
  const [source, setSource] = useState(null);
  const [sourceError, setSourceError] = useState(null);
  const [clients, setClients] = useState(null);
  const [benchmark, setBenchmark] = useState(null);
  const [prefetchDone, setPrefetchDone] = useState(false);
  const profileKey = 'decisionforge_preparer_profile:' + session.tenant;
  const [profile, setProfile] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(profileKey));
      return typeof saved?.name === 'string' ? saved : emptyProfile;
    } catch {
      return emptyProfile;
    }
  });

  const bigqueryAvailable = Boolean(session?.demo_mode) || session?.bigquery_available !== false;
  const preferredSource = bigqueryAvailable ? undefined : 'local';

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    Promise.all([api.getClients(signal, preferredSource), api.getBenchmark(signal), api.getHealth(signal)]).then(([list, timing, health]) => {
      if (signal.aborted) return;
      setSource(health.source || list.source || (health.error ? null : 'live'));
      setSourceError(list.error);
      setClients(list.data);
      setBenchmark(timing.data);
      setPrefetchDone(true);
    });
    return () => controller.abort();
  }, [preferredSource]);

  const updateProfile = newProfile => {
    localStorage.setItem(profileKey, JSON.stringify(newProfile));
    setProfile(newProfile);
  };

  return <AppDataContext.Provider value={{ source, sourceError, clients, setClients, benchmark,
    prefetchDone, profile, updateProfile, session, bigqueryAvailable }}>
    {children}
  </AppDataContext.Provider>;
}

export function useAppData() {
  return useContext(AppDataContext);
}
