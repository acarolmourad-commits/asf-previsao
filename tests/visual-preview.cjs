const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require('playwright');

const widths=[320,390,768,1280];
const captureWidths=new Set([390,1280]);
const dates=Array.from({length:7},(_,i)=>`2026-11-${15+i}`);
const checkedAt='2026-11-16T02:52:00Z'; // 15 Nov, 23:52 in São Paulo, regardless of device zone.

async function fixturePage(browser,html,width,failed=false,english=false,rollover=false){
 const page=await browser.newPage({viewport:{width,height:900},timezoneId:'Asia/Tokyo'});
 await page.clock.install({time:new Date(checkedAt)});
 const errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.emulateMedia({reducedMotion:'reduce'});
 const origin='https://previsao.asf.surf/'+(english?'?lang=en':'');
 const destination='https://asf.surf/?lang='+(english?'en':'pt-BR')+'#forecast-home-card';
 await page.addInitScript(({failed,dates,rollover})=>{
  let calls=0;
  const zone={timezone:'America/Sao_Paulo',utc_offset_seconds:-10800};
  const thisSlot={time:'2026-11-15T23:45',interval:900};
  window.fetch=async url=>{
   calls++;
   const fail=failed||(rollover&&calls>16);
   const query=new URL(url);
   const isMarine=query.hostname==='marine-api.open-meteo.com';
   const lat=query.searchParams.get('latitude');
   const current=isMarine?{...thisSlot,wave_height:0.751,wave_period:9,wave_direction:120,sea_surface_temperature:24.5}:
    {...thisSlot,wind_speed_10m:12,wind_direction_10m:90,wind_gusts_10m:24};
   const daily={time:dates,wave_height_max:[0.749,0.751,1.449,1.451,0,1.5,0.8]};
   if(rollover&&isMarine&&lat==='-23.85'){
    daily.time=['2026-11-17','2026-11-15','2026-11-15','2026-11-16','2026-11-14','2026-11-22'];
    daily.wave_height_max=[1.9,4,7,1.5,8.8,9.9];
   }
   if(rollover&&!isMarine&&lat==='-23.85')current.time='2026-11-15T23:30';
   if(rollover&&isMarine&&lat==='-23.99')delete current.time;
   if(rollover&&isMarine&&lat==='-23.96')current.time='2026-11-31T23:45';
   return {ok:!fail,status:fail?429:200,json:async()=>({...zone,current,...(isMarine?{daily}:{})})};
  };
 },{failed,dates,rollover});
 await page.route('**/*',route=>{
  const url=new URL(route.request().url());
  if(url.origin==='https://previsao.asf.surf' && url.pathname==='/' && url.search===new URL(origin).search)
   return route.fulfill({contentType:'text/html; charset=utf-8',body:html});
  if(url.origin==='https://asf.surf' && url.pathname==='/' && url.search===new URL(destination).search)
   return route.fulfill({contentType:'text/html',body:'<a id="forecast-home-card">Destino simulado</a>'});
  if(url.origin==='https://alerta.asf.surf' && url.pathname==='/')
   return route.fulfill({contentType:'text/html',body:'<h2 id="faq">Perguntas frequentes</h2>'});
  return route.abort();
 });
 await page.goto(origin,{waitUntil:'domcontentloaded'});
 await page.waitForFunction(()=>document.querySelector('#grid')?.getAttribute('aria-busy')==='false');
 return {page,errors,origin,destination};
}

