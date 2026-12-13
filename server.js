'use strict';
require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const { randomUUID, createHmac, timingSafeEqual } = require('crypto');
const path = require('path');
const fs = require('fs');

const gaMeasurement= /^G-[A-Z0-9]{6,20}$/.test(process.env.GA4_MEASUREMENT_ID||'')?process.env.GA4_MEASUREMENT_ID:'';
const clarityProject=/^[a-z0-9]{6,20}$/.test(process.env.CLARITY_PROJECT_ID||'')?process.env.CLARITY_PROJECT_ID:'';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...(gaMeasurement?['https://www.googletagmanager.com']:[]), ...(clarityProject?['https://www.clarity.ms','https://*.clarity.ms']:[])],
      styleSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https://cdn.shopify.com', ...(gaMeasurement?['https://*.google-analytics.com','https://www.googletagmanager.com']:[]), ...(clarityProject?['https://*.clarity.ms']:[])],
      fontSrc: ["'self'"],
      connectSrc: ["'self'", ...(gaMeasurement?['https://*.google-analytics.com','https://*.analytics.google.com','https://www.googletagmanager.com']:[]), ...(clarityProject?['https://*.clarity.ms','https://www.clarity.ms']:[])],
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
  else if (/^\/maryland(?:\/|$)/i.test(req.path)) res.set('X-Robots-Tag', 'noindex, follow');
  next();
});

const requiredLive = () => process.env.ENABLE_LIVE_SUBMISSIONS === 'true'
  && process.env.COMPLIANCE_REVIEW_COMPLETE === 'true'
  && (!!process.env.DATABASE_URL || (!!process.env.LEAD_WEBHOOK_URL && !!process.env.LEAD_WEBHOOK_SECRET));
