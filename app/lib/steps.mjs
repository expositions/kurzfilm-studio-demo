// The five pipeline steps: what each subagent is told, which tools it gets.
import { z } from 'zod';
import { tool, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { renderFilm, analyzeFilm, extractFrames } from '../../plugin/server/render.mjs';
export { STEP_DEFS, stepPrompt } from '../../plugin/server/prompts.mjs';

const jpeg = (data) => ({ type: 'image', data, mimeType: 'image/jpeg' });

/** In-process tools for the render and check steps. */
export function stepMcp(key, { dir, onProgress, signal, onFilm }) {
  if (key === 'render') {
    return {
      studio: createSdkMcpServer({
        name: 'studio',
        timeout: 15 * 60 * 1000,
        tools: [
          tool('render_film', 'Prüft film.html im Arbeitsordner, rendert alle Frames und kodiert film.mp4. Liefert Fehler oder vier Kontrollbilder zurück.', {},
            async () => {
              const res = await renderFilm({ dir, signal, onFrame: onProgress });
              if (!res.ok) return { content: [{ type: 'text', text: `Rendern fehlgeschlagen:\n${res.errors.join('\n')}` }], isError: true };
              await onFilm?.(res.meta);
              const d = res.meta.duration;
              const frames = await extractFrames(dir, [0.1, 0.35, 0.6, 0.9].map((f) => +(d * f).toFixed(2)));
              return {
                content: [
                  { type: 'text', text: `OK: ${res.frames} Frames gerendert (${d} s, ${res.meta.width}×${res.meta.height}, ${res.meta.fps} fps).${res.errors.length ? `\nWarnungen: ${res.errors.join('; ')}` : ''}\nKontrollbilder bei ${frames.map((f) => f.t + ' s').join(', ')}:` },
                  ...frames.map((f) => jpeg(f.data)),
                ],
              };
            }),
        ],
      }),
    };
  }
  if (key === 'framecheck') {
    return {
      studio: createSdkMcpServer({
        name: 'studio',
        tools: [
          tool('analyze_film', 'Automatische Analyse von film.mp4 (schwarze Frames, Standbilder, Metadaten) und Kontaktabzüge aller Frames als Bilder.', {},
            async () => {
              const r = await analyzeFilm(dir);
              if (!r.ok) return { content: [{ type: 'text', text: r.report }], isError: true };
              return { content: [{ type: 'text', text: r.report }, ...r.images.map((i) => jpeg(i.data))] };
            }),
          tool('inspect_frames', 'Holt einzelne Frames von film.mp4 in voller Auflösung (max. 8 Zeitpunkte in Sekunden).', { times: z.array(z.number()).min(1).max(8) },
            async ({ times }) => {
              const frames = await extractFrames(dir, times);
              return { content: frames.flatMap((f) => [{ type: 'text', text: `Frame bei ${f.t} s:` }, jpeg(f.data)]) };
            }),
        ],
      }),
    };
  }
  return undefined;
}
