import { _electron as electron } from '@playwright/test';
import electronPath from 'electron';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const root=await mkdtemp(join(tmpdir(),'qidu-browser-diagnosis-')); await mkdir(join(root,'library'));
const out='reports/browser-repair-live-'+Date.now(); await mkdir(out,{recursive:true});
const env={...process.env,QIDU_DATA_DIR:join(root,'library')}; delete env.ELECTRON_RUN_AS_NODE;
let app; const report={observations:[],cleanup:false};
try {
app=await electron.launch({executablePath:electronPath,args:['.','--user-data-dir='+join(root,'chromium')],env}); const page=await app.firstWindow();
await app.evaluate(({app})=>{globalThis.audit=[];app.on('web-contents-created',(_,wc)=>{
wc.on('will-frame-navigate',e=>globalThis.audit.push({event:'frame',url:e.url,main:e.isMainFrame,prevented:e.defaultPrevented}));
wc.on('did-fail-load',(_,code,description,url,main)=>globalThis.audit.push({event:'fail',code,description,url,main}));
wc.on('will-redirect',(_,url,isInPlace,isMainFrame)=>globalThis.audit.push({event:'redirect',url,main:isMainFrame}));
});});
for(const [engine,url] of [['cnki','https://kns.cnki.net/kns8s/defaultresult/index?kw=%E6%95%B0%E6%8D%AE-%E6%9C%BA%E7%90%86%E6%9D%83%E9%87%8D%E5%8A%A8%E6%80%81%E8%B0%83%E8%8A%82%E9%A9%B1%E5%8A%A8%E7%9A%84%E5%8E%8B%E8%A3%82%E7%A0%82%E5%A0%B5%E9%A3%8E%E9%99%A9%E9%A2%84%E8%AD%A6%E6%A8%A1%E5%9E%8B']]) {
await app.evaluate(()=>{globalThis.audit=[];}); await page.evaluate(url=>window.qidu.embeddedBrowserNavigate(url),url); await page.evaluate(()=>window.qidu.embeddedBrowserSetBounds({x:0,y:0,width:1200,height:760}));
await new Promise(r=>setTimeout(r,15000));
const closing=await app.evaluate(async({BrowserWindow})=>{const view=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>'webContents' in v);return view.webContents.executeJavaScript("(()=>{const close=document.querySelector('.verifybox-close'); if(!close)return false;close.click();return true;})()");});
await new Promise(r=>setTimeout(r,500));
const observation=await app.evaluate(async({BrowserWindow},url)=>{const owner=BrowserWindow.getAllWindows()[0];const view=owner.contentView.children.find(v=>'webContents' in v);const wc=view.webContents;return {events:globalThis.audit,proxy:await wc.session.resolveProxy(url),url:wc.getURL(),title:wc.getTitle(),body:await wc.executeJavaScript('document.body?.innerText.slice(0,1000)').catch(()=>''),layout:await wc.executeJavaScript('JSON.stringify({width:innerWidth,height:innerHeight,elements:Array.from(document.querySelectorAll("iframe,canvas,.verifybox,.verify-bar-area")).map(e=>({tag:e.tagName,src:e.getAttribute("src"),class:e.className,rect:e.getBoundingClientRect().toJSON()}))})'),frames:wc.mainFrame.framesInSubtree.map(f=>({url:f.url})),image:(await wc.capturePage()).toPNG().toString('base64')};},url);
await writeFile(out+'/'+engine+'.png',Buffer.from(observation.image,'base64'));delete observation.image;observation.state=await page.evaluate(()=>window.qidu.embeddedBrowserState());report.observations.push({engine,closing,...observation});
await page.evaluate(()=>window.qidu.embeddedBrowserClose());
}
} catch(e){report.error=String(e.stack||e);process.exitCode=1;} finally {if(app){await app.evaluate(({BrowserWindow})=>{for(const w of BrowserWindow.getAllWindows())w.destroy();});await app.close();}await rm(root,{recursive:true,force:true,maxRetries:3});report.cleanup=true;await writeFile(out+'/report.json',JSON.stringify(report,null,2));console.log(JSON.stringify({out,...report},null,2));}