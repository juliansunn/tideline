'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { coordLabel } from '@/lib/format';
import { exploreHref } from '@/lib/lastSpot';
import { loadCatalog, parseCoords, searchLocal, type Place } from '@/lib/places';

/** onPick: handle the chosen place yourself (e.g. fly the camera there) instead of opening it in a new view. */
export default function SearchBox({ autoFocus = false, onPick, placeholder = 'Search a beach, town, harbor or lat,lon', label = 'Search places', className = '' }: {
  autoFocus?: boolean; onPick?: (p: Place) => void; placeholder?: string; label?: string; className?: string;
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
    searchLocal(query).then((r) => !stale && setLocal(r));
    // Geocoder fallback, debounced to respect Nominatim's 1 request/second policy.
    const timer = query.length >= 3 ? setTimeout(async () => {
      setBusy(true);
      try {
        const { geocode } = await import('@/data/geocode');
        const results = await geocode(query);
        if (!stale) setRemote(results.map((r) => ({ ...r, kind: 'place' as const })));
      } catch {
        if (!stale) setRemote([]);
      } finally {
        if (!stale) setBusy(false);
      }
    }, 450) : undefined;
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [q]);

  useEffect(() => {
    const close = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, []);

  // Catalog hits are coastal by construction, so they lead; geocoder places follow.
  const results = [...local.slice(0, 5), ...remote.slice(0, 4)].slice(0, 9);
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
