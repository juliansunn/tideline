'use client';

import { useEffect, useRef, useState } from 'react';
import { preload } from 'react-dom';
import dynamic from 'next/dynamic';
import { focusTile } from './tiles';
import { FirstView } from './firstView';
import type { Scene } from '../sim/scene';
import '@/lib/diagnostics'; // start timing requests from the first script, before the viewer loads

const Viewer = dynamic(() => import('../components/Viewer'), { ssr: false });

type Props = { lat: number; lon: number; name?: string };

export default function StreamViewer(props: Props) {
  const { lat, lon } = props;
  const tile = focusTile(lat, lon, 11);
  for (const href of [tile.photo, tile.height, focusTile(lat, lon, 13).photo])
    preload(href, { as: 'fetch', crossOrigin: 'anonymous', fetchPriority: 'high' });
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [generation, restart] = useState(0);
  const first = useRef<FirstView | null>(null);
  useEffect(() => {
    if (!canvas.current) return;
    const view = (first.current = new FirstView(canvas.current, lat, lon));
    return () => {
      view.dispose();
      first.current = null;
    };
  }, [lat, lon, generation]);
  useEffect(() => {
    // gpuOnly deliberately frees CPU copies. Recreate the simulation and
    // streamed meshes after restore instead of uploading detached buffers.
    function restored(event: Event) {
      if (event.target !== document.getElementById('scene')) return;
      setReady(false);
      restart((n) => n + 1);
    }
    document.addEventListener('webglcontextrestored', restored, true);
    return () => document.removeEventListener('webglcontextrestored', restored, true);
  }, []);
  function connect(scene: Scene) {
    first.current?.connect(scene);
  }
  function reveal() {
    first.current?.dispose();
    first.current = null;
    setReady(true);
  }
  return (
    <>
      <Viewer key={generation} {...props} stream={{ connect, reveal }} />
      {!ready && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 6, background: '#101d26' }}>
          <canvas
            ref={canvas}
            aria-label="Explore terrain"
            style={{ width: '100%', height: '100%', touchAction: 'none' }}
          />
          <div
            role="status"
            style={{
              position: 'absolute',
              left: 16,
              bottom: 16,
              borderRadius: 16,
              background: '#071821dc',
              color: 'white',
              padding: '7px 14px',
              fontSize: 13,
              pointerEvents: 'none',
            }}
          >
            {props.name || `${lat.toFixed(4)}, ${lon.toFixed(4)}`} · Loading terrain and live conditions…
          </div>
        </div>
      )}
    </>
  );
}
