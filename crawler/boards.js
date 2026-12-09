// Job boards. These are a second source, kept separate from the company sites and clearly
// marked on the dashboard. Each board returns: { name, jobs: [{ company, id, title, url, ... }] }.
// Only boards with a public feed meant for this kind of use are read. Two of them need a free key.
import { get, rssItems } from './adapters.js';

const US_OK = /usa|united states|u\.s\.|north america|americas|worldwide|anywhere|global|latam|latin america|caribbean|barbados|^$/i;
const enc = encodeURIComponent;
// Single words find more on the small boards than whole phrases do.
const words = (profile) => profile.boardWords || ['environmental', 'wildlife', 'conservation', 'ecology', 'sustainability', 'permitting', 'biologist', 'gis'];
// Searches for other kinds of remote work. Those results are kept only when they can be done from
// Barbados and pay at least the main floor (see otherRole in analyze.js).
const otherWords = (profile) => profile.otherSearches || [];
const gigWords = (profile) => profile.gigWords || ['environmental consultant', 'biodiversity', 'wildlife', 'conservation', 'environmental and social', 'habitat'];

async function remotive(profile) {
  const jobs = [];
  for (const q of [...new Set([...words(profile), ...otherWords(profile)])]) {
    const data = await get(`https://remotive.com/api/remote-jobs?search=${enc(q)}&limit=60`, { json: true, sameHost: true });
    for (const j of data.jobs || []) {
      if (!US_OK.test(j.candidate_required_location || '')) continue;
      jobs.push({
        company: j.company_name, id: `remotive-${j.id}`, title: j.title, url: j.url, workplaceType: 'remote',
        location: `Remote${j.candidate_required_location ? ' (' + j.candidate_required_location + ')' : ''}`,
        commitment: j.job_type || '', posted: j.publication_date, html: `${j.description || ''} ${j.salary ? 'Salary ' + j.salary : ''}`,
      });
    }
  }
  return jobs;
}

async function jobicy(profile) {
  const jobs = [];
  for (const q of words(profile)) {
    const data = await get(`https://jobicy.com/api/v2/remote-jobs?count=50&geo=usa&tag=${enc(q)}`, { json: true, sameHost: true });
    for (const j of data.jobs || []) {
      const yearly = /year/i.test(j.salaryPeriod || 'yearly') && (j.salaryCurrency || 'USD') === 'USD';
      jobs.push({
        company: j.companyName, id: `jobicy-${j.id}`, title: j.jobTitle, url: j.url, workplaceType: 'remote',
        location: `Remote${j.jobGeo ? ' (' + j.jobGeo + ')' : ''}`, commitment: [].concat(j.jobType || []).join(', '),
        posted: j.pubDate, html: j.jobDescription || j.jobExcerpt || '',
        salary: yearly && j.annualSalaryMin ? { min: Number(j.annualSalaryMin), max: Number(j.annualSalaryMax || j.annualSalaryMin), interval: 'year' } : null,
      });
    }
  }
  return jobs;
}

// One feed of every listing. No key needed.
async function workingNomads() {
  const data = await get('https://www.workingnomads.com/api/exposed_jobs/', { json: true, sameHost: true });
  return (Array.isArray(data) ? data : []).filter((j) => US_OK.test(j.location || '')).map((j) => ({
    company: j.company_name, id: `workingnomads-${String(j.url || '').split('/').filter(Boolean).pop()}`, title: j.title, url: j.url,
    workplaceType: 'remote', location: `Remote${j.location ? ' (' + j.location + ')' : ''}`, posted: j.pub_date, html: j.description || '',
  }));
}

// Himalayas: remote jobs worldwide, each with the countries it is open to. No key needed.
// Its terms ask that jobs link to the listing's own apply link and credit Himalayas, which the
// dashboard does ("From a job board: Himalayas"). An empty country list means worldwide.
const when = (v) => { if (v == null || v === '') return null; const n = Number(v); const d = Number.isFinite(n) ? new Date(n < 1e12 ? n * 1000 : n) : new Date(v); return isNaN(d) ? null : d.toISOString(); };
async function himalayas(profile, env, pause = async () => {}) {
  const jobs = [];
  const seen = new Set();
  for (const q of [...new Set([...words(profile), ...gigWords(profile), ...otherWords(profile)])]) {
    const data = await get(`https://himalayas.app/jobs/api/search?q=${enc(q)}&sort=recent&page=1`, { json: true, sameHost: true });
    for (const j of data.jobs || []) {
      if (!j || seen.has(j.guid)) continue;
      seen.add(j.guid);
      const places = [].concat(j.locationRestrictions || []).map((x) => String(typeof x === 'string' ? x : x?.name || '')).filter(Boolean);
      const us = places.some((x) => /united states|^usa?$/i.test(x));
      const bb = places.some((x) => /barbados/i.test(x));
      if (places.length && !us && !bb) continue; // only open to people in other countries
      const period = String(j.salaryPeriod || 'year').toLowerCase();
      const usd = !j.currency || /usd/i.test(j.currency);
      jobs.push({
        company: j.companyName, id: `himalayas-${j.guid}`, title: j.title, url: j.applicationLink, workplaceType: 'remote',
        location: `Remote (${places.length ? places.slice(0, 6).join(', ') + (places.length > 6 ? ' and more' : '') : 'Worldwide'})`,
        anywhere: !places.length || bb ? true : (us ? false : null),
        commitment: j.employmentType || '', posted: when(j.pubDate), closes: when(j.expiryDate),
        html: j.description || j.excerpt || '',
        salary: usd && j.minSalary ? { min: Number(j.minSalary), max: Number(j.maxSalary || j.minSalary), interval: /hour/.test(period) ? 'hour' : /day/.test(period) ? 'day' : /year|annual/.test(period) ? 'year' : 'other' } : null,
      });
    }
    await pause();
  }
  return jobs.map((j) => (j.salary && j.salary.interval === 'other' ? { ...j, salary: null } : j));
}

