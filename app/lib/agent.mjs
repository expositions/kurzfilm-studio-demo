// Runs one subagent (one pipeline step) on the Claude Agent SDK and turns its
// message stream into small UI events. Supports live injection of user
// messages, model switching and hard abort while the agent is running.
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { outsidePath } from '../../plugin/server/paths.mjs';

export const MODELS = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5',
  fable: 'claude-fable-5-2',
};
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

const FILE_TOOLS = new Set(['Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep']);

const STATUS_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string', enum: ['done', 'failed', 'rework'] },
    summary: { type: 'string' },
    issues: { type: 'array', items: { type: 'string' } },
  },
  required: ['status', 'summary', 'issues'],
  additionalProperties: false,
};

function short(v, n = 400) {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

function toolLabel(name, input) {
  if (!input || typeof input !== 'object') input = {};
  const n = String(name || '').replace(/^mcp__studio__/, '');
  if (typeof input.file_path === 'string') return `${n} ${path.basename(input.file_path)}`;
  if (input.query) return `${n} „${input.query}“`;
  if (input.url) return `${n} ${input.url}`;
  if (input.pattern) return `${n} ${input.pattern}`;
  if (Array.isArray(input.times)) return `${n} @ ${input.times.join(', ')} s`;
  return n;
}

/**
 * @returns {{ done: Promise<object>, send(text): boolean, abort(): void, setModel(key): Promise<void> }}
 */
export function runAgent({
  prompt, systemPrompt, model, effort, maxTurns, cwd,
  tools = [], mcpServers, emit, schema = STATUS_SCHEMA,
}) {
  const abortController = new AbortController();
  const queue = [prompt];
  let wake = null;
  let closed = false;
  let q;

  async function* input() {
    while (true) {
      while (queue.length) {
        const text = queue.shift();
        yield { type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null };
      }
      if (closed) return;
      await new Promise((r) => (wake = r));
      wake = null;
    }
  }
  const close = () => { closed = true; wake?.(); };

  const root = path.resolve(cwd);
  const mcpNames = Object.keys(mcpServers || {});

  async function canUseTool(name, inp) {
    if (name.startsWith('mcp__')) {
      if (mcpNames.some((s) => name.startsWith(`mcp__${s}__`))) return { behavior: 'allow', updatedInput: inp };
      return { behavior: 'deny', message: 'Tool not available in this step.' };
    }
    if (!tools.includes(name)) return { behavior: 'deny', message: `${name} is not available in this step.` };
    if (FILE_TOOLS.has(name)) {
      // file_path/path and absolute or "../" Glob patterns, symlinks resolved
      const bad = outsidePath(root, name, inp, root);
      if (bad) {
        emit({ kind: 'denied', text: `Zugriff außerhalb des Arbeitsordners blockiert: ${short(bad, 200)}` });
        return { behavior: 'deny', message: 'Only files inside the working directory may be used.' };
      }
    }
    return { behavior: 'allow', updatedInput: inp };
  }

  const done = (async () => {
    let final = null;
    let cost = 0;
    let usage = { input: 0, output: 0 };
    const t0 = Date.now();
    try {
      q = query({
        prompt: input(),
        options: {
          model: Object.hasOwn(MODELS, model) ? MODELS[model] : model,
          effort,
          thinking: { type: 'adaptive', display: 'summarized' },
          maxTurns,
          cwd: root,
          systemPrompt,
          tools,
          mcpServers,
          canUseTool,
          permissionMode: 'default',
          settingSources: [],
          persistSession: false,
          includePartialMessages: true,
          abortController,
          outputFormat: { type: 'json_schema', schema },
        },
      });
      emit({ kind: 'status', text: `Agent gestartet · ${model} · Effort ${effort} · max. ${maxTurns} Züge` });
      for await (const m of q) {
        if (m.type === 'stream_event') {
          const ev = m.event;
          if (ev?.type === 'content_block_delta') {
            if (ev.delta?.type === 'text_delta') emit({ kind: 'delta', stream: 'text', text: ev.delta.text }, true);
            else if (ev.delta?.type === 'thinking_delta') emit({ kind: 'delta', stream: 'thinking', text: ev.delta.thinking }, true);
          } else if (ev?.type === 'message_delta' && ev.usage) {
            emit({ kind: 'usage', output: ev.usage.output_tokens }, true);
          }
        } else if (m.type === 'assistant') {
          const u = m.message?.usage;
          if (u) {
            usage.input += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
            usage.output += u.output_tokens || 0;
          }
          for (const b of m.message?.content || []) {
            if (b.type === 'text' && b.text.trim()) emit({ kind: 'text', text: b.text });
            else if (b.type === 'thinking' && b.thinking?.trim()) emit({ kind: 'thinking', text: b.thinking });
            else if (b.type === 'tool_use' && b.name !== 'StructuredOutput') emit({ kind: 'tool', id: b.id, name: b.name, label: toolLabel(b.name, b.input), input: short(b.input, 600) });
          }
          emit({ kind: 'tokens', usage: { ...usage } }, true);
        } else if (m.type === 'user' && Array.isArray(m.message?.content)) {
          for (const b of m.message.content) {
            if (b.type !== 'tool_result') continue;
            const text = Array.isArray(b.content)
              ? b.content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n')
              : String(b.content ?? '');
            emit({ kind: 'tool_result', id: b.tool_use_id, error: !!b.is_error, text: short(text, 700) });
          }
        } else if (m.type === 'system' && m.subtype === 'api_retry') {
          emit({ kind: 'status', text: 'API-Wiederholung …' });
        } else if (m.type === 'result') {
          cost = m.total_cost_usd ?? cost;
          if (m.subtype === 'success') {
            final = m.structured_output || { status: 'done', summary: m.result || '', issues: [] };
          } else {
            final = { status: 'failed', summary: `Agent beendet: ${m.subtype}`, issues: m.errors || [] };
          }
          emit({ kind: 'cost', cost }, true);
          if (!queue.length && !(m.queued_turn_count > 0)) close();
        }
      }
    } catch (err) {
      if (abortController.signal.aborted) {
        final = { status: 'stopped', summary: 'Vom Regisseur gestoppt', issues: [] };
      } else {
        // the stack trace goes to the server log only, not into the UI/state.json
        process.stderr.write(`[kurzfilm-agent] ${err?.stack || err}\n`);
        final = { status: 'failed', summary: `Fehler: ${String(err?.message || err).slice(0, 500)}`, issues: [] };
      }
    } finally {
      close();
    }
    if (!final) final = { status: 'failed', summary: 'Agent lieferte kein Ergebnis', issues: [] };
    return { ...final, cost, usage, durationMs: Date.now() - t0 };
  })();

  return {
    done,
    send(text) {
      if (closed) return false;
      queue.push(text);
      wake?.();
      emit({ kind: 'user', text });
      return true;
    },
    abort() { abortController.abort(); close(); },
    async setModel(key) {
      if (!Object.hasOwn(MODELS, key)) throw new Error(`Unbekanntes Modell ${key}`);
      await q?.setModel(MODELS[key]);
      emit({ kind: 'status', text: `Modell gewechselt auf ${key}` });
    },
  };
}
