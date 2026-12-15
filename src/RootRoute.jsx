import { lazy, startTransition, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { parseEntryRoute } from './shared/routes.mjs';
import { brand } from './shared/brand.mjs';

const LandingPage = lazy(() => import('./features/landing/LandingPage.jsx'));
const PublicPages = lazy(() => import('./features/landing/PublicPages.jsx'));
const StaffWorkspace = lazy(() => import('./StaffWorkspace.jsx'));
const ClientIntake = lazy(() => import('./features/imports/ClientIntake.jsx'));
const Documentation = lazy(() => import('./features/docs/Documentation.jsx'));

function publicLocation(url) {
  const { surface } = parseEntryRoute(url.pathname, url.hash);
  return surface === 'landing' || surface === 'public' || surface === 'documentation';
}

function useLocation() {
  const [entry, setEntry] = useState(() => ({ url: new URL(window.location.href) }));
  const committed = useRef(entry);
  const scrollPositions = useRef(new Map());
  const nextKey = useRef(0);

  useLayoutEffect(() => {
    committed.current = entry;
    if (entry.scroll === undefined) return;
    if (entry.focus) document.querySelector('main')?.focus({ preventScroll: true });
    window.scrollTo({ top: entry.scroll, behavior: 'instant' });
  }, [entry]);

  useEffect(() => {
    const history = window.history;
    const originalRestoration = history.scrollRestoration;
    const keyName = 'finagentPublicEntry';
    const makeKey = () => performance.timeOrigin + ':' + ++nextKey.current;

    function rememberEntry() {
      let key = history.state?.[keyName];
      if (key === undefined || !scrollPositions.current.has(key)) {
        key = makeKey();
        history.replaceState({ ...history.state, [keyName]: key }, '');
        scrollPositions.current.set(key, window.scrollY);
      }
      return key;
    }

    let key = publicLocation(committed.current.url) ? rememberEntry() : undefined;
    if (key !== undefined) history.scrollRestoration = 'manual';

    function saveScroll() {
      const current = committed.current.url;
      if (key !== undefined && current.pathname === window.location.pathname && current.search === window.location.search) {
        scrollPositions.current.set(key, window.scrollY);
      }
    }

    function syncLocation() {
      const url = new URL(window.location.href);
      const previous = committed.current.url;
      const isPublic = publicLocation(url);
      key = isPublic ? rememberEntry() : undefined;
      history.scrollRestoration = isPublic ? 'manual' : originalRestoration;
      if (isPublic && publicLocation(previous)) {
        const scroll = url.hash ? undefined : scrollPositions.current.get(key);
        startTransition(() => setEntry({ url, scroll }));
      } else {
        setEntry({ url });
      }
    }

    function followLink(event) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = event.target.closest?.('a[href]');
      if (!link || link.dataset.nativeNavigation !== undefined || (link.target && link.target !== '_self') || link.hasAttribute('download')) return;
      const url = new URL(link.href);
      const current = new URL(window.location.href);
      if (url.origin !== current.origin || !publicLocation(current) || !publicLocation(url)) return;
      if (url.pathname === current.pathname && url.search === current.search && url.hash) return;

      event.preventDefault();
      if (url.href === current.href) return;
      saveScroll();
      key = makeKey();
      scrollPositions.current.set(key, 0);
      history.pushState({ [keyName]: key }, '', url);
      startTransition(() => setEntry({ url, scroll: url.hash ? undefined : 0, focus: !url.hash }));
    }

    document.addEventListener('click', followLink);
    window.addEventListener('scroll', saveScroll, { passive: true });
    window.addEventListener('hashchange', syncLocation);
    window.addEventListener('popstate', syncLocation);
    return () => {
      history.scrollRestoration = originalRestoration;
      document.removeEventListener('click', followLink);
      window.removeEventListener('scroll', saveScroll);
      window.removeEventListener('hashchange', syncLocation);
      window.removeEventListener('popstate', syncLocation);
    };
  }, []);

  return entry.url;
}

export default function RootRoute() {
  const location = useLocation();
  const route = parseEntryRoute(location.pathname, location.hash);

  if (route.surface === 'invalid-intake') {
    return <main className="mx-auto max-w-2xl space-y-4 p-5 md:p-10">
      <p className="text-sm font-semibold">{brand.name}</p>
      <h1 className="page-title">Invalid upload link</h1>
      <p role="alert">Ask your firm to send you a new upload link.</p>
    </main>;
  }

  return <Suspense fallback={<main className="df-bootstrap p-5"><p role="status">Loading {brand.name}…</p></main>}>
    {route.surface === 'intake' ? <ClientIntake key={route.token} token={route.token} />
      : route.surface === 'staff' ? <StaffWorkspace />
      : route.surface === 'documentation' ? <Documentation current={route.guide} hash={location.hash} />
      : route.surface === 'public' ? <PublicPages key={route.page} page={route.page} />
      : <LandingPage hash={location.hash} />}
  </Suspense>;
}
