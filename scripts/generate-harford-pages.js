'use strict';
const fs=require('fs'), path=require('path');
const areas=[
['Aberdeen','21001'],['Aberdeen Proving Ground','21005'],['Abingdon','21009'],['Belcamp','21017'],['Bel Air','21014'],['Bel Air South','21015'],['Churchville','21028'],['Darlington','21034'],['Edgewood','21040'],['Fallston','21047'],['Forest Hill','21050'],['Havre de Grace','21078'],['Jarrettsville','21084'],['Joppa','21085'],['Perryman','21130'],['Pylesville','21132'],['Street','21154'],['Whiteford','21160'],['White Hall','21161'],['Gunpowder','21010']
];
const services=[
['emergency-locksmith','Emergency Locksmith','Other locksmith job','urgent lock and key problems','What should I do if I am locked out?'],
['24-hour-locksmith','24-Hour Locksmith','Other locksmith job','locksmith help requests at any hour','Can I request locksmith help outside normal business hours?'],
['residential-locksmith','Residential Locksmith','Other locksmith job','home door locks, keys and entry hardware','Can I request help with a home door lock?'],
['commercial-locksmith','Commercial Locksmith','Commercial lock / panic bar','business doors, commercial locks and exit hardware','Can I request service for a business property?'],
['house-lockout','House Lockout Service','Home lockout','home and apartment lockout situations','What information should I provide for a house lockout?'],
['car-lockout','Car Lockout Service','Car lockout','vehicle lockout situations','What vehicle details are useful for a car lockout request?'],
['automotive-key-replacement','Automotive Key Replacement','Car key replacement','replacement keys for compatible vehicles','What vehicle information is needed for a replacement key request?'],
['car-key-programming','Car Key Programming','Car key programming','vehicle key and remote programming requests','What details help identify a vehicle key programming need?'],
['lock-rekeying','Lock Rekeying','Rekey locks','changing a lock cylinder to work with a new key','When might rekeying be suitable instead of replacing a lock?'],
['lock-replacement','Lock Replacement','Lock replacement / installation','replacing worn, damaged or unwanted locks','Should I replace a damaged lock or rekey it?'],
['deadbolt-installation','Deadbolt Installation','Lock replacement / installation','adding or replacing deadbolt hardware','What should I check before installing a deadbolt?'],
['smart-lock-installation','Smart Lock Installation','Smart / keypad lock','keypad and smart door lock installation requests','What information is useful for a smart lock installation?'],
['business-lock-repair','Business Lock Repair','Commercial lock / panic bar','repair requests for business entry locks and hardware','Can a business request repair for a sticking commercial lock?'],
['mailbox-locksmith','Mailbox Lock Service','Mailbox lock','mailbox lock replacement and key issues','What mailbox details should I include in a service request?'],
['access-control-locksmith','Access Control Locksmith','Access control / magnetic lock','electronic access control and magnetic lock requests','Can I request help with an access control or magnetic lock?']
];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const slugify=s=>s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const out=path.join(__dirname,'..','public','harford'); fs.mkdirSync(out,{recursive:true});
const manifest=[];
for(const area of areas){for(const svc of services){
 const areaName=area[0],zip=area[1],areaSlug=slugify(areaName),slug=areaSlug+'-'+svc[0]+'-'+zip;
 const title=areaName+' '+svc[1]+' | '+zip,canonicalBase=(process.env.SITE_URL||'').replace(/\/+$/,'');
 const canonical=canonicalBase?'<link rel="canonical" href="'+esc(canonicalBase+'/harford/'+slug+'.html')+'">':'';
 const request='/?job='+encodeURIComponent(svc[2])+'&zip='+zip+'&city='+encodeURIComponent(areaName)+'&source='+encodeURIComponent('harford-'+slug)+'#request';
 const desc=svc[1]+' service requests in '+areaName+', MD '+zip+'. Call or text 443-578-1686, or send a locksmith service request.';
 const intro=svc[1]+' service requests for '+areaName+', Maryland ('+zip+'). Describe the lock, key or entry issue, where help is needed, and how the team can reach you.';
 const local=areaName+' includes residential streets, local businesses and properties throughout this part of Harford County. The right solution depends on the lock type, door or vehicle, hardware condition and access requirements. Share those details in the request form so the request can be reviewed before any work is agreed.';
 const nearby=areas.filter(a=>a[0]!==areaName).slice(0,8).map(a=>'<a href="/harford/'+slugify(a[0])+'-'+svc[0]+'-'+a[1]+'.html">'+esc(a[0])+'</a>').join(' · ');
 const schema=JSON.stringify({'@context':'https://schema.org','@type':'Service','name':svc[1]+' in '+areaName+', Maryland','serviceType':svc[1],'areaServed':{'@type':'Place','name':areaName+', Harford County, Maryland'},'provider':{'@type':'Organization','name':'Locksmith Service Requests'}}).replace(/</g,'\\u003c');
 const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="description" content="'+esc(desc)+'"><meta name="robots" content="index,follow"><meta name="theme-color" content="#10263f"><title>'+esc(title)+'</title>'+canonical+'<link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/harford-seo.css"><script type="application/ld+json">'+schema+'</script></head><body><header class="hf-header"><a href="/" class="hf-brand">Harford County Locksmith Services</a><a class="hf-dashboard" href="https://citywide-lead-dispatch.onrender.com">Dispatch dashboard</a></header><main class="hf-main"><nav class="hf-crumb"><a href="/">Home</a> / Harford County / '+esc(areaName)+'</nav><section class="hf-hero"><span class="hf-kicker">HARFORD COUNTY · '+zip+'</span><h1>'+esc(areaName)+' '+esc(svc[1])+'</h1><p class="hf-lead">'+esc(intro)+'</p><div class="hf-actions"><a class="hf-call" href="tel:+14435781686">Call 443-578-1686</a><a class="hf-text" href="sms:+14435781686">Text 443-578-1686</a><a class="hf-request" href="'+request+'">Request Service</a></div><p class="hf-response">Call or text — I&#39;ll respond ASAP.</p></section><section class="hf-section"><h2>'+esc(svc[1])+' requests in '+esc(areaName)+'</h2><p>'+esc(local)+'</p><p>Use the request form to provide the ZIP code, service address, type of lock or vehicle, urgency and a callback number. A request is not a confirmed appointment or price; details and availability should be confirmed before work begins.</p></section><section class="hf-section hf-how"><h2>How to request service</h2><ol><li>Call or text <strong>443-578-1686</strong>, or choose Request Service.</li><li>Describe the issue and confirm the '+zip+' service location.</li><li>Wait for a response to discuss availability and next steps.</li></ol><a class="hf-request" href="'+request+'">Start a service request for '+esc(areaName)+'</a></section><section class="hf-section"><h2>Frequently asked question</h2><h3>'+esc(svc[4])+'</h3><p>Include the location, lock or vehicle details, and whether the situation is urgent. You can submit those details online or call/text directly.</p></section><section class="hf-nearby"><h2>Other Harford County service areas</h2><p>'+nearby+'</p></section><footer class="hf-footer"><a href="/">Main service request page</a> · <a href="https://citywide-lead-dispatch.onrender.com">Dispatch dashboard</a><p>Call or text 443-578-1686 — I&#39;ll respond ASAP.</p></footer></main></body></html>';
 fs.writeFileSync(path.join(out,slug+'.html'),html); manifest.push('/harford/'+slug+'.html');
}}
fs.writeFileSync(path.join(__dirname,'..','public','harford-seo-manifest.json'),JSON.stringify(manifest,null,2));
console.log('Generated '+manifest.length+' Harford County locksmith landing pages.');