async function assertLayout(page,width,failed,english=false){
 const geometry=await page.evaluate(()=>({
  viewport:innerWidth,
  document:document.documentElement.scrollWidth,
  body:document.body.scrollWidth,
  tableLeft:document.querySelector('.table-scroll').getBoundingClientRect().left,
  tableRight:document.querySelector('.table-scroll').getBoundingClientRect().right,
  tableClient:document.querySelector('.table-scroll').clientWidth,
  tableScroll:document.querySelector('.table-scroll').scrollWidth,
  faqInMain:document.querySelector('main').contains(document.querySelector('#faq')),
  faqBeforeFooter:!!(document.querySelector('#faq').compareDocumentPosition(document.querySelector('footer'))&Node.DOCUMENT_POSITION_FOLLOWING)
 }));
 assert(geometry.document<=geometry.viewport+1,`Document overflows at ${width}px: ${JSON.stringify(geometry)}`);
 assert(geometry.body<=geometry.viewport+1,`Body overflows at ${width}px`);
 assert(geometry.tableLeft>=-1 && geometry.tableRight<=geometry.viewport+1,'Table scroll region leaves the viewport');
 if(!failed && width<=390) assert(geometry.tableScroll>geometry.tableClient,'Seven-day table must scroll inside its region on a narrow screen');
 assert(geometry.faqInMain && geometry.faqBeforeFooter,'FAQ must be in the main content before the footer');
 assert.equal(await page.locator('footer').count(),1,'Use one consolidated footer');
 assert.equal(await page.locator('#grid .card').count(),failed?0:8);
 assert.equal(await page.locator('#grid .card h3').count(),failed?0:8,'Beach headings must be below section headings');
 assert.equal(await page.locator('#grid .card h2').count(),0);
 assert.equal(await page.locator('#agora h2').count(),1);
 const coverage=page.locator('#pontos-da-previsao');
 assert.equal(await coverage.count(),1,'Keep one coverage summary even during a model outage');
 const coverageText=await coverage.innerText();
 for (const location of ['Bertioga','Guarujá','Santos','São Sebastião','Maresias','Camburizinho','Praia da Baleia','Itamambuca','Ubatuba'])
  assert(coverageText.includes(location),`Missing forecast location: ${location}`);
 assert.match(coverageText,english?/Regional points do not represent every beach/:/Os pontos regionais não representam todas as praias/);
 assert.equal(await coverage.getByRole('link',{name:english?'Compare daily maximum wave heights':'Compare as alturas máximas por dia',exact:true}).getAttribute('href'),'#sete-dias');
 assert((await page.locator('#ftable caption').innerText()).trim(),'Forecast table needs an accessible caption');
 assert.equal(await page.locator('.table-scroll').getAttribute('tabindex'),'0');
 assert.equal(await page.locator('.table-scroll').getAttribute('role'),'region');
 if(!failed){
  assert.equal(await page.locator('#fhead th[scope="col"]').count(),8,'Beach plus seven day column headers');
  assert.equal(await page.locator('#fbody th[scope="row"]').count(),8,'Beach names must identify table rows');
  assert.equal(await page.locator('#grid .card .big').first().innerText(),'0.8 m');
  assert.equal(await page.locator('#grid .card .badge').first().getAttribute('class'),'badge ok');
  assert.match(await page.locator('#grid .card .badge').first().innerText(),english?/0\.8 to under 1\.5 m/:/0,8 a menos de 1,5 m/);
  const bandCells=page.locator('#fbody tr:first-child td');
  assert.deepEqual(await bandCells.allTextContents(),['0.7','0.8','1.4','1.5','0.0','1.5','0.8']);
  assert.deepEqual(await bandCells.evaluateAll(cells=>cells.map(c=>c.className)),['cell-boa','cell-ok','cell-ok','cell-ruim','cell-boa','cell-ruim','cell-ok']);
 }else{
  assert.equal(await page.locator('#fhead th').count(),1,'Do not show dated columns for total outage');
  assert.equal(await page.locator('#fbody th[scope="row"]').count(),0,'Do not show stale rows after failure');
 }
 const activeLanguage=page.locator('.language-switch a[aria-current="page"]');
 assert.equal(await activeLanguage.count(),1,'Only one language is current');
 assert.equal(await activeLanguage.getAttribute('lang'),english?'en':'pt-BR');
 assert.equal(await page.locator('html').getAttribute('lang'),english?'en':'pt-BR');
 const languageContrast=await page.locator('.language-switch a').evaluateAll(links=>{
  const rgba=value=>{const parts=value.match(/[\d.]+/g).map(Number);return [parts[0],parts[1],parts[2],parts[3]??1];};
  const over=(front,back)=>front.slice(0,3).map((channel,i)=>channel*front[3]+back[i]*(1-front[3]));
  const luminance=rgb=>rgb.map(c=>{c/=255;return c<=.04045?c/12.92:((c+.055)/1.055)**2.4;}).reduce((v,c,i)=>v+c*[.2126,.7152,.0722][i],0);
  return links.map(link=>{
   let background=[255,255,255];
   const ancestors=[];
   for(let el=link;el;el=el.parentElement) ancestors.unshift(el);
   for(const el of ancestors) background=over(rgba(getComputedStyle(el).backgroundColor),background);
   const foreground=over(rgba(getComputedStyle(link).color),background);
   const l1=luminance(foreground),l2=luminance(background);
   const rect=link.getBoundingClientRect();
   return {label:link.textContent,ratio:(Math.max(l1,l2)+.05)/(Math.min(l1,l2)+.05),visible:rect.width>0&&rect.height>0};
  });
 });
 for(const link of languageContrast){
  assert(link.visible,`Language link is hidden: ${link.label}`);
  assert(link.ratio>=4.5,`Language link lacks contrast: ${link.label} (${link.ratio.toFixed(2)}:1)`);
 }
}

