// Pulls fresh jobs on request: reads every company site and job board right now and sends the
// list back to the browser, which keeps it. Nothing is saved on the server or in the repository,
// so no scheduled check is needed. POST {}  Open to anyone using the dashboard, with a per-visitor limit.
import { readFile } from 'node:fs/promises';
import { guard } from '../lib/guard.js';
import { fetchCompanyJobs } from '../crawler/adapters.js';
import { runCheck } from '../crawler/check.js';
import { boardSources } from '../crawler/boards.js';

export const config = { maxDuration: 300 };
const AT_ONCE = 8; // company sites read side by side, so a pull takes a minute or two, not ten

const readJson = async (rel, fallback) => {
  try { return JSON.parse(await readFile(new URL(rel, import.meta.url), 'utf8')); } catch { return fallback; }
};

export async function pullJobs({ companies, profile, cache, prev, env, fetchJobs = fetchCompanyJobs, boards = boardSources(env), now = new Date() }) {
  // Read all company sites first, a few at a time, then let the usual check work from the answers.
  const answers = new Map();
  const queue = companies.filter((c) => !c.skip && !c.manual);
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      try { answers.set(c.id, { ok: await fetchJobs(c, cache) }); } catch (err) { answers.set(c.id, { err }); }
    }
  }));
  return runCheck({
    companies, profile, prev, cache, boards, env, now,
    fetchJobs: async (c) => { const a = answers.get(c.id); if (!a) throw new Error('Not read'); if (a.err) throw a.err; return a.ok; },
    pause: () => new Promise((r) => setTimeout(r, 250)),
  });
}

export default async function handler(req, res) {
  const body = await guard(req, res, { maxBody: 200, open: true, key: 'pull', limit: 6 });
  if (!body) return;
  const profile = await readJson('../data/profile.json', null);
  const list = await readJson('../data/companies.json', null);
  if (!profile || !Array.isArray(list?.companies)) return res.status(500).json({ error: 'The company list could not be read.' });
  const cache = await readJson('../data/ats-cache.json', {});
  const prev = await readJson('../public/data/jobs.json', { jobs: [] });
  try {
    const out = await pullJobs({ companies: list.companies, profile, cache, prev, env: process.env });
    return res.status(200).json(out);
  } catch (err) {
    console.error('pull: failed', err?.name || 'error');
    return res.status(502).json({ error: 'The pull did not finish. The last list is still shown.' });
  }
}
