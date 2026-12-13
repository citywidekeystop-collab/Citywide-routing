'use strict';
// Maryland ZIP pages are a customer navigation feature, not an indexed SEO rollout.
// Require real local coverage, original evidence, working lead delivery and editorial review before indexing.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'..');
const postal = require('../data/maryland-zip-lookup.json');
const geo = new Set(require('../data/maryland-geographic-zips.json'));
const esc = v => String(v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const services = [
 {slug:'emergency-locksmith',title:'Emergency locksmith',job:'Other locksmith job', intro:'Request help with a vehicle or home lockout. A dispatcher must confirm coverage, price and arrival time before sending a provider.', guide:'For vehicle entry, share the year, make and model and whether the keys are inside or lost. For home entry, be ready to show authorization. If anyone is in immediate danger, contact emergency services.', images:[['car-lockout','Car lockout service promotion'],['house-lockout','Home lockout service promotion'],['emergency','Emergency locksmith service promotion']]},
 {slug:'lock-installation',title:'Lock installation and rekeying',job:'Lock replacement / installation',intro:'Request lock replacement, rekeying, deadbolt or keypad lock installation. Ask whether your existing hardware can be retained before purchasing replacements.',guide:'Count doors and keyed cylinders separately. Share photos of the door and existing hardware, and ask for an itemized quote covering parts, labor, keys and any new door preparation.',images:[['deadbolt','Deadbolt installation promotion'],['rekey','Lock rekeying promotion'],['smart-lock','Smart lock installation promotion']]},
 {slug:'commercial-locksmith',title:'Commercial locksmith',job:'Commercial lock / panic bar',intro:'Request an assessment of business entry locks, door closers, panic bars or access-control hardware. Work depends on provider availability and hardware compatibility.',guide:'Describe the business entrance, frame material, hardware model and symptoms. Identify required exit doors and request a compliant repair plan. Obtain a written scope and ask whether parts and return visits are included.',images:[['door-closer','Commercial door closer service promotion'],['panic-bar','Exit device service promotion'],['magnetic-lock','Magnetic lock service promotion']]}
];
const out = path.join(root,'public','maryland');
const phone='4435781686';
const dispatchPhone='8776196562';
const href=(zip,slug)=>'/maryland/'+zip+'/'+slug;
const layout=(title,content)=>'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,follow"><title>'+esc(title)+' | Find Me a Locksmith</title><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/harford-seo.css"><link rel="stylesheet" href="/maryland/coverage.css"></head><body><main class="hf-main md-coverage"><nav aria-label="Breadcrumb"><a href="/">Home</a> / <a href="/maryland/">Maryland ZIP directory</a></nav>'+content+'<footer><p>Find Me a Locksmith is a referral service, not a locksmith provider. Coverage and pricing are confirmed before dispatch.</p></footer></main></body></html>';
function generate(){
 if(postal.length!==619||new Set(postal.map(x=>x.zip_code)).size!==postal.length||geo.size!==444||new Set(postal.filter(x=>geo.has(x.zip_code)).map(x=>x.county)).size!==24)throw Error('Unexpected statewide data counts; review source before rebuilding');
 fs.mkdirSync(out,{recursive:true});
 const rows=postal.slice().sort((a,b)=>a.zip_code.localeCompare(b.zip_code));
 const manifest=[];
 const countyGroups=new Map();
 for(const row of rows){
  if(!/^\d{5}$/.test(row.zip_code)||!row.city||!row.county)throw Error('Invalid ZIP record');
  if(!countyGroups.has(row.county))countyGroups.set(row.county,[]);
  countyGroups.get(row.county).push(row);
  if(!geo.has(row.zip_code))continue;
  const zip=row.zip_code,place=row.city+', MD '+zip;
  const folder=path.join(out,zip);fs.mkdirSync(folder,{recursive:true});
  for(const svc of services){
   const images=svc.images.map(([name,alt])=>'<figure><img loading="lazy" decoding="async" src="/images/promotions/'+name+'.png" alt="'+esc(alt)+'"><figcaption>'+esc(alt)+'</figcaption></figure>').join('');
   const related=services.filter(x=>x.slug!==svc.slug).map(x=>'<a href="'+href(zip,x.slug)+'">'+esc(x.title)+'</a>').join(' · ');
   const message=encodeURIComponent('Please confirm availability and a quote for '+svc.title+' at '+place+'. My service street address is: ');
   const request='/?job='+encodeURIComponent(svc.job)+'&zip='+zip+'&city='+encodeURIComponent(row.city)+'&source='+encodeURIComponent('maryland-'+zip+'-'+svc.slug)+'#request';
   const content='<header class="hf-hero"><p>'+esc(row.county)+' · '+zip+'</p><h1>'+esc(svc.title+' in '+place)+'</h1><p>'+esc(svc.intro)+'</p><p>Service requests accepted for review; technician availability has not been verified for this ZIP.</p><div class="hf-actions"><a class="hf-call" href="tel:+1'+dispatchPhone+'">Call 877-619-6562</a><a class="hf-text" href="sms:+1'+phone+'?body='+message+'">Text for availability</a><a class="hf-request" href="'+request+'">Request service online</a></div></header><section class="hf-section"><h2>Before requesting service</h2><p>'+esc(svc.guide)+'</p><p>Give the complete street address and request a confirmed total and arrival estimate. An online request is not a confirmed appointment; wait for dispatch to confirm.</p></section><section class="hf-section"><h2>Service examples</h2><p>Promotional illustrations, not photographs of completed local jobs.</p><div class="md-gallery">'+images+'</div></section><section class="hf-section"><h2>Other services for '+esc(place)+'</h2><p>'+related+'</p></section>';
   fs.writeFileSync(path.join(folder,svc.slug+'.html'),layout(svc.title+' in '+place,content));manifest.push(href(zip,svc.slug));
  }
 }
 const groups=[...countyGroups].sort(([a],[b])=>a.localeCompare(b)).map(([county,items])=>'<section class="hf-section"><h2>'+esc(county)+'</h2><ul>'+items.map(x=>'<li><strong>'+esc(x.city+' '+x.zip_code)+'</strong> — '+(geo.has(x.zip_code)?services.map(s=>'<a href="'+href(x.zip_code,s.slug)+'">'+esc(s.title)+'</a>').join(' · '):'Postal lookup only; geographic coverage not established. Call to confirm street address.')+'</li>').join('')+'</ul></section>').join('');
 fs.writeFileSync(path.join(out,'index.html'),layout('Maryland locksmith ZIP directory','<header class="hf-hero"><h1>Maryland locksmith service requests by ZIP code</h1><p>Browse all 619 postal ZIP records. 444 match state property ZIP geography. Service availability is confirmed separately for each address.</p></header>'+groups));
 fs.writeFileSync(path.join(out,'coverage.css'),'.md-gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:16px}.md-gallery figure{margin:0}.md-gallery img{display:block;width:100%;height:auto;border-radius:12px}.md-coverage li{margin:12px 0;line-height:1.6}.md-coverage a{overflow-wrap:anywhere}');
 fs.writeFileSync(path.join(out,'manifest.json'),JSON.stringify({postal:rows.length,geographic:geo.size,servicePages:manifest.length,paths:manifest,indexing:'disabled_pending_review'},null,2));
 if(manifest.length!==geo.size*services.length||new Set(manifest).size!==manifest.length)throw Error('Unexpected page count');
 for(const p of manifest){const file=path.join(root,'public',p+'.html');const html=fs.readFileSync(file,'utf8');if(!html.includes('noindex,follow')||!html.includes('tel:+18776196562')||(html.match(/<img /g)||[]).length!==3)throw Error('Page validation failed: '+p);}
 console.log('Maryland preview: '+manifest.length+' service pages, '+rows.length+' directory ZIPs, 24 jurisdictions; noindex pending quality and service verification.');
}
if(require.main===module)generate();
module.exports={generate,services};