const config = () => ({
  contactPhone: '877-619-6562',
  textPhone: '443-578-1686',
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
app.use((req,res,next)=>{if(req.method==='GET'&&indexablePaths.includes(req.path)){res.once('finish',()=>{if(res.statusCode===200)void observeSearchBot(req).catch(()=>{})})}next()});
app.get('/index.html',(req,res)=>res.redirect(301,'/'+(req.originalUrl.includes('?')?req.originalUrl.slice(req.originalUrl.indexOf('?')):'')));
app.get('/sitemap-index.xml',(_,res)=>{
 const origin=publicSiteUrl();if(!origin||process.env.ENABLE_SEARCH_INDEXING!=='true')return res.sendStatus(503);
 const paths=['/sitemap-services.xml','/sitemap-near-me.xml','/sitemap-geographic.xml','/sitemap-images.xml'];
 res.set('Cache-Control','public, max-age=300').type('application/xml').send('<?xml version="1.0" encoding="UTF-8"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'+paths.map(p=>'<sitemap><loc>'+escapeXml(origin+p)+'</loc></sitemap>').join('')+'</sitemapindex>');
});
app.get('/robots.txt', (_, res) => {
  const origin = publicSiteUrl();
  res.set('Cache-Control', 'public, max-age=300, must-revalidate');
  const enabled = process.env.ENABLE_SEARCH_INDEXING === 'true';
  res.type('text/plain; charset=utf-8').send(enabled ? 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /healthz\n'+(origin?'Sitemap: '+origin+'/sitemap.xml\nSitemap: '+origin+'/sitemap-index.xml\nSitemap: '+origin+'/sitemap-images.xml\n':'') : 'User-agent: *\nDisallow: /\n');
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
  const root=path.resolve(__dirname,'public');
  const links=[...new Set(indexablePaths)].map(p=>{
    const file=path.resolve(root,p==='/'?'index.html':p.slice(1));
    if(!file.startsWith(root+path.sep))return '';
    let html='';for(const candidate of [file,file+'.html',path.join(file,'index.html')]){try{if(fs.statSync(candidate).isFile()){html=fs.readFileSync(candidate,'utf8');break}}catch{}}
    const images=new Set();
    for(const tag of html.match(/<img\b[^>]*>/gi)||[]){
      const m=tag.match(/\bsrc\s*=\s*["'](\/images\/[^"'?#]+)["']/i);
      if(!m)continue;
      const img=path.resolve(root,m[1].slice(1));if(!img.startsWith(root+path.sep))continue;
      try{if(fs.statSync(img).isFile())images.add(m[1])}catch{}
    }
    if(!images.size)return '';
    return '<url><loc>'+escapeXml(origin+p)+'</loc>'+[...images].map(i=>'<image:image><image:loc>'+escapeXml(origin+i)+'</image:loc></image:image>').join('')+'</url>';
  }).join('');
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
    if (!pool && status !== 'sent') return res.status(503).json({ error: 'Dispatch is temporarily unavailable. Please call 877-619-6562 or use the website Text button.' });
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



app.get('/live-chat.js',(_q,r)=>r.set('Cache-Control','no-store').type('application/javascript').send("(()=>{const root=document.createElement('div');root.id='cw-chat';const launch=document.createElement('button');launch.className='cw-chat-launch';launch.textContent='💬 Message a locksmith';launch.setAttribute('aria-expanded','false');const panel=document.createElement('section');panel.className='cw-chat-panel';panel.hidden=true;panel.innerHTML='<header><strong>Locksmith live messaging</strong><button type=\"button\" aria-label=\"Close chat\">×</button></header><div class=\"cw-chat-log\" role=\"log\" aria-live=\"polite\"></div><p class=\"cw-chat-note\">Send a message to dispatch. Replies depend on staff availability. Emergency? <a href=\"tel:+18776196562\">Call now</a>. Do not share payment details or access codes.</p><form><label for=\"cw-chat-input\">Your message</label><textarea id=\"cw-chat-input\" maxlength=\"2000\" required placeholder=\"How can we help?\"></textarea><button type=\"submit\">Send message</button></form><p class=\"cw-chat-status\" role=\"status\"></p>';root.append(launch,panel);document.body.append(root);let token;try{token=sessionStorage.getItem('cw_chat_token');if(!token){token=Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');sessionStorage.setItem('cw_chat_token',token)}}catch{launch.disabled=true;return}const log=panel.querySelector('.cw-chat-log'),status=panel.querySelector('.cw-chat-status'),form=panel.querySelector('form'),input=panel.querySelector('textarea');let last='';function draw(messages){const stamp=JSON.stringify(messages);if(stamp===last)return;last=stamp;log.replaceChildren();const hello=document.createElement('div');hello.className='cw-chat-msg';hello.textContent='Welcome! Tell us what locksmith service you need and your city or ZIP code.';log.append(hello);for(const m of messages){const el=document.createElement('div');el.className='cw-chat-msg '+(m.sender==='visitor'?'mine':'');el.textContent=m.message;log.append(el)}log.scrollTop=log.scrollHeight}async function request(action,message){const r=await fetch('/api/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,action,message})});if(!r.ok)throw Error('Chat temporarily unavailable. Please call or try again.');return r.json()}async function refresh(){if(panel.hidden)return;try{const d=await request('read');draw(d.messages||[]);status.textContent=''}catch(e){status.textContent=e.message}}function open(on){panel.hidden=!on;launch.setAttribute('aria-expanded',String(on));if(on){refresh();input.focus()}}launch.onclick=()=>open(panel.hidden);panel.querySelector('header button').onclick=()=>open(false);form.onsubmit=async e=>{e.preventDefault();const msg=input.value.trim();if(!msg)return;const b=form.querySelector('button');b.disabled=true;status.textContent='Sending…';try{const d=await request('send',msg);input.value='';draw(d.messages||[]);status.textContent='Message sent'}catch(e){status.textContent=e.message}finally{b.disabled=false}};draw([]);setInterval(refresh,3500)})();"));
app.get('/live-chat.css',(_q,r)=>r.type('text/css').send("#cw-chat{position:fixed;right:14px;bottom:90px;z-index:99990;font:14px/1.45 system-ui,sans-serif;color:#edf7ff}#cw-chat *{box-sizing:border-box}#cw-chat .cw-chat-launch,#cw-chat form button{background:linear-gradient(135deg,#ffdc7e,#d8a13a);color:#071b30;border:1px solid #ffdf95;border-radius:28px;padding:12px 16px;font-weight:800;cursor:pointer;box-shadow:0 3px 18px #0005}#cw-chat .cw-chat-panel{position:absolute;bottom:56px;right:0;width:min(350px,calc(100vw - 28px));background:#081c32;border:1px solid #339ce2;border-radius:18px;overflow:hidden;box-shadow:0 10px 40px #0009}#cw-chat [hidden]{display:none!important}#cw-chat header{display:flex;justify-content:space-between;align-items:center;background:#124877;padding:12px;color:white}#cw-chat header button{border:0;background:none;color:white;font-size:24px;cursor:pointer}#cw-chat .cw-chat-log{height:min(230px,30vh);overflow:auto;padding:12px;display:flex;flex-direction:column;gap:8px}#cw-chat .cw-chat-msg{background:#163d5c;padding:9px;border-radius:10px;max-width:90%;overflow-wrap:anywhere;white-space:pre-wrap}#cw-chat .mine{align-self:flex-end;background:#285d87}#cw-chat .cw-chat-note,#cw-chat .cw-chat-status{padding:0 12px;font-size:11px;color:#c4deef;margin:6px 0}#cw-chat a{color:#ffdc7e}#cw-chat form{display:grid;gap:6px;padding:10px}#cw-chat textarea{width:100%;min-height:62px;font:16px system-ui;border:1px solid #3288bd;border-radius:8px;background:#102e49;color:white;padding:8px;resize:vertical}#cw-chat form button{border-radius:10px;padding:8px}#cw-chat button:disabled{opacity:.6}"));
app.post('/api/chat',rateLimit({windowMs:60000,limit:45,standardHeaders:false,legacyHeaders:false}),async(req,res)=>{
 const b=req.body||{},token=String(b.token||''),secret=process.env.LEAD_WEBHOOK_SECRET;
 if(!secret||! /^[a-f0-9]{64}$/.test(token)||!['send','read'].includes(b.action))return res.sendStatus(400);
 const id=createHmac('sha256',secret).update('chat:'+token).digest('hex');
 const body=JSON.stringify({id,action:b.action,message:typeof b.message==='string'?b.message.slice(0,2000):''});
 try{const response=await fetch('https://citywide-lead-dispatch.onrender.com/api/chat-relay',{method:'POST',headers:{'content-type':'application/json','x-lead-source':'find-me-a-locksmith','x-lead-signature':createHmac('sha256',secret).update(body).digest('hex')},body,signal:AbortSignal.timeout(14000)});if(!response.ok)return res.sendStatus(response.status);res.set('Cache-Control','no-store').json(await response.json())}catch{res.sendStatus(503)}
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


app.get('/api/analytics-installation',(_q,r)=>r.set('Cache-Control','no-store').json({reachable:true,ga4Configured:!!gaMeasurement,clarityConfigured:!!clarityProject,consentRequired:true}));
app.get('/external-analytics.js',(_q,r)=>{
 r.set('Cache-Control','no-store').type('application/javascript').send('('+function(ga,cl){
  if(!ga&&!cl)return;
  if(navigator.globalPrivacyControl===true||navigator.doNotTrack==='1')return;
  try{const q=new URLSearchParams(location.search);if(q.get('cw_test')==='1'||(q.get('cw_test')!=='0'&&localStorage.getItem('cw_test_mode')==='1'))return}catch{return}
  const add=(src)=>{const s=document.createElement('script');s.async=true;s.src=src;document.head.append(s)};
  let loaded=false;
  function enable(){if(loaded)return;loaded=true;
   if(ga){window.dataLayer=window.dataLayer||[];window.gtag=function(){window.dataLayer.push(arguments)};window.gtag('js',new Date());window.gtag('consent','default',{analytics_storage:'granted',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'});window.gtag('config',ga,{allow_google_signals:false,allow_ad_personalization_signals:false,page_location:location.origin+location.pathname,page_referrer:''});add('https://www.googletagmanager.com/gtag/js?id='+encodeURIComponent(ga));document.addEventListener('click',e=>{const a=e.target.closest('a,button');if(!a)return;const h=a.getAttribute('href')||'';const n=/^tel:/i.test(h)?'call_click':/^sms:/i.test(h)?'text_click':/book appointment|schedule appointment|book now/i.test(a.textContent||'')?'booking_click':null;if(n)window.gtag('event',n,{page_path:location.pathname})},true)}
   if(cl){window.clarity=window.clarity||function(){(window.clarity.q=window.clarity.q||[]).push(arguments)};window.clarity('consentv2',{ad_Storage:'denied',analytics_Storage:'granted'});add('https://www.clarity.ms/tag/'+encodeURIComponent(cl))}
  }
  function start(){
   const box=document.createElement('aside');box.setAttribute('aria-label','Optional analytics preferences');box.className='cw-analytics-preferences';
   const message=document.createElement('p');message.textContent='Allow optional website analytics to help us improve our service? Your choice does not affect booking or contacting us.';
   const yes=document.createElement('button'),no=document.createElement('button'),prefs=document.createElement('button');yes.textContent='Allow analytics';no.textContent='Decline';prefs.textContent='Analytics preferences';[yes,no,prefs].forEach(x=>x.type='button');box.append(message,yes,no);document.body.append(box,prefs);prefs.className='cw-analytics-choice';prefs.onclick=()=>{box.hidden=false};
   function choose(v){try{localStorage.setItem('cw_optional_analytics',v)}catch{}box.hidden=true;if(v==='yes')enable();else if(loaded){if(ga){window['ga-disable-'+ga]=true;window.gtag?.('consent','update',{analytics_storage:'denied',ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied'})}if(cl)window.clarity?.('consentv2',{ad_Storage:'denied',analytics_Storage:'denied'});location.reload()}}
   yes.onclick=()=>choose('yes');no.onclick=()=>choose('no');let v;try{v=localStorage.getItem('cw_optional_analytics')}catch{}if(v==='yes'){box.hidden=true;enable()}else if(v==='no')box.hidden=true;
  }if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start,{once:true});else start()
 }.toString()+')('+JSON.stringify(gaMeasurement)+','+JSON.stringify(clarityProject)+');');
});
app.get('/external-analytics.css',(_q,r)=>r.type('text/css').send('.cw-analytics-preferences{position:fixed;bottom:90px;left:12px;right:12px;z-index:10000;max-width:450px;background:white;color:#10263f;border:1px solid #c2cedb;border-radius:12px;padding:14px;box-shadow:0 4px 20px #0003}.cw-analytics-preferences[hidden]{display:none}.cw-analytics-preferences button,.cw-analytics-choice{padding:8px 12px;margin:4px;border:1px solid #1255aa;border-radius:6px;background:#fff;color:#123c70;cursor:pointer}.cw-analytics-choice{display:block;margin:18px auto}'));

function publicCallNumber(html){
 const saved=[];
 const protect=v=>{saved.push(v);return '___CW_SMS_'+(saved.length-1)+'___'};
 return html
 .replace(/sms:(?:\+?1[- .]?)?(?:\(443\)|443)[- .]?578[- .]?1686/gi,protect)
 .replace(/call\s+or\s+text\s+(?:\+?1[- .]?)?(?:\(443\)|443)[- .]?578[- .]?1686/gi,'Call 877-619-6562 or text using the Text button')
 .replace(/tel:(?:\+?1[- .]?)?(?:\(443\)|443)[- .]?578[- .]?1686/gi,'tel:+18776196562')
 .replace(/(?:\+?1[- .]?)?(?:\(443\)|443)[- .]?578[- .]?1686/g,v=>v.startsWith('+')?'+18776196562':/^\d{10,11}$/.test(v)?(v.length===11?'18776196562':'8776196562'):'877-619-6562')
 .replace(/___CW_SMS_(\d+)___/g,(_,i)=>saved[Number(i)]);
}

app.use((req,res,next)=>{
 if(!['GET','HEAD'].includes(req.method)||(!indexablePaths.includes(req.path)&&req.path!=='/index.html'&&!/\.html$/.test(req.path)&&!/^\/maryland(?:\/|$)/i.test(req.path)))return next();
 const root=path.resolve(__dirname,'public');const file=path.resolve(root,req.path==='/'?'index.html':req.path.slice(1));if(!file.startsWith(root+path.sep))return next();
 for(const candidate of [file,file+'.html',path.join(file,'index.html')]){try{if(!fs.statSync(candidate).isFile())continue;const html=fs.readFileSync(candidate,'utf8');if(!/<\/head>/i.test(html))continue;return res.type('html').send(publicCallNumber(html).replace(/<\/head>/i,'<script defer src="/visitor-analytics.js"></script><link rel="stylesheet" href="/external-analytics.css"><script defer src="/external-analytics.js"></script><link rel="stylesheet" href="/live-chat.css"><script defer src="/live-chat.js"></script></head>'))}catch{}}
 next();
});

app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'], maxAge: 0 }));
app.get('/api/seo-audit-summary',(_q,r)=>{r.set('Cache-Control','no-store');r.json({audit:{...auditResult,issues:undefined},bots:botCounts,indexNow:indexNowResult,running:auditRunning,retention:'Process memory; resets on restart'})});
app.use((_, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

const seoDns=require('node:dns').promises,seoHash=require('node:crypto').createHash;
let auditResult={status:'not run'},auditRunning=false,botCounts={},botCache=new Map(),submittedHashes=new Map(),indexNowResult={status:'not run'};
const seoSleep=ms=>new Promise(r=>setTimeout(r,ms));
function seoRead(p){const root=path.resolve(__dirname,'public'),file=path.resolve(root,p==='/'?'index.html':p.slice(1));if(!file.startsWith(root+path.sep))return '';for(const c of [file,file+'.html',path.join(file,'index.html')])try{if(fs.statSync(c).isFile())return fs.readFileSync(c,'utf8')}catch{}return ''}
async function verifySearchBot(ip,bot){const key=bot+':'+ip,old=botCache.get(key);if(old&&Date.now()-old.at<3600000)return old.ok;if(botCache.size>500)botCache.clear();let ok=false;try{const names=await seoDns.reverse(ip);for(const n of names){const host=n.toLowerCase().replace(/\.$/,'');if(!(bot==='Googlebot'?/(^|\.)googlebot\.com$|(^|\.)google\.com$/:/(^|\.)search\.msn\.com$/).test(host))continue;const addrs=await seoDns.lookup(host,{all:true});if(addrs.some(a=>a.address===ip)){ok=true;break}}}catch{}botCache.set(key,{at:Date.now(),ok});return ok}
async function observeSearchBot(req){const ua=req.get('user-agent')||'',bot=/\bGooglebot\b/i.test(ua)?'Googlebot':/\bbingbot\b/i.test(ua)?'Bingbot':null;if(!bot)return;const ip=String(req.ip||'').replace(/^::ffff:/,'');if(!require('node:net').isIP(ip))return;if(await verifySearchBot(ip,bot)){const day=new Date().toISOString().slice(0,10);botCounts[day]??={Googlebot:0,Bingbot:0};botCounts[day][bot]++;for(const k of Object.keys(botCounts))if(k<new Date(Date.now()-30*86400000).toISOString().slice(0,10))delete botCounts[k]}}
async function runSeoAudit(){
 if(auditRunning)return;auditRunning=true;const origin=publicSiteUrl(),paths=[...new Set(indexablePaths)],issues=[],titles=new Map(),descs=new Map(),hashes=new Map();let scanned=0,images=0,links=0;const add=(p,issue)=>{issues.push({path:p,issue})};
 try{
 for(const p of paths){const html=seoRead(p);scanned++;if(!html){add(p,'Missing HTML file');continue}hashes.set(p,seoHash('sha256').update(html).digest('hex'));const title=(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)||[])[1]?.trim(),desc=(html.match(/<meta\b[^>]*name=["']description["'][^>]*content=["']([^"']*)/i)||[])[1]?.trim();for(const [value,map,label] of [[title,titles,'title'],[desc,descs,'description']]){if(!value)add(p,'Missing '+label);else if(map.has(value))add(p,'Duplicate '+label+' with '+map.get(value));else map.set(value,p)}if(!/<h1\b/i.test(html))add(p,'Missing H1');if(/<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(html))add(p,'HTML noindex');for(const tag of html.match(/<img\b[^>]*>/gi)||[]){images++;if(!/\balt\s*=/i.test(tag))add(p,'Image missing alt attribute');const src=(tag.match(/\bsrc=["'](\/images\/[^"'?#]+)/i)||[])[1];if(src&&!fs.existsSync(path.join(__dirname,'public',src)))add(p,'Missing image '+src)}for(const match of html.matchAll(/<a\b[^>]*href=["'](\/(?!\/)[^"'?#]*)/gi)){links++;const target=match[1];if(!paths.includes(target)&&!seoRead(target)&&!fs.existsSync(path.join(__dirname,'public',target)))add(p,'Unresolved internal link '+target)}if(scanned%20===0)await seoSleep(15)}
 const checks={};if(origin){for(const p of ['/robots.txt','/sitemap.xml','/sitemap-index.xml','/sitemap-images.xml','/'])try{const r=await fetch(origin+p,{signal:AbortSignal.timeout(12000),headers:{'User-Agent':'Citywide-SEO-Audit/1.0'},redirect:'manual'});const body=await r.text();checks[p]={http:r.status,noindex:/noindex/i.test(r.headers.get('x-robots-tag')||''),...(p==='/robots.txt'?{blocked:/^Disallow:\s*\/\s*$/m.test(body)}:{})}}catch{checks[p]={http:null,error:'Public fetch failed'}}}
 auditResult={status:'completed',at:new Date().toISOString(),scanned,images,links,issueCount:issues.length,issues:issues.slice(0,100),checks,indexingEnabled:process.env.ENABLE_SEARCH_INDEXING==='true',scope:'Local HTML and asset audit; live HTTP samples only'};
 if(origin&&process.env.ENABLE_SEARCH_INDEXING==='true'&&process.env.SUBMIT_INDEXNOW_ON_START==='true'){const changed=[...hashes].filter(([p,h])=>submittedHashes.get(p)!==h).map(([p])=>p);if(changed.length){try{const r=await fetch('https://api.indexnow.org/indexnow',{method:'POST',headers:{'Content-Type':'application/json; charset=utf-8'},body:JSON.stringify({host:new URL(origin).host,key:indexNowKey,keyLocation:origin+'/'+indexNowKey+'.txt',urlList:changed.map(p=>origin+p)}),signal:AbortSignal.timeout(15000)});indexNowResult={at:new Date().toISOString(),http:r.status,submitted:changed.length};if(r.status===200||r.status===202)for(const p of changed)submittedHashes.set(p,hashes.get(p))}catch{indexNowResult={status:'request failed',at:new Date().toISOString()}}}}
 }catch(e){auditResult={status:'failed',at:new Date().toISOString()}}finally{auditRunning=false}
}

const port = Number(process.env.PORT || 3000);
initializeDb().then(() => app.listen(port, () => {
  console.log(`Licensed Locksmith Finder for Home & Business on port ${port}. Live submissions: ${requiredLive()}`);
  setTimeout(runSeoAudit,15000).unref(); setInterval(runSeoAudit,86400000).unref();
})).catch(err => { console.error('Database initialization failed:', err.message); process.exit(1); });