async function assertForecastTime(page,english){
 const status=page.locator('#updated-now');
 const firstDates=page.locator('#fhead th');
 const heights=page.locator('#fbody tr:first-child td');
 const bertioga=page.locator('#grid .card').filter({hasText:'Bertioga'});
 assert.match(await status.textContent(),english?/23:52.*Marine: 6\/8.*Wind: 7\/8.*Daily forecast: 8\/8/:/23:52.*Mar: 6\/8.*Vento: 7\/8.*Previsão diária: 8\/8/);
 assert.deepEqual(await heights.allTextContents(),['—','1.5','1.9','—','—','—','—']);
 assert.match(await bertioga.innerText(),english?/23:30 – 23:45 \(outside the checked time\)/:/23:30 – 23:45 \(fora do horário consultado\)/);
 assert.doesNotMatch(await bertioga.innerText(),/12 km\/h/);
 assert.equal(await page.locator('#grid .card').filter({hasText:'Guarujá'}).locator('.big').count(),0,'Reject missing marine timestamp');
 assert.equal(await page.locator('#grid .card').filter({hasText:'Santos'}).locator('.big').count(),0,'Reject invalid marine date');
 assert.match(await firstDates.nth(1).textContent(),/15\/11/);
 assert.equal(await page.locator('[data-slot-end]:visible').count(),0);
 await page.clock.runFor(8*60*1000+500);
 assert.equal(await page.locator('#grid .card').count(),8,'Do not request again at the end of the slot');
 assert.match(await firstDates.nth(1).textContent(),/16\/11/,'Use São Paulo day, not the device day');
 assert.match(await firstDates.nth(7).textContent(),/22\/11/);
 assert.deepEqual(await heights.allTextContents(),['1.5','1.9','—','—','—','—','9.9']);
 assert.match(await bertioga.innerText(),english?/23:45 – 2026-11-16 00:00 \(interval has ended\)/:/23:45 – 2026-11-16 00:00 \(intervalo encerrado\)/);
 await page.clock.runFor(7*60*1000+500);
 await page.waitForFunction(()=>/indisponíveis|Data unavailable/.test(document.querySelector('#updated-now').textContent));
 assert.equal(await page.locator('#grid .card').count(),0,'Remove all stale cards on failed refresh');
 assert.equal(await firstDates.count(),1);
 assert.equal(await page.locator('#fbody th[scope="row"]').count(),0);
}

