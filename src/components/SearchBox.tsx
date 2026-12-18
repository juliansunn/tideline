'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { coordLabel } from '@/lib/format';
import { exploreHref } from '@/lib/lastSpot';
import { kmApprox, loadCatalog, parseCoords, searchLocal, type Place } from '@/lib/places';

const NEAR_KM = 300; // catalog hits this close lead; farther ones follow the geocoder's

/** onPick: handle the chosen place yourself (e.g. fly the camera there) instead of opening it in a new view.
 *  near: where the user is looking; results close to it rank first. */
export default function SearchBox({ autoFocus = false, onPick, near, placeholder = 'Search a beach, town, harbor or lat,lon', label = 'Search places', className = '' }: {
  autoFocus?: boolean; onPick?: (p: Place) => void; near?: () => { lat: number; lon: number } | null; placeholder?: string; label?: string; className?: string;
}) {
  const router = useRouter();
  const listId = useId();
  const [q, setQ] = useState('');
  const [local, setLocal] = useState<Place[]>([]);
  const [remote, setRemote] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const nearRef = useRef(near);
  nearRef.current = near;
  const [here, setHere] = useState<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    const query = q.trim();
    let stale = false;
    if (!query) {
      setLocal([]);
      setRemote([]);
      return;
    }
    const coords = parseCoords(query);
    if (coords) {
      setLocal([{ name: coordLabel(coords.lat, coords.lon), detail: 'Coordinates', ...coords, kind: 'place' }]);
      setRemote([]);
      return;
    }
    const at = nearRef.current?.() ?? undefined;
    setHere(at ?? null);
    searchLocal(query, 8, at).then((r) => !stale && setLocal(r));
    // Worldwide geocoder (Photon, built for type-ahead). A short debounce skips
    // mid-word keystrokes; the previous results stay up until new ones land, and
    // a newer keystroke aborts the older request.
    const ac = new AbortController();
    const timer = query.length >= 2 ? setTimeout(async () => {
      setBusy(true);
      try {
        const { geocode } = await import('@/data/geocode');
        const results = await geocode(query, { near: at, signal: ac.signal });
        if (!stale) setRemote(results.map((r) => ({ ...r, kind: 'place' as const })));
      } catch {
        if (!stale && !ac.signal.aborted) setRemote([]);
      } finally {
        if (!stale) setBusy(false);
      }
    }, 150) : undefined;
    return () => {
      stale = true;
      clearTimeout(timer);
      ac.abort();
    };
  }, [q]);

  useEffect(() => {
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  // Nearby catalog hits (tide stations, buoys) lead, then the geocoder's places
  // (already ranked by closeness), then far-off catalog hits.
  const close = here ? local.filter((p) => kmApprox(here, p) < NEAR_KM) : local;
  const far = here ? local.filter((p) => kmApprox(here, p) >= NEAR_KM) : [];
  const results = [...close.slice(0, 4), ...remote.slice(0, 6), ...far.slice(0, 2)].slice(0, 9);
  const go = (p: Place) => {
    setOpen(false);
    setQ('');
    if (onPick) return onPick(p);
    router.push(exploreHref(p.lat, p.lon, p.kind === 'place' && p.detail !== 'Coordinates' ? p.name : undefined));
  };

  return (
    <div className={`search ${className}`.trim()} ref={box}>
      <input
        type="search"
        placeholder={placeholder}
        aria-label={label}
        role="combobox"
        aria-expanded={open && results.length > 0}
        aria-controls={listId}
        autoFocus={autoFocus}
        value={q}
        onFocus={() => {
          setOpen(true);
          loadCatalog();
          void import('@/data/geocode').then((g) => g.warmGeocoder());
        }}
        onChange={(e) => {
          setQ(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, results.length - 1));
          else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
          else if (e.key === 'Enter' && results[active]) go(results[active]);
          else if (e.key === 'Escape') setOpen(false);
          else return;
          e.preventDefault();
        }}
      />
      {open && q.trim() && (
        <ul className="search-results" id={listId} role="listbox">
          {results.map((p, i) => (
            <li key={`${p.kind}-${p.lat}-${p.lon}-${i}`} role="option" aria-selected={i === active}
              onPointerEnter={() => setActive(i)} onClick={() => go(p)}>
              <span className={`kind kind-${p.kind}`} aria-hidden />
              <span className="name">{p.name}</span>
              <span className="detail">{p.detail}</span>
            </li>
          ))}
          {!results.length && <li className="empty">{busy ? 'Searching…' : 'No matches yet'}</li>}
        </ul>
      )}
    </div>
  );
}
