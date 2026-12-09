'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const { randomUUID, createHmac, timingSafeEqual } = require('crypto');
const path = require('path');
const fs = require('fs');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https://cdn.shopify.com'],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
    }
  }
}));
app.use(express.json({ limit: '20kb' }));
// Keep the incomplete preview out of search results until real requests can be received.
app.use((req, res, next) => {
  if (process.env.ENABLE_SEARCH_INDEXING !== 'true' || /^\/(?:admin|api|healthz)(?:\/|$)/i.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  next();
});

const requiredLive = () => process.env.ENABLE_LIVE_SUBMISSIONS === 'true'
  && process.env.COMPLIANCE_REVIEW_COMPLETE === 'true'
  && (!!process.env.DATABASE_URL || (!!process.env.LEAD_WEBHOOK_URL && !!process.env.LEAD_WEBHOOK_SECRET));
const config = () => ({
  contactPhone: process.env.CONTACT_PHONE || '443-578-1686',
  contactEmail: process.env.CONTACT_EMAIL || '',
  platformName: 'Licensed Locksmith Finder for Home & Business',
  platformType: 'locksmith_referral',
  serviceRegion: process.env.SERVICE_REGION || 'Harford County, Maryland',
  live: requiredLive(),
  siteUrl: process.env.SITE_URL || ''
});
const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL }) : null;

