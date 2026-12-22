import { useEffect, useRef, useSyncExternalStore } from 'react';

const RISE_MS = 60;
const FALL_MS = 180;
const SILENT = 0.02;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

export function useReducedMotion() {
  return useSyncExternalStore(
    (notify) => {
      reducedMotion.addEventListener('change', notify);
      return () => reducedMotion.removeEventListener('change', notify);
    },
    () => reducedMotion.matches,
  );
}

/** A made-up voice, 0 to 1: phrases of syllables with a breath between them. */
function speechLevel(ms: number) {
  const within = (ms / 1000) % 2.4;
  if (within > 2) return 0;
  return 0.35 + 0.65 * Math.sin((Math.PI * within) / 2) * (0.55 + 0.45 * Math.sin(2 * Math.PI * 3.6 * within));
}

/** Heights (-1 to 1) of the two braided strands at `u` (-1 to 1 across the field). */
export function strands(u: number, phase: number, level: number, twist: number): [number, number] {
  const swell = level * Math.cos((u * Math.PI) / 2);
  return [swell * Math.sin(phase + twist * u), 0.8 * swell * Math.sin(phase * 0.77 - 1.3 * twist * u + 2)];
}

type Draw = (context: CanvasRenderingContext2D, width: number, height: number, phase: number, level: number) => void;

/**
 * Attach the returned ref to a canvas to paint the voice while `active`. After that the level falls, `onRest` runs and
 * painting stops, so an idle page never repaints. Reduced motion holds one frame. `draw` must be a stable function.
 */
export function useVoiceCanvas(active: boolean, draw: Draw, onRest?: () => void) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const state = useRef({ level: 0, phase: 0 });
  const restRef = useRef(onRest);
  const reduced = useReducedMotion();
  useEffect(() => {
    restRef.current = onRest;
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context) return undefined;
    const voice = state.current;

    const paint = () => {
      const scale = Math.min(2, window.devicePixelRatio || 1);
      const { clientWidth: width, clientHeight: height } = canvas;
      const [backingWidth, backingHeight] = [Math.round(width * scale), Math.round(height * scale)];
      if (canvas.width !== backingWidth || canvas.height !== backingHeight) {
        canvas.width = backingWidth;
        canvas.height = backingHeight;
      }
      context.setTransform(scale, 0, 0, scale, 0, 0);
      context.clearRect(0, 0, width, height);
      context.fillStyle = getComputedStyle(canvas).color;
      draw(context, width, height, voice.phase, voice.level);
    };

    if (reduced) {
      voice.level = active ? 0.7 : 0;
      voice.phase = 1;
      paint();
      if (!active) restRef.current?.();
      return undefined;
    }
    // Also reached when recording ended before a frame ran, as in a background tab.
    if (!active && voice.level === 0) {
      restRef.current?.();
      return undefined;
    }

    const startedAt = performance.now();
    let last = startedAt;
    let raf = requestAnimationFrame(function frame(now) {
      const elapsed = Math.max(0, Math.min(64, now - last));
      last = now;
      const target = active ? speechLevel(now - startedAt) : 0;
      voice.level += (target - voice.level) * (1 - Math.exp(-elapsed / (target > voice.level ? RISE_MS : FALL_MS)));
      voice.phase += ((2 + 5 * voice.level) * elapsed) / 1000;
      if (!active && voice.level < SILENT) voice.level = 0;
      paint();
      if (!active && voice.level === 0) restRef.current?.();
      else raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [active, draw, reduced]);

  return canvasRef;
}