(async()=>{
 const raw=fs.readFileSync('index.html','utf8');
 // Render only the reviewed local styles/scripts and synthetic forecasts.
 // Keep an inert iframe of the same size so map layout is included without an external request.
 const html=raw.replace(/<script\b[^>]*\bsrc=[^>]*>[\s\S]*?<\/script>/gi,'')
  .replace(/<iframe\b([^>]*)>[\s\S]*?<\/iframe>/gi,(_,attributes)=>`<iframe ${attributes.replace(/\bsrc=["'][^"']*["']/gi,'')} srcdoc="<p>Mapa externo desativado nesta captura isolada.</p>"></iframe>`)
  .replace(/<link\b[^>]*href=["']https?:[^>]*>/gi,'');
 assert(!/<(?:input|textarea)\b/i.test(html),'Unexpected user-data fields');
 const browser=await chromium.launch({headless:true});
 try {
  for(const width of widths) for(const failed of [false,true]){
   const {page,errors}=await fixturePage(browser,html,width,failed);
   await assertLayout(page,width,failed);
   if(captureWidths.has(width)){
    await page.evaluate(()=>{
     const b=document.createElement('div');b.id='qa-watermark';b.textContent='PRÉVIA DE TESTE • DADOS FICTÍCIOS • NÃO USAR PARA NAVEGAÇÃO OU SURF';
     b.style.cssText='position:fixed;bottom:0;left:0;right:0;z-index:2147483647;background:#ffef00;color:#000;padding:12px;font:bold 16px sans-serif;text-align:center';document.body.append(b);
     document.querySelectorAll('#grid .card').forEach(c=>c.insertAdjacentHTML('afterbegin','<strong>DADOS FICTÍCIOS</strong>'));
    });
    const text=await page.locator('body').innerText();
    assert(text.includes('DADOS FICTÍCIOS'));
    assert(!/Bearer\s|ghp_|github_pat_|password\s*[:=]|access_token\s*[:=]/i.test(text),'Sensitive-looking content');
    await page.screenshot({path:'qa-screenshots/central-'+width+'-'+(failed?'unavailable':'fixture')+'.png',fullPage:true});
   }
   assert.deepEqual(errors,[],'Unexpected page errors');
   console.log('PASS isolated responsive layout',width,failed?'unavailable':'seven-day fixture');
   await page.close();
  }
  // Test keyboard navigation and both languages, using intercepted pages only.
  for(const width of widths) for(const english of [false,true]){
   const {page,errors,destination}=await fixturePage(browser,html,width,false,english);
   await assertLayout(page,width,false,english);
   await page.keyboard.press('Tab');
   assert(await page.locator('a[href="#conteudo"]').evaluate(el=>el===document.activeElement&&el.matches(':focus-visible')),'Skip link must be the first visible keyboard focus');
   await page.keyboard.press('Enter');
   assert.equal(new URL(page.url()).hash,'#conteudo');
   for(const id of ['agora','sete-dias','mapa','fontes','faq']){
    const link=page.locator(`.section-nav a[href="#${id}"]`);
    assert.equal(await link.count(),1,`Missing section shortcut: ${id}`);
    assert.equal(await page.locator(`#${id}`).count(),1,`Missing or duplicate section target: ${id}`);
    await link.press('Enter');
    assert.equal(new URL(page.url()).hash,'#'+id);
   }
   await page.locator('#pontos-da-previsao a').press('Enter');
   assert.equal(new URL(page.url()).hash,'#sete-dias');
   assert.equal(await page.locator('#sete-dias:target').count(),1,'Coverage shortcut must reach the actual seven-day section');
   const scroller=page.locator('.table-scroll');
   const canScroll=await scroller.evaluate(el=>el.scrollWidth>el.clientWidth);
   if(canScroll){
    await scroller.focus();
    assert(await scroller.evaluate(el=>el.matches(':focus-visible')),'Scrollable table needs a visible keyboard focus');
    const before=await page.locator('#fbody th[scope="row"]').first().boundingBox();
    await scroller.press('ArrowRight');
    await page.waitForFunction(()=>document.querySelector('.table-scroll').scrollLeft>0);
    const after=await page.locator('#fbody th[scope="row"]').first().boundingBox();
    assert(Math.abs(after.x-before.x)<=1,'Beach name column must stay visible while the table scrolls');
   }
   const link=page.getByRole('link',{name:english?'Main app':'App principal',exact:true});
   assert.equal(await link.count(),1);
   assert.equal(await link.getAttribute('href'),destination);
   await link.press('Tab');
   await page.getByRole('link',{name:english?'Safety guide':'Guia de segurança',exact:true}).press('Shift+Tab');
   assert.ok(await link.evaluate(el=>el===document.activeElement&&el.matches(':focus-visible')));
   await link.press('Enter');
   await page.waitForURL(destination);
   await page.goBack({waitUntil:'domcontentloaded'});
   const alertLink=page.getByRole('link',{name:english?/ASF Alerta safety FAQ \(in Portuguese\)/:/Perguntas de segurança no ASF Alerta/});
   assert.equal(await alertLink.count(),1);
   assert.equal(await alertLink.getAttribute('href'),'https://alerta.asf.surf/#faq');
   assert.equal(await alertLink.getAttribute('hreflang'),'pt-BR');
   await alertLink.press('Enter');
   await page.waitForURL('https://alerta.asf.surf/#faq');
   assert.equal(await page.locator('#faq:target').innerText(),'Perguntas frequentes');
   assert.deepEqual(errors,[],'Unexpected page errors');
   console.log('PASS keyboard, language and footer links',width,english?'EN':'PT');
   await page.close();
  }
  for(const english of [false,true]){
   const {page,errors}=await fixturePage(browser,html,390,false,english,true);
   await assertForecastTime(page,english);
   assert.deepEqual(errors,[],'Unexpected page errors after refreshing');
   console.log('PASS dated forecasts, slot expiry, midnight and failed refresh',english?'EN':'PT');
   await page.close();
  }
 }finally{await browser.close();}
})();
