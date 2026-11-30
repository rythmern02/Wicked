// Real browser recording of the local SDK showcase. No synthetic successful responses.
const fs=require('node:fs');
const path=require('node:path');
const {chromium}=require(process.env.WICKED_PLAYWRIGHT_MODULE || '/private/tmp/wicked-video-tools/node_modules/playwright');
const root=path.resolve(__dirname,'../..'), out=path.join(root,'out/demo');
const timeline=JSON.parse(fs.readFileSync(path.join(out,'timeline.json'),'utf8'));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.WICKED_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
 const context=await browser.newContext({viewport:{width:1920,height:1080},deviceScaleFactor:1,recordVideo:{dir:path.join(out,'raw'),size:{width:1920,height:1080}}});
 const created=Date.now(); const page=await context.newPage(); const video=page.video();
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:5173/');await page.getByText('Local SDK ready',{exact:true}).waitFor();
 await page.waitForTimeout(500);
 await page.addStyleTag({content:`
 #demo-cursor{position:fixed;z-index:99999;top:0;left:0;width:24px;height:24px;border:2px solid #b6f36b;border-radius:50%;pointer-events:none;background:#b6f36b22;box-shadow:0 0 28px #b6f36b44;transition:transform .6s cubic-bezier(.22,1,.36,1)}
 #demo-chapter{position:fixed;right:36px;top:94px;z-index:1000;pointer-events:none;max-width:560px;padding:14px 20px;border:1px solid #536341;background:#101411ef;border-radius:9px;font:500 15px -apple-system,BlinkMacSystemFont,Arial,sans-serif;letter-spacing:.25px;color:#f0f3ed;box-shadow:0 10px 60px #0003}
 #demo-chapter small{display:block;color:#b6f36b;font:10px monospace;letter-spacing:2px;margin-bottom:6px}
 #demo-stage{position:fixed;inset:0;z-index:9999;display:flex;flex-direction:column;align-items:center;justify-content:center;pointer-events:none;background:radial-gradient(ellipse at 75% 25%,#263d20 0,transparent 52%),#101411;color:#f0f3ed;overflow:hidden;text-align:center}
 #demo-stage:before{content:'';position:absolute;inset:0;background-image:linear-gradient(#ffffff06 1px,transparent 1px),linear-gradient(90deg,#ffffff06 1px,transparent 1px);background-size:100px 100px;mask-image:linear-gradient(transparent,#000,transparent)}
 #demo-stage img{width:460px;position:relative;margin-bottom:38px}#demo-stage h1{font-size:90px;letter-spacing:-5px;line-height:1.1;position:relative;max-width:1200px}#demo-stage p{font-size:25px;color:#aab4a7;margin-top:30px;position:relative}#demo-stage .stage-tag{color:#b6f36b;font:13px monospace;letter-spacing:4px;position:relative;margin-bottom:30px}#demo-stage .stage-badges{display:flex;gap:20px;position:relative;margin-top:50px}.stage-badges span{border:1px solid #405037;padding:14px 22px;border-radius:30px;font-size:14px;color:#b6f36b}
 `});
 await page.evaluate(()=>{for(const id of ['demo-cursor','demo-chapter']){const el=document.createElement('div');el.id=id;document.body.append(el)}document.querySelector('#demo-cursor').style.transform='translate(1800px,930px)';});
 const stage=async(end=false)=>{await page.evaluate(end=>{
  document.querySelector('#demo-stage')?.remove();const s=document.createElement('div');s.id='demo-stage';
  s.innerHTML=`<div class="stage-tag">${end?'BUILT ON MIDNIGHT':'PRIVATE EXECUTION. VERIFIABLE RULES.'}</div><img src="/wicked-logo.svg" alt="Wicked"><h1>${end?'Move size in silence.':'Your edge deserves<br>some privacy.'}</h1><p>${end?'Explore the SDK. Test the lifecycle. Build with Wicked.':'A real SDK. A working reference lifecycle. An execution foundation.'}</p><div class="stage-badges"><span>Engineering preview</span><span>${end?'89 simulator tests · 10 real-proof devnet checks':'Actual SDK + compiled-contract simulation'}</span></div>`;
  document.body.append(s);s.animate([{opacity:0},{opacity:1}],{duration:700,fill:'forwards'});
  [...s.children].forEach((el,i)=>el.animate([{opacity:0,transform:'translateY(25px)'},{opacity:1,transform:'translateY(0)'}],{duration:900,delay:i*90,fill:'both',easing:'cubic-bezier(.22,1,.36,1)'}));
 },end);};
 const hideStage=async()=>{await page.evaluate(()=>{const s=document.querySelector('#demo-stage');if(s){s.animate([{opacity:1},{opacity:0}],{duration:650,fill:'forwards'});setTimeout(()=>s.remove(),660)}});await delay(700)};
 const chapter=async(title,index)=>{await page.evaluate(({title,index})=>{const e=document.querySelector('#demo-chapter');e.innerHTML='';const small=document.createElement('small');small.textContent=`WICKED / PRODUCT WALKTHROUGH / ${String(index).padStart(2,'0')}`;e.append(small,document.createTextNode(title));e.animate([{opacity:0,transform:'translateY(-8px)'},{opacity:1,transform:'translateY(0)'}],{duration:500,fill:'forwards'});},{title,index});};
 const focus=async(selector)=>{await page.locator(selector).first().evaluate(e=>{e.scrollIntoView({behavior:'smooth',block:'center'});e.animate([{boxShadow:'0 0 0 0 #b6f36b00'},{boxShadow:'0 0 0 2px #b6f36b88,0 0 55px #b6f36b11'},{boxShadow:'0 0 0 0 #b6f36b00'}],{duration:2600});});await delay(650);};
 const click=async(selector)=>{const el=page.locator(selector).first();await el.scrollIntoViewIfNeeded();const b=await el.boundingBox();if(!b)throw new Error('Invisible '+selector);const x=b.x+b.width*.5,y=b.y+b.height*.5;await page.evaluate(({x,y})=>document.querySelector('#demo-cursor').style.transform=`translate(${x-12}px,${y-12}px)`,{x,y});await page.mouse.move(x,y,{steps:18});await delay(650);await el.click();await page.evaluate(()=>document.querySelector('#demo-cursor').animate([{opacity:1,scale:1},{opacity:.3,scale:1.8},{opacity:1,scale:1}],{duration:500}));await delay(350);};
 const nav=async(name)=>{await click(`[data-view="${name}"]`);await page.evaluate(()=>scrollTo({top:0,behavior:'smooth'}));await delay(500);};
 const seal=async()=>{await click('#preview-button');await page.waitForFunction(()=>!document.querySelector('#simulate').disabled);};
 await stage();const lead=(Date.now()-created)/1000;const start=Date.now();
 for(let i=0;i<timeline.scenes.length;i++){
  const s=timeline.scenes[i];await delay(Math.max(0,s.start*1000-(Date.now()-start)));await chapter(s.title,i+1);
  switch(s.action){
   case 'intro':await delay(1000);await page.screenshot({path:path.join(out,'wicked-thumbnail.png')});break;
   case 'overview':await hideStage();await page.evaluate(()=>scrollTo({top:0,behavior:'smooth'}));await focus('.stats');break;
   case 'order':await focus('.order-card');await click('#buy');await page.locator('#lots').fill('250');await delay(500);await page.locator('#limit').fill('105');break;
   case 'seal':await seal();await focus('#commitment-box');break;
   case 'limit':await page.locator('#limit').fill('90');await click('#preview-button');await page.getByText(/limit does not cross/).first().waitFor();await focus('#notice');break;
   case 'settle':await page.locator('#limit').fill('105');await seal();await click('#simulate');await page.getByText(/Simulation settled 250 lots/).waitFor();await focus('.activity');break;
   case 'vault':await nav('vault');await focus('#vault-notes');if(await page.locator('.note').count()!==5)throw new Error('Expected five real output commitments');break;
   case 'audit':await nav('audit');await click('#audit');await page.getByText('Journal verified',{exact:true}).waitFor();await focus('#audit-result');break;
   case 'omission':await click('#audit');await page.getByText('Journal verified',{exact:true}).waitFor();await focus('#audit-result');break;
   case 'withdraw':await nav('vault');await click('#withdraw');await page.getByText('Simulator withdrawal complete',{exact:true}).waitFor();await focus('#withdraw-result');break;
   case 'rfq':await nav('trade');await click('#rfq');await page.getByText('2 signed quotes verified',{exact:true}).waitFor();await focus('#rfq-result');break;
   case 'sell':await focus('.order-card');await click('#sell');await page.locator('#lots').fill('75');await seal();await focus('.estimate');break;
   case 'sdk':await nav('sdk');await focus('pre');await delay(1300);await focus('#deployment-address');break;
   case 'evidence':await page.evaluate(()=>scrollTo({top:0,behavior:'smooth'}));await focus('.audit-cards');break;
   case 'outro':await stage(true);break;
  }
  console.log(`Captured ${i+1}/${timeline.scenes.length}: ${s.action}`);
  await delay(Math.max(0,(s.start+s.duration)*1000-(Date.now()-start)));
 }
 await delay(300);await context.close();const raw=await video.path();fs.copyFileSync(raw,path.join(out,'capture.webm'));
 await browser.close();if(errors.length)throw new Error(errors.join('\n'));
 fs.writeFileSync(path.join(out,'capture.json'),JSON.stringify({leadSeconds:lead,duration:timeline.duration,width:1920,height:1080,actualBrowserActions:true},null,2));
 console.log('Recording saved.');
})().catch(e=>{console.error(e);process.exit(1)});
