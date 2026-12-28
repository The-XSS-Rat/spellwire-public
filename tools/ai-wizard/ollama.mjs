// Talking to the local model (Ollama). One question at a time: the model serves one answer at a time anyway.
// The wizard's spells go first: a prompter line that has not started yet gives way to a spell that is waiting.

export function makeLlm(base) {
  let chain = Promise.resolve();
  let spellsWaiting = 0;

  /** One streamed chat. onText gets the whole answer so far every time more arrives. */
  async function ask(model, messages, onText, { ms = 240000, predict = 500, temperature = 0.8, penalty = undefined } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), ms);
    try {
      const r = await fetch(`${base}/api/chat`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ model, messages, stream: true, keep_alive: '30m', options: { temperature, num_predict: predict, num_ctx: 4096, ...(penalty ? { repeat_penalty: penalty } : {}) } }),
      });
      if (!r.ok || !r.body) throw new Error(`Ollama answered ${r.status}`);
      const dec = new TextDecoder();
      let text = '', buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          const j = JSON.parse(line);
          if (j.error) throw new Error(String(j.error));
          if (j.message?.content) { text += j.message.content; onText(text); }
        }
      }
      return text;
    } finally { clearTimeout(timer); }
  }

  const queued = (job) => { const run = chain.then(job, job); chain = run.catch(() => undefined); return run; };

  return {
    /** A spell for the wizard: waits its turn, and is never skipped. */
    spell(model, messages, onText, opts) {
      spellsWaiting++;
      return queued(() => { spellsWaiting--; return ask(model, messages, onText, opts); });
    },
    /** A line for the prompter: null when a spell is waiting, because the show does not wait for its commentary. */
    line(model, messages, opts) {
      return queued(() => (spellsWaiting > 0 ? null : ask(model, messages, () => {}, { predict: 90, ms: 60000, temperature: 1, penalty: 1.25, ...opts })));
    },
    /** The models this Ollama has. Empty when it does not answer. */
    async models() {
      try {
        const r = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(4000) });
        return ((await r.json()).models ?? []).map((m) => String(m.name));
      } catch { return []; }
    },
  };
}

export const hasModel = (names, model) => names.includes(model) || names.includes(`${model}:latest`);