async function initializeDb() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS service_leads (
      id uuid PRIMARY KEY,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      service_category text NOT NULL,
      job_type text NOT NULL,
      property_type text NOT NULL,
      urgency text NOT NULL,
      zip_code varchar(5) NOT NULL,
      street_address text,
      city text,
      full_name text NOT NULL,
      phone text NOT NULL,
      email text,
      project_details text,
      consent_at timestamptz NOT NULL,
      marketing_opt_in boolean NOT NULL DEFAULT false,
      source text,
      status text NOT NULL DEFAULT 'new',
      assigned_to text NOT NULL DEFAULT 'unassigned',
      notification_status text NOT NULL DEFAULT 'not_configured'
    )
  `);
  await pool.query('CREATE INDEX IF NOT EXISTS service_leads_created_idx ON service_leads (created_at DESC)');
}

// SEO discovery: no invented canonical domain in preview mode.
const baseIndexablePaths = ["/", "/lock-offer.html", "/promotions.html", "/services/locksmith-near-me", "/services/emergency-locksmith", "/services/car-lockout", "/services/house-lockout", "/services/lock-rekeying", "/services/lock-installation", "/services/car-key-replacement", "/services/commercial-locksmith"];
let generatedHarfordPaths = [];
try {
  generatedHarfordPaths = JSON.parse(fs.readFileSync(path.join(__dirname, 'public', 'harford-seo-manifest.json'), 'utf8'));
} catch (err) {
  console.warn('Harford SEO manifest not generated yet:', err.message);
}
const indexablePaths = [...baseIndexablePaths, ...generatedHarfordPaths];
const finderPath = '/harford/harford-county-locksmith-service-areas.html#find-local-service';
app.get('/find-local-service', (req, res) => {
  const { area, job } = req.query;
  if (typeof area !== 'string' || typeof job !== 'string' ||
      !/^[a-z0-9-]{1,80}$/.test(area) || !/^[a-z0-9-]{1,80}$/.test(job)) {
    return res.redirect(finderPath);
  }
  const prefix = `/harford/${area}-${job}-`;
  const destination = generatedHarfordPaths.find(path =>
    path.startsWith(prefix) && /^\d{5}\.html$/.test(path.slice(prefix.length)));
  return res.redirect(destination || finderPath);
});
function publicSiteUrl() {
  const value = process.env.SITE_URL || '';
  try {
    const candidate = new URL(value);
    if (candidate.protocol !== 'https:' || !candidate.hostname || candidate.username || candidate.password) return '';
    return candidate.origin;
  } catch { return ''; }
}
// Public ownership proof for IndexNow on this site's canonical host.
const indexNowKey = '8b81080b3d504aa8985f176b176d5e53';
app.get('/' + indexNowKey + '.txt', (_, res) => res.type('text/plain').send(indexNowKey));
app.use((req, res, next) => {
  const origin = publicSiteUrl();
  if (origin && indexablePaths.includes(req.path)) res.set('Link', '<' + origin + req.path + '>; rel="canonical"');
  next();
});
app.get('/robots.txt', (_, res) => {
  const origin = publicSiteUrl();
  res.set('Cache-Control', 'public, max-age=300, must-revalidate');
  const enabled = process.env.ENABLE_SEARCH_INDEXING === 'true';
  res.type('text/plain; charset=utf-8').send(enabled ? 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /healthz\n'+(origin?'Sitemap: '+origin+'/sitemap.xml\nSitemap: '+origin+'/sitemap-images.xml\n':'') : 'User-agent: *\nDisallow: /\n');
});
const sitemapGroups = {
  'geographic': generatedHarfordPaths,
  'services': baseIndexablePaths.filter(p => p !== '/services/locksmith-near-me'),
  'near-me': baseIndexablePaths.filter(p => p === '/services/locksmith-near-me')
};
const escapeXml = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
app.get('/sitemap.xml', (_, res) => {
  const origin = publicSiteUrl();
  if (!origin || process.env.ENABLE_SEARCH_INDEXING !== 'true') return res.sendStatus(503);
  const links = [...new Set(indexablePaths)].map(p=>'<url><loc>'+escapeXml(origin+p)+'</loc></url>').join('');
  res.set('Cache-Control', 'public, max-age=300, must-revalidate');
  res.type('application/xml; charset=utf-8').send('<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+links+'</urlset>');
});
app.get('/sitemap-images.xml', (_, res) => {
  const origin = publicSiteUrl();
  if (!origin || process.env.ENABLE_SEARCH_INDEXING !== 'true') return res.sendStatus(503);
  const pages = ['/', '/lock-offer.html', '/promotions.html', ...baseIndexablePaths, ...generatedHarfordPaths];
  let ids=[];try{ids=JSON.parse(fs.readFileSync(path.join(__dirname,'public','promotion-manifest.json'),'utf8'));}catch{}
  const promoImages=ids.map(id=>'<image:image><image:loc>'+escapeXml(origin+'/images/promotions/'+id+'.png')+'</image:loc></image:image>').join('');
  const links=[...new Set(pages)].map(p=>'<url><loc>'+escapeXml(origin+p)+'</loc>'+ (p==='/promotions.html'?'':'<image:image><image:loc>'+escapeXml(origin+'/images/lock-installation-20-off.png')+'</image:loc></image:image>')+(p==='/lock-offer.html'?'':promoImages)+'</url>').join('');
  res.set('Cache-Control','public, max-age=300, must-revalidate').type('application/xml; charset=utf-8').send('<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">'+links+'</urlset>');
});
app.get('/sitemap-:group.xml', (req, res) => {
  const origin = publicSiteUrl();
  if (!origin || process.env.ENABLE_SEARCH_INDEXING !== 'true') return res.sendStatus(503);
  if (!Object.hasOwn(sitemapGroups, req.params.group)) return res.sendStatus(404);
  const links = [...new Set(sitemapGroups[req.params.group])].map(p => '<url><loc>'+escapeXml(origin+p)+'</loc></url>').join('');
  res.set('Cache-Control','public, max-age=300, must-revalidate').type('application/xml; charset=utf-8').send('<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+links+'</urlset>');
});

app.get('/healthz', (_, res) => res.json({ status: 'ok' }));
app.get('/api/config', (_, res) => res.json(config()));
const asText = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
const allowedCategories = new Set(['locksmith']);
const allowedJobs = new Set([
  'Car lockout', 'Home lockout', 'Business lockout', 'Rekey locks',
  'Lock replacement / installation', 'Car key replacement', 'Car key programming',
  'Mailbox lock', 'Smart / keypad lock', 'Commercial lock / panic bar',
  'Access control / magnetic lock', 'Safe lockout', 'Other locksmith job'
]);
const allowedUrgencies = new Set(['Emergency / ASAP', 'Today', 'Schedule later']);
const allowedProperties = new Set(['Home', 'Vehicle', 'Office', 'Storefront', 'Other']);
const statuses = new Set(['new', 'contacted', 'booked', 'completed', 'closed']);
const assignments = new Set(['unassigned', 'licensed provider']);

async function notifyLead(lead) {
  const attempts = [];
  if (process.env.LEAD_WEBHOOK_URL) {
    const json = JSON.stringify({ event: 'service.lead.created', lead });
    const headers = { 'content-type': 'application/json' };
    const citywideDispatch = process.env.LEAD_WEBHOOK_URL === 'https://citywide-lead-dispatch.onrender.com/api/public-leads';
    if (citywideDispatch) headers['x-lead-source'] = 'find-me-a-locksmith';
    if (process.env.LEAD_WEBHOOK_SECRET) {
      headers['x-lead-signature'] = createHmac('sha256', process.env.LEAD_WEBHOOK_SECRET).update(json).digest('hex');
    }
    attempts.push(fetch(process.env.LEAD_WEBHOOK_URL, { method: 'POST', headers, body: json, signal: AbortSignal.timeout(7000) })
      .then(async r => {
        if (!r.ok) throw new Error(`Webhook HTTP ${r.status}`);
        if (citywideDispatch) {
          const receipt = await r.json();
          if (!receipt.ok || !receipt.leadId) throw new Error('Missing dispatch receipt');
        }
      }));
  }
  if (process.env.RESEND_API_KEY && process.env.FROM_EMAIL && process.env.DISPATCH_EMAIL) {
    const body = {
      from: process.env.FROM_EMAIL, to: [process.env.DISPATCH_EMAIL],
      subject: `New ${lead.urgency} job: ${lead.jobType} (${lead.zipCode})`,
      text: `New job request (${lead.id})\nCategory: ${lead.serviceCategory}\nJob: ${lead.jobType}\nWhen: ${lead.urgency}\nProperty: ${lead.propertyType}\nCustomer: ${lead.fullName}\nPhone: ${lead.phone}\nEmail: ${lead.email}\nLocation: ${lead.streetAddress}, ${lead.city}, ${lead.zipCode}\nDetails: ${lead.projectDetails}\nSource: ${lead.source}`
    };
    attempts.push(fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify(body), signal: AbortSignal.timeout(7000)
    }).then(r => { if (!r.ok) throw new Error(`Email HTTP ${r.status}`); }));
  }
  if (!attempts.length) return 'not_configured';
  const settled = await Promise.allSettled(attempts);
  const success = settled.some(s => s.status === 'fulfilled');
  if (settled.some(s => s.status === 'rejected')) console.error('Dispatch notification error; inspect alert settings');
  return success ? 'sent' : 'failed';
}

const leadsLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 8, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: 'Too many requests. Please call if your issue is urgent.' } });
app.post('/api/leads', leadsLimiter, async (req, res) => {
  if (!requiredLive()) return res.status(503).json({ error: 'This is a demonstration. Real job requests are not active yet.' });
  const b = req.body || {};
  if (b.companyWebsite) return res.status(202).json({ demo: true }); // bot honeypot
  const lead = {
    id: randomUUID(),
    serviceCategory: asText(b.serviceCategory, 30),
    jobType: asText(b.jobType, 100),
    propertyType: asText(b.propertyType, 30),
    urgency: asText(b.urgency, 30),
    zipCode: asText(b.zipCode, 10),
    streetAddress: asText(b.streetAddress, 180),
    city: asText(b.city, 80),
    fullName: asText(b.fullName, 100),
    phone: asText(b.phone, 35),
    email: asText(b.email, 140),
    projectDetails: asText(b.projectDetails, 1200),
    marketingOptIn: b.marketingOptIn === true,
    source: asText(b.source, 150)
  };
  const digits = lead.phone.replace(/\D/g, '');
  if (!allowedCategories.has(lead.serviceCategory)
      || !allowedJobs.has(lead.jobType) || !allowedUrgencies.has(lead.urgency)
      || !allowedProperties.has(lead.propertyType)
      || !/^\d{5}$/.test(lead.zipCode)
      || !lead.fullName || digits.length < 10 || digits.length > 15
      || (lead.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.email))
      || b.contactConsent !== true) {
    return res.status(400).json({ error: 'Please check your request details and contact permission.' });
  }
  try {
    if (pool) {
      await pool.query(`INSERT INTO service_leads
        (id, service_category, job_type, property_type, urgency, zip_code, street_address, city,
         full_name, phone, email, project_details, consent_at, marketing_opt_in, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now(),$13,$14)`,
        [lead.id, lead.serviceCategory, lead.jobType, lead.propertyType, lead.urgency,
         lead.zipCode, lead.streetAddress, lead.city, lead.fullName, lead.phone,
         lead.email, lead.projectDetails, lead.marketingOptIn, lead.source]);
    }
    const status = await notifyLead(lead);
    if (!pool && status !== 'sent') return res.status(503).json({ error: 'Dispatch is temporarily unavailable. Please call or text 443-578-1686.' });
    if (pool) await pool.query('UPDATE service_leads SET notification_status=$1 WHERE id=$2', [status, lead.id]).catch(() => {});
    res.status(201).json({ ok: true, requestId: lead.id.slice(0, 8), notification: status });
  } catch (err) {
    console.error('Lead save failed', err.message);
    res.status(500).json({ error: 'Could not save your request. Please call our dispatch team.' });
  }
});

function secureEquals(a, b) {
  const ba = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}
function adminAuth(req, res, next) {
  if (!process.env.ADMIN_PASSWORD) return res.status(503).send('Admin access not configured.');
  const raw = req.get('authorization') || '';
  const [kind, payload] = raw.split(' ');
  let user = '', password = '';
  if (kind === 'Basic' && payload && payload.length < 1000) {
    const combo = Buffer.from(payload, 'base64').toString('utf8');
    const colon = combo.indexOf(':');
    if (colon > -1) { user = combo.slice(0, colon); password = combo.slice(colon + 1); }
  }
  if (secureEquals(user, process.env.ADMIN_USERNAME || 'dispatch') && secureEquals(password, process.env.ADMIN_PASSWORD)) return next();
  res.set('WWW-Authenticate', 'Basic realm="Dispatch Admin"');
  return res.status(401).send('Authentication required');
}
app.get('/admin', adminAuth, (req, res) => res.sendFile(path.join(__dirname, 'private', 'admin.html')));
app.get('/api/admin/leads', adminAuth, async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Database not configured' });
  try {
    const { rows } = await pool.query('SELECT * FROM service_leads ORDER BY created_at DESC LIMIT 250');
    res.json({ leads: rows });
  } catch { res.status(500).json({ error: 'Could not retrieve leads' }); }
});
app.patch('/api/admin/leads/:id', adminAuth, async (req, res) => {
  if (!pool) return res.status(503).json({ error: 'Database not configured' });
  const status = asText(req.body?.status, 30);
  const assignedTo = asText(req.body?.assignedTo, 30);
  if (!statuses.has(status) || !assignments.has(assignedTo)) return res.status(400).json({ error: 'Invalid status or assignment' });
  try {
    const result = await pool.query(`UPDATE service_leads SET status=$1, assigned_to=$2, updated_at=now()
      WHERE id=$3 RETURNING id, status, assigned_to`, [status, assignedTo, req.params.id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Not found' });
    res.json(result.rows[0]);
  } catch { res.status(500).json({ error: 'Could not update request' }); }
});


app.get('/visitor-analytics.js',(_q,r)=>r.set('Cache-Control','no-store').type('application/javascript').send("(()=>{if(navigator.doNotTrack==='1'||navigator.globalPrivacyControl===true)return;try{const q=new URLSearchParams(location.search);if(q.get('cw_test')==='1')localStorage.setItem('cw_test_mode','1');if(q.get('cw_test')==='0')localStorage.removeItem('cw_test_mode');const test=localStorage.getItem('cw_test_mode')==='1';let id=sessionStorage.getItem('cw_session');if(!id){id=crypto.randomUUID();sessionStorage.setItem('cw_session',id)}let source=sessionStorage.getItem('cw_ref_source')||'direct';if(document.referrer){const h=new URL(document.referrer).hostname.toLowerCase();if(h!==location.hostname){source=/(^|\\.)google\\.[a-z.]+$/.test(h)?'google':/(^|\\.)bing\\.com$/.test(h)?'bing':/(^|\\.)(facebook\\.com|instagram\\.com|tiktok\\.com|reddit\\.com|nextdoor\\.com|x\\.com|t\\.co)$/.test(h)?'social':'referral';sessionStorage.setItem('cw_ref_source',source)}}const send=kind=>fetch('/api/visitor-event',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind,path:location.pathname,session:id,trafficClass:test?'test':'public',refSource:source}),keepalive:true}).catch(()=>{});if(test){const flag=document.createElement('div');flag.textContent='TEST MODE — activity excluded from public reports';flag.setAttribute('role','status');flag.style.cssText='position:fixed;top:0;left:0;right:0;background:#ffd56a;color:#171717;text-align:center;font:700 12px sans-serif;padding:5px;z-index:99999';document.body.appendChild(flag)}send('view');document.addEventListener('click',e=>{const a=e.target.closest('a,button');if(!a)return;const h=a.getAttribute('href')||'';if(/^tel:/i.test(h))send('call');else if(/^sms:/i.test(h))send('text');else if(/book appointment|schedule appointment|book now/i.test(a.textContent||'')||/booking|appointment/i.test(h))send('booking')},true)}catch{}})();"));

app.post('/api/visitor-event',rateLimit({windowMs:60000,limit:60,standardHeaders:false,legacyHeaders:false}),async(req,res)=>{
 const b=req.body||{},kind=b.kind,p=String(b.path||''),session=String(b.session||'');
 if(!['view','call','text','booking'].includes(kind)||!/^\/[a-zA-Z0-9/_.-]{0,220}$/.test(p)||!/^[a-f0-9-]{36}$/.test(session)||!process.env.LEAD_WEBHOOK_SECRET)return res.sendStatus(400);
 if(!indexablePaths.includes(p)&&p!=='/index.html')return res.sendStatus(204);
 const trafficClass=b.trafficClass==='test'?'test':/bot|crawler|spider|headless|slurp/i.test(req.get('user-agent')||'')?'suspected_bot':b.trafficClass==='public'?'public':'unclassified';
 const refSource=['google','bing','social','referral','direct'].includes(b.refSource)?b.refSource:'unknown';
 const body=JSON.stringify({kind,path:p,session,trafficClass,refSource});
 try{const response=await fetch('https://citywide-lead-dispatch.onrender.com/api/website-event',{method:'POST',headers:{'content-type':'application/json','x-lead-source':'find-me-a-locksmith','x-lead-signature':createHmac('sha256',process.env.LEAD_WEBHOOK_SECRET).update(body).digest('hex')},body,signal:AbortSignal.timeout(5000)});res.sendStatus(response.ok?204:503)}catch{res.sendStatus(503)}
});
app.use((req,res,next)=>{
 if(req.method!=='GET'||(!indexablePaths.includes(req.path)&&req.path!=='/index.html'))return next();
 const file=path.join(__dirname,'public',req.path==='/'?'index.html':req.path.slice(1));
 for(const candidate of [file,file+'.html',path.join(file,'index.html')]){try{if(!fs.statSync(candidate).isFile())continue;const html=fs.readFileSync(candidate,'utf8');if(!/<\/head>/i.test(html))continue;return res.type('html').send(html.replace(/<\/head>/i,'<script defer src="/visitor-analytics.js"></script></head>'))}catch{}}
 next();
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));
app.use((_, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));
async function submitPublicIndexNow() {
  if (process.env.ENABLE_SEARCH_INDEXING !== 'true') return;
  const origin = publicSiteUrl();
  if (!origin) return;
  const urlList = [...new Set(indexablePaths.map(p => origin + p))];
  try {
    const response = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST', headers: {'Content-Type':'application/json; charset=utf-8'},
      body: JSON.stringify({host:new URL(origin).host,key:indexNowKey,keyLocation:origin+'/'+indexNowKey+'.txt',urlList}),
      signal: AbortSignal.timeout(15000)
    });
    console.log('IndexNow submission: HTTP '+response.status+'; URLs: '+urlList.length);
  } catch (err) { console.warn('IndexNow submission failed: '+err.message); }
}
const port = Number(process.env.PORT || 3000);
initializeDb().then(() => app.listen(port, () => {
  console.log(`Licensed Locksmith Finder for Home & Business on port ${port}. Live submissions: ${requiredLive()}`);
  if (process.env.SUBMIT_INDEXNOW_ON_START === 'true') setTimeout(submitPublicIndexNow, 3000).unref();
})).catch(err => { console.error('Database initialization failed:', err.message); process.exit(1); });
