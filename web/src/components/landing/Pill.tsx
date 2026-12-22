import { Mic } from 'lucide-react';
import { strands, useVoiceCanvas } from '@/lib/voice';

const COLUMNS = 15;
const ROWS = 7;
const PITCH = 4;
const DOT = 2;

function drawField(context: CanvasRenderingContext2D, _width: number, _height: number, phase: number, level: number) {
  const middle = (ROWS - 1) / 2;
  for (let column = 0; column < COLUMNS; column++) {
    const [a, b] = strands((2 * column) / (COLUMNS - 1) - 1, phase, level, 2.6);
    for (let row = 0; row < ROWS; row++) {
      const lit = Math.max(0, 1 - Math.abs(row - middle - a * middle), 1 - Math.abs(row - middle - b * middle));
      context.globalAlpha = 0.16 + 0.84 * lit;
      context.fillRect(column * PITCH, row * PITCH, DOT, DOT);
    }
  }
}

/** The desktop recording pill at its real size. Sits on the first writing line of a positioned parent, or the last where there is room. */
export function RecordingPill({ seconds }: { seconds: number }) {
  const canvasRef = useVoiceCanvas(true, drawField);
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0.5 flex justify-center lg:top-auto lg:bottom-1.5">
      <div className="pill flex h-[40px] w-[160px] items-center gap-[10px] pr-[12px] pl-[6px] font-app">
        <span className="pill-glyph flex size-[28px] shrink-0 items-center justify-center">
          <Mic className="size-[14px]" aria-hidden="true" />
        </span>
        <span className="flex flex-1 justify-center">
          <canvas ref={canvasRef} className="h-[26px] w-[58px]" aria-hidden="true" />
        </span>
        <span className="text-[11px] text-app-soft tabular-nums">{`00:${String(seconds).padStart(2, '0')}`}</span>
      </div>
    </div>
  );
}