// ReliefWeb (run by the UN): international development and conservation jobs and short consultancies,
// many in Latin America and the Caribbean and many in Spanish. Needs RELIEFWEB_APPNAME, a free name
// ReliefWeb approves (apidoc.reliefweb.int). Some are home-based, others are on site in the region.
async function reliefweb(profile, env) {
  const url = `https://api.reliefweb.int/v2/jobs?appname=${enc(env.RELIEFWEB_APPNAME)}`;
  const terms = profile.reliefwebSearch || 'environment OR environmental OR biodiversity OR conservation OR wildlife OR "protected areas" OR "natural resources" OR ambiental OR biodiversidad OR conservación';
  const body = {
    limit: 100, profile: 'full', sort: ['date.created:desc'],
    query: { value: terms, fields: ['title', 'body'] },
    filter: { operator: 'AND', conditions: [{ field: 'type.name', value: ['Consultancy', 'Job'], operator: 'OR' }, { field: 'status', value: 'published' }] },
    fields: { include: ['id', 'title', 'url', 'url_alias', 'date.created', 'date.closing', 'source.name', 'country.name', 'city.name', 'type.name', 'body', 'how_to_apply'] },
  };
  const data = await get(url, { json: true, sameHost: true, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return (data.data || []).map((item) => {
    const j = item.fields || {};
    const text = `${j.body || ''}\n${j.how_to_apply || ''}`;
    const home = /home[- ]based|remote(ly)?\b|teletrabajo|trabajo remoto|a distancia/i.test(`${j.title} ${text.slice(0, 6000)}`);
    const place = [[].concat(j.city || []).map((c) => c.name).join(', '), [].concat(j.country || []).map((c) => c.name).join(', ')].filter(Boolean).join(', ');
    const consult = [].concat(j.type || []).some((t) => /consultan/i.test(t.name || ''));
    return {
      company: [].concat(j.source || [])[0]?.name || 'Organization not named', id: `reliefweb-${item.id || j.id}`, title: j.title,
      url: j.url_alias || j.url || `https://reliefweb.int/job/${item.id}`,
      location: home ? `Home-based${place ? ' (' + place + ')' : ''}` : place, workplaceType: home ? 'remote' : '',
      commitment: consult ? 'Consultancy' : '', gig: consult, posted: j.date?.created, closes: j.date?.closing, text,
    };
  });
}

// We Work Remotely: public RSS feeds, one for every listing and one for each kind of work.
// Its terms ask that listings credit the site and link back, which the dashboard does.
// Titles come as "Company: Job title".
const WWR_FEEDS = ['remote-jobs', 'remote-management-and-finance-jobs', 'remote-sales-and-marketing-jobs', 'remote-customer-support-jobs', 'remote-product-jobs', 'all-other-remote-jobs'];
async function weWorkRemotely(profile, env, pause = async () => {}) {
  const jobs = [];
  const seen = new Set();
  let read = 0, lastErr = null;
  for (const feed of WWR_FEEDS) {
    let xml;
    try { xml = await get(feed === 'remote-jobs' ? 'https://weworkremotely.com/remote-jobs.rss' : `https://weworkremotely.com/categories/${feed}.rss`, { sameHost: true }); read++; }
    catch (err) { lastErr = err; continue; }
    for (const it of rssItems(xml)) {
      const link = it.tag('link') || it.tag('guid');
      const id = (it.tag('guid') || link).split('/').filter(Boolean).pop()?.split('?')[0];
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const region = it.tag('region');
      if (!US_OK.test(region)) continue;
      const full = it.tag('title');
      const cut = full.indexOf(': ');
      jobs.push({
        company: cut > 0 ? full.slice(0, cut) : 'Company not named', id: `wwr-${id}`, title: cut > 0 ? full.slice(cut + 2) : full,
        url: link.replace(/\?utm_[^#]*$/, ''), workplaceType: 'remote', location: `Remote${region ? ' (' + region + ')' : ''}`,
        anywhere: /anywhere in the world|worldwide/i.test(region) ? true : null,
        commitment: it.tag('type'), posted: it.tag('pubDate') ? new Date(it.tag('pubDate')).toISOString() : null,
        closes: it.tag('expires_at') && !isNaN(new Date(it.tag('expires_at'))) ? new Date(it.tag('expires_at')).toISOString() : null,
        html: it.tag('description'),
      });
    }
    await pause();
  }
  if (!read && lastErr) throw lastErr;
  return jobs;
}

// Needs ADZUNA_APP_ID and ADZUNA_APP_KEY (free at developer.adzuna.com).
async function adzuna(profile, env) {
  const jobs = [];
  for (const q of profile.boardSearches || []) {
    const url = `https://api.adzuna.com/v1/api/jobs/us/search/1?app_id=${enc(env.ADZUNA_APP_ID)}&app_key=${enc(env.ADZUNA_APP_KEY)}&results_per_page=50&max_days_old=45&what=${enc(q + ' remote')}`;
    const data = await get(url, { json: true, sameHost: true });
    for (const j of data.results || []) {
      const real = String(j.salary_is_predicted) !== '1' && j.salary_min;
      jobs.push({
        company: j.company?.display_name, id: `adzuna-${j.id}`, title: String(j.title || '').replace(/<[^>]+>/g, ''), url: j.redirect_url,
        location: j.location?.display_name || '', commitment: j.contract_type || '', posted: j.created, html: j.description || '',
        salary: real ? { min: Number(j.salary_min), max: Number(j.salary_max || j.salary_min), interval: 'year' } : null,
      });
    }
  }
  return jobs;
}

// Federal jobs. Needs USAJOBS_KEY and USAJOBS_EMAIL (free at developer.usajobs.gov).
async function usajobs(profile, env) {
  const jobs = [];
  const headers = { Host: 'data.usajobs.gov', 'User-Agent': env.USAJOBS_EMAIL, 'Authorization-Key': env.USAJOBS_KEY };
  for (const q of profile.boardSearches || []) {
    const data = await get(`https://data.usajobs.gov/api/search?ResultsPerPage=50&RemoteIndicator=True&Keyword=${enc(q)}`, { json: true, sameHost: true, headers });
    for (const item of data.SearchResult?.SearchResultItems || []) {
      const j = item.MatchedObjectDescriptor || {};
      const pay = (j.PositionRemuneration || [])[0] || {};
      const yearly = /PA|year/i.test(pay.RateIntervalCode || '');
      const d = j.UserArea?.Details || {};
      jobs.push({
        company: j.OrganizationName || j.DepartmentName, id: `usajobs-${j.PositionID || item.MatchedObjectId}`, title: j.PositionTitle, url: j.PositionURI,
        workplaceType: 'remote', location: `Remote (${j.PositionLocationDisplay || 'United States'})`, posted: j.PublicationStartDate, closes: j.ApplicationCloseDate,
        html: [d.JobSummary, [].concat(d.MajorDuties || []).join(' '), j.QualificationSummary].filter(Boolean).join(' '),
        salary: yearly && pay.MinimumRange ? { min: Number(pay.MinimumRange), max: Number(pay.MaximumRange || pay.MinimumRange), interval: 'year' } : null,
      });
    }
  }
  return jobs;
}

export function boardSources(env = {}) {
  return [
    { name: 'Himalayas', read: himalayas },
    env.RELIEFWEB_APPNAME ? { name: 'ReliefWeb', read: reliefweb } : { name: 'ReliefWeb', off: 'Not set up. Needs a free ReliefWeb app name. It adds international consulting gigs, many in Latin America.' },
    { name: 'Remotive', read: remotive },
    { name: 'We Work Remotely', read: weWorkRemotely },
    { name: 'Jobicy', read: jobicy },
    { name: 'Working Nomads', read: workingNomads },
    env.ADZUNA_APP_ID && env.ADZUNA_APP_KEY ? { name: 'Adzuna', read: adzuna } : { name: 'Adzuna', off: 'Not set up. Needs a free Adzuna key.' },
    env.USAJOBS_KEY && env.USAJOBS_EMAIL ? { name: 'USAJOBS', read: usajobs } : { name: 'USAJOBS', off: 'Not set up. Needs a free USAJOBS key.' },
    // These two have no public feed, and their terms or robots rules don't allow reading them automatically.
    { name: 'Climatebase', off: 'Has no public feed, so it cannot be read automatically. Search it yourself at climatebase.org.' },
    { name: 'Devex', off: 'Has no public feed, and its site does not allow automatic reading. Search it yourself at devex.com/jobs.' },
  ];
}
