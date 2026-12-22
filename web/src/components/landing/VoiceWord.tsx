import { useState } from 'react';
import { Word } from '@/components/brand/Word';
import { strands, useVoiceCanvas } from '@/lib/voice';

/** Twice the headline's half-distance over its thickness; both are fixed by the outline. */
const LINE_SHARE = 0.0173 / 0.1343;

function drawLine(context: CanvasRenderingContext2D, width: number, height: number, phase: number, level: number) {
  const thickness = height * LINE_SHARE;
  const dot = thickness * (1 - 0.55 * Math.min(1, level * 3));
  const reach = (height - dot) / 2;
  const count = Math.ceil(width / (thickness * 0.5));
  context.beginPath();
  for (let i = 0; i <= count; i++) {
    const x = (i / count) * width;
    for (const y of strands((2 * i) / count - 1, phase, level, 4 + width / 260)) {
      context.moveTo(x + dot / 2, height / 2 + y * reach);
      context.arc(x, height / 2 + y * reach, dot / 2, 0, 2 * Math.PI);
    }
  }
  context.fill();
}

/** The name, for a positioned `.word` parent whose full width its headline crosses. While `recording`, its headline braids with the voice and the letters wait to be written. */
export function VoiceWord({ recording, waiting }: { recording: boolean; waiting: boolean }) {
  const [resting, setResting] = useState(true);
  if (recording && resting) setResting(false);
  const canvasRef = useVoiceCanvas(recording, drawLine, () => setResting(true));

  return (
    <>
      <div className="grid w-(--word) *:col-start-1 *:row-start-1">
        <Word className="w-full text-rule" />
        <Word className={`word-ink w-full text-voice ${waiting ? 'opacity-0' : ''}`} written={!waiting} />
      </div>
      <div className="word-line" hidden={!resting} />
      <canvas ref={canvasRef} className={`word-canvas ${resting ? 'invisible' : ''}`} aria-hidden="true" />
    </>
  );
}
