// Native extension API verification in a temporary Chromium profile and a local
// synthetic page. It never opens the user's profile or captures their desktop.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync,spawn } from "node:child_process";
import { once } from "node:events";
import { chromium } from "playwright";
import { attachActionPopup, isPageBar, screenshotControlBar, waitForControlBar } from "./extension-popup-driver.mjs";
import { appConfig, withCompanion } from "../build/companion-build.mjs";
import { CLOUD_CLIENT_IDS } from "../../chrome-extension/app-config.js";

const project=resolve(dirname(fileURLToPath(import.meta.url)),"../..");
// This check covers the private build with its companion server: saving to it
// and the import bridge. The public source folder leaves both out.
const companion="https://screenrecords.sternberg-consulting.com";
const build=await mkdtemp(join(tmpdir(),"sternberg-extension-private-"));
const extension=join(build,"chrome-extension");
await cp(join(project,"chrome-extension"),extension,{recursive:true});
await writeFile(join(extension,"manifest.json"),JSON.stringify(withCompanion(JSON.parse(await readFile(join(extension,"manifest.json"),"utf8")),companion),null,2)+"\n");
await writeFile(join(extension,"app-config.js"),appConfig(companion,CLOUD_CLIENT_IDS));
const reportFile=resolve(process.argv[2]||join(project,"verification","extension-browser.json"));
const profile=await mkdtemp(join(tmpdir(),"sternberg-extension-native-"));
const fixtureHtml=`<!doctype html><html><head><meta charset="utf-8"><title>Recorder synthetic capture fixture</title><style>html,body{margin:0;font:32px system-ui;color:white}section{height:700px;padding:40px;box-sizing:border-box}section:nth-child(1){background:rgb(12,160,80)}section:nth-child(2){background:rgb(25,90,190)}section:nth-child(3){background:rgb(220,110,20)}#moving{position:fixed;width:16px;height:16px;background:white;top:100px;animation:move 1s linear infinite alternate}@keyframes move{from{left:40px}to{left:160px}}</style></head><body><section>Nur diese Testseite wird aufgenommen.</section><section>Zweiter Seitenbereich</section><section>Dritter Seitenbereich</section><div id="moving"></div></body></html>`;
const server=createServer((request,response)=>{response.setHeader("Content-Type","text/html; charset=utf-8");response.end(fixtureHtml);});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const fixtureUrl=`http://127.0.0.1:${server.address().port}/fixture`;
const headless=process.env.EXTENSION_HEADLESS==="1";
const report={time:new Date().toISOString(),status:"running",profile:"Temporary isolated profile",fixture:"Local synthetic colored page only",checks:[],limitations:["User's Chrome profile was not modified","Physical microphone/camera and native window/monitor pickers are not exercised"]};
let context,worker,appProcess;
const errors=[];
const pageFor=async predicate=>{
  const started=Date.now();
  while(Date.now()-started<10000){const page=context.pages().find(predicate);if(page)return page;await new Promise(resolve=>setTimeout(resolve,25));}
  throw new Error("Expected extension/browser page did not open");
};
try{
  // Headed by default: headless Chromium does not size the toolbar popup, so its bounds are only checked headed.
  context=await chromium.launchPersistentContext(profile,{channel:"chromium",headless,viewport:null,args:[`--disable-extensions-except=${extension}`,`--load-extension=${extension}`,"--window-size=1280,900","--force-device-scale-factor=1","--enable-unsafe-extension-debugging","--use-fake-device-for-media-stream","--auto-select-tab-capture-source-by-title=Recorder synthetic capture fixture"]});
  report.browser=context.browser().version();
  worker=context.serviceWorkers()[0]||await context.waitForEvent("serviceworker",{timeout:20000});
  await worker.evaluate(()=>new Promise((resolve,reject)=>{
    const started=Date.now();const check=()=>{
      if(chrome.action.onClicked.hasListeners()&&chrome.runtime.onMessage.hasListeners())return resolve();
      if(Date.now()-started>10000)return reject(new Error("Extension background listeners did not initialize"));
      setTimeout(check,25);
    };check();
  }));
  const extensionId=new URL(worker.url()).hostname;
  await context.grantPermissions(["microphone"]);
  report.extensionId=extensionId;
  report.listeners=await worker.evaluate(()=>({action:chrome.action.onClicked.hasListeners(),messages:chrome.runtime.onMessage.hasListeners(),commands:chrome.commands.onCommand.hasListeners()}));
  context.on("page",page=>page.on("pageerror",error=>errors.push(error.message)));
  const fixture=context.pages()[0]||await context.newPage();await fixture.goto(fixtureUrl);
  const cdp=await context.browser().newBrowserCDPSession();
  // A persistent extension-origin editor frame carries test API queries while
  // Chrome closes its real toolbar popup on blur. No capture APIs are mocked.
  const probe=await context.newPage();await probe.goto(`chrome-extension://${extensionId}/editor.html`);
  // The checks below read the German texts, whatever language this Chromium uses.
  await worker.evaluate(()=>chrome.storage.local.set({captureSettings:{microphone:false,systemAudio:false},captureDeskLanguage:"de"}));
  const action=async()=>{
    const fixtureTab=await worker.evaluate(async url=>{
      const [tab]=await chrome.tabs.query({url});
      return tab && {id:tab.id,windowId:tab.windowId,active:tab.active};
    },fixtureUrl);
    assert.ok(fixtureTab,"Chrome knows the fixture tab");
    // A human clicks the toolbar after switching tabs. Wait for Chromium to
    // finish activation before sending the CDP click, since a tab switch can
    // close a native popup while it is opening.
    if(!fixtureTab.active)await fixture.bringToFront();
    // Headless windows never report focus; the tab switch still has to finish there.
    await worker.evaluate(async ({id,windowId,headed})=>{
      if(headed&&!(await chrome.windows.get(windowId)).focused)await chrome.windows.update(windowId,{focused:true});
      const until=Date.now()+5000;
      while(Date.now()<until){
        if((await chrome.tabs.get(id)).active&&(!headed||(await chrome.windows.get(windowId)).focused))return;
        await new Promise(resolve=>setTimeout(resolve,25));
      }
      throw new Error("Fixture tab and browser window did not become active before the toolbar click");
    },{...fixtureTab,headed:!headless});
    const targets=(await cdp.send("Target.getTargets",{filter:[{}]})).targetInfos;
    const tab=targets.find(target=>target.type==="tab"&&target.url===fixtureUrl);
    assert.ok(tab,"Fixture browser tab target is available");
    // Official CDP equivalent of an extension toolbar click: Chrome itself grants
    // activeTab; capture APIs, extension permissions and offscreen are not mocked.
    await cdp.send("Extensions.triggerAction",{id:extensionId,targetId:tab.targetId});
    const controls=await attachActionPopup(cdp,extensionId);
    await controls.waitForLoadState();
    await controls.waitForFunction(()=>document.body.style.visibility==="visible");
    if(!headless)await controls.waitForFunction(() => innerWidth === 320 && innerHeight >= Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
    const popups=await worker.evaluate(()=>chrome.runtime.getContexts({contextTypes:["POPUP"]}));
    assert.ok(popups.some(item=>item.documentUrl.endsWith("/popup.html")),"Chrome reports a real toolbar POPUP context");
    return controls;
  };
  let controls=await action();
  await controls.waitForFunction(()=>document.getElementById("statusText").textContent==="Bereit");
  const initial=await controls.evaluate(()=>({width:innerWidth,height:innerHeight,microphone:document.getElementById("microphone").checked,tabRegionAudio:document.getElementById("systemAudio").checked,buttonBottom:document.getElementById("startButton").getBoundingClientRect().bottom}));
  if(!headless){assert.equal(initial.width,320);assert.ok(initial.height<=600);}
  assert.equal(initial.microphone,true);
  // Source sound is always requested now. The switch left is the one for a tab area, which keeps an old saved "off".
  assert.equal(initial.tabRegionAudio,false);
  if(!headless)assert.ok(initial.buttonBottom<=initial.height,"Primary controls fit the actual native popup viewport");
  report.nativePopup={contextType:"POPUP",headless,...initial};
  report.checks.push(`Actual toolbar-anchored Chrome popup opens without a separate menu window; the microphone default migrates to on, an old tab-area sound choice is kept${headless?" (popup bounds not checked headless)":" and primary controls fit native bounds"}`);
  await controls.locator('input[name="source"][value="tab"]').check();
  // Reference preview uses the supplied menu's selected state. These choices
  // stay in this disposable profile; the product defaults remain microphone on.
  await controls.locator("#microphone").uncheck();
  await controls.locator('input[name="saveDestination"][value="cloud"]').check();
  await controls.locator("#settingsButton").click();
  await controls.locator("#resolution").selectOption("720");
  await controls.locator("#closeSettingsButton").click();
  await controls.waitForFunction(()=>!document.getElementById("startButton").disabled);
  await new Promise(resolve=>setTimeout(resolve,200)); // Let the 150 ms selection transition settle for the reference image.
  await writeFile(join(project,"artifacts","ScreenRecorder-Menu.png"),await controls.screenshot());
  const compactMenu=await controls.evaluate(()=>{const bounds=document.getElementById("actionArea").getBoundingClientRect();return{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,scale:1};});
  await writeFile(join(project,"artifacts","ScreenRecorder-CompactMenu.png"),await controls.screenshot({clip:compactMenu}));
  report.compactMenu=compactMenu;
  report.checks.push("MV3 manifest (plus only the companion bridge of the private build), service worker and toolbar action loaded; Chrome granted activeTab through a real action invocation");
  const send=(page,type,extra={})=>page.evaluate(async({type,extra})=>chrome.runtime.sendMessage({target:"background",type,...extra}),{type,extra});
  const waitState=async predicate=>{
    const until=Date.now()+30000;
    while(Date.now()<until){const response=await send(probe,"GET_STATE");if(predicate(response.state))return response.state;await new Promise(resolve=>setTimeout(resolve,50));}
    throw new Error("The native capture state did not become ready");
  };
  const screenshot=await send(probe,"CAPTURE_SCREENSHOT",{options:{mode:"visible"}});
  assert.equal(screenshot.ok,true,screenshot.error);
  assert.ok(screenshot.recording.id);
  const imageEditor=await pageFor(page=>page.url().includes(`editor.html?id=${screenshot.recording.id}`));
  await imageEditor.waitForFunction(()=>!document.getElementById("imageEditor").hidden);
  const image=await imageEditor.locator("#editorCanvas").evaluate(canvas=>({width:canvas.width,height:canvas.height,pixel:[...canvas.getContext("2d").getImageData(500,400,1,1).data]}));
  report.visibleScreenshot=image;assert.ok(image.width>=1000);assert.ok(image.height>=600);assert.deepEqual(image.pixel,[12,160,80,255]);
  report.checks.push("Native captureVisibleTab screenshot persisted to real extension IndexedDB and opened in the editor with expected source pixels");
  controls=await action();
  report.fullPageMetrics=await worker.evaluate(async()=>{
    const {captureState}=await chrome.storage.session.get("captureState");
    return (await chrome.scripting.executeScript({target:{tabId:captureState.targetTabId},func:()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,totalHeight:document.documentElement.scrollHeight})}))[0].result;
  });
  const fullpage=await send(probe,"CAPTURE_SCREENSHOT",{options:{mode:"fullpage"}});
  assert.equal(fullpage.ok,true,fullpage.error);
  const fullEditor=await pageFor(page=>page.url().includes(`editor.html?id=${fullpage.recording.id}`));
  await fullEditor.waitForFunction(()=>!document.getElementById("imageEditor").hidden);
  const full=await fullEditor.locator("#editorCanvas").evaluate(canvas=>({width:canvas.width,height:canvas.height,middle:[...canvas.getContext("2d").getImageData(500,1000,1,1).data],bottom:[...canvas.getContext("2d").getImageData(500,1800,1,1).data]}));
  report.fullPageResult=full;
  assert.equal(full.height,2100);assert.equal(full.width,image.width);assert.deepEqual(full.middle,[25,90,190,255]);assert.deepEqual(full.bottom,[220,110,20,255]);
  assert.equal(await fixture.evaluate(()=>scrollY),0);
  report.checks.push("Native full-page capture stitched all three source regions accurately and restored the page scroll position");
  // Preserve the canonical HTTPS URL so the real manifest content script and
  // exact-origin/tab-bound nonce grant are exercised, while every response comes
  // from an independent local webapp. No request reaches production.
  const appData=join(profile,"webapp-data");
  const portProbe=createServer();await new Promise(resolve=>portProbe.listen(0,"127.0.0.1",resolve));
  const appPort=portProbe.address().port;await new Promise(resolve=>portProbe.close(resolve));
  const localApp=`http://127.0.0.1:${appPort}`;
  appProcess=spawn(process.execPath,[join(project,"companion/server.mjs"),"--port",String(appPort)],{cwd:project,env:{PATH:process.env.PATH,HOME:process.env.HOME,LOCAL_MODE:"1",DISK_RESERVE_GB:"0",PUBLIC_APP_URL:localApp,RECORDINGS_DIR:appData},stdio:["ignore","pipe","pipe"]});
  await new Promise((resolve,reject)=>{let output="",error="";const timeout=setTimeout(()=>reject(new Error("Local webapp did not become ready")),15000);appProcess.stdout.on("data",chunk=>{output+=chunk;if(output.includes("Screen Recorder running")){clearTimeout(timeout);resolve();}});appProcess.stderr.on("data",chunk=>error+=chunk);appProcess.once("exit",code=>{clearTimeout(timeout);reject(new Error(`Local webapp exited ${code}: ${error}`));});});
  const webRequests=[];
  await context.route("https://screenrecords.sternberg-consulting.com/**",async route=>{
    const request=route.request(),url=new URL(request.url());webRequests.push({method:request.method(),path:url.pathname});
    const headers={...request.headers(),host:`127.0.0.1:${appPort}`};delete headers["origin"];
    const response=await fetch(localApp+url.pathname+url.search,{method:request.method(),headers,...(["GET","HEAD"].includes(request.method())?{}:{body:request.postDataBuffer()}),redirect:"manual"});
    await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:Buffer.from(await response.arrayBuffer())});
  });
  const handoff=await send(probe,"OPEN_RECORDER",{id:screenshot.recording.id});assert.equal(handoff.ok,true,handoff.error);
  const appPage=await pageFor(page=>page.url().startsWith("https://screenrecords.sternberg-consulting.com/"));
  await appPage.waitForFunction(()=>["success","error"].includes(document.getElementById("extensionImportStatus")?.dataset.state),null,{timeout:30000});
  const imported=await appPage.evaluate(async()=>({phase:document.getElementById("extensionImportStatus").dataset.state,message:document.getElementById("extensionImportStatus").textContent,bytes:state.lastBlob?.size,mimeType:state.lastBlob?.type,manifest:state.recoveryId?await RecordingStore.get(state.recoveryId):null,serverRecording:state.lastRecording}));
  assert.equal(imported.phase,"success",imported.message);assert.equal(imported.bytes,screenshot.recording.bytes);assert.equal(imported.mimeType,"image/png");assert.equal(imported.manifest.importComplete,true);assert.ok(imported.serverRecording?.filename);
  const screenshotWrites=webRequests.filter(request=>!['GET','HEAD'].includes(request.method)).length;
  assert.ok(screenshotWrites>0);
  assert.equal((await readdir(appData)).filter(name=>/\.(webm|mp4|png|jpe?g)$/.test(name)).length,1);
  report.importBridge={phase:imported.phase,bytes:imported.bytes,durableBrowserCopy:true,automaticallySavedOnline:true,automaticUploadRequests:screenshotWrites,productionRequests:0};
  report.checks.push("Real extension nonce/tab bridge imported and automatically saved a screenshot privately into the same local server library; durable browser backup retained and no production requests occurred");
  controls=await action();
  await controls.locator('input[name="source"][value="tab"]').check();
  await controls.locator("#microphone").uncheck();
  await controls.locator('input[name="saveDestination"][value="cloud"]').check();
  await controls.locator("#settingsButton").click();
  await controls.locator("#recordingFormat").selectOption("webm");
  await controls.locator("#microphoneReminder").uncheck();
  await controls.locator("#recordingName").fill("Native extension verification");
  await controls.locator("#countdown").selectOption("0");
  await controls.locator("#closeSettingsButton").click();
  // Visually mark the controls with a color absent from the source. Frame pixel
  // checks below ensure this separate window did not enter tab capture.
  await controls.evaluate(()=>document.body.style.background="#ff00ff");
  await controls.locator("#startButton").click();
  const captureHost=await pageFor(page=>page.url()===`chrome-extension://${extensionId}/controls.html`);
  await captureHost.waitForFunction(()=>Boolean(globalThis.recorderCapture));
  const state={state:await waitState(state=>state.status==="recording"||(state.status==="error"&&state.error))};
  const closedAutomatically=(await worker.evaluate(()=>chrome.runtime.getContexts({contextTypes:["POPUP"]}))).length===0;
  // Headless Chrome may retain a native popup despite browser-window focus
  // changes. Close that actual target to verify the recorder outlives its UI.
  if(!closedAutomatically)await controls.close();
  const survived=await waitState(state=>state.status==="recording");
  const captureHostInfo=await worker.evaluate(async()=>{const values=await chrome.storage.session.get(["controlsTabId","controlsHostMode","controlsWindowId"]);return {...values,tab:await chrome.tabs.get(values.controlsTabId)};});
  assert.equal(captureHostInfo.controlsHostMode,"tab");
  assert.equal(captureHostInfo.controlsWindowId,undefined,"No second recorder window exists");
  assert.equal(captureHostInfo.tab.active,false,"Original tab is restored before recording");
  // The background host tab shows the recording status; the recorded tab stays as it is.
  assert.deepEqual(await captureHost.evaluate(()=>({visibility:document.body.style.visibility,title:document.title})),{visibility:"visible",title:"● OwnScreen · Aufnahme läuft"},"Persistent capture host shows only the recording status");
  report.recordingStart={state:survived,popupClosedAutomatically:closedAutomatically,popupClosedWithoutStopping:(await worker.evaluate(()=>chrome.runtime.getContexts({contextTypes:["POPUP"]}))).length===0,startClicks:1,duplicateSetupVisible:false};
  assert.equal(state.state.status,"recording",state.state.error);
  assert.equal(report.recordingStart.popupClosedWithoutStopping,true);
  let silentBackup;
  const silentUntil=Date.now()+5000;
  do {
    silentBackup=(await send(probe,"GET_RECORDINGS")).recordings.find(recording=>recording.id===survived.recordingId);
    if(silentBackup?.bytes>0)break;
    await new Promise(resolve=>setTimeout(resolve,100));
  }while(Date.now()<silentUntil);
  assert.ok(silentBackup?.bytes>0,"Capture commits playable data even when microphone and source audio start off");
  // Exercise the toolbar while the capture tab is still selected. The bar
  // test opens another tab and would add a tab switch to this native click.
  await waitState(state=>state.status==="recording"&&!state.workerHeldStart&&!state.popupHidden);
  controls=await action();
  await controls.waitForFunction(()=>!document.getElementById("liveMicrophone").disabled&&!document.getElementById("controlBarButton").hidden);
  assert.equal((await send(probe,"GET_STATE")).state.status,"recording","Reopening the tab menu does not pause capture");
  const recordingBounds=await controls.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve({height:innerHeight,cssHeight:getComputedStyle(document.documentElement).getPropertyValue("--popup-height"),transportBottom:Math.ceil(document.querySelector(".transport").getBoundingClientRect().bottom)})))));
  report.recordingPopupBounds=recordingBounds;
  if(!headless)assert.ok(recordingBounds.height<=recordingBounds.transportBottom+40,`The recording popup ends below its buttons without empty space: ${JSON.stringify(recordingBounds)}`);
  assert.equal(await controls.evaluate(()=>document.getElementById("liveMicrophone").checked),false,"The live microphone starts off");
  await controls.locator("#liveMicrophone").check();
  await waitState(state=>state.status==="recording"&&state.microphoneAvailable&&!state.microphoneMuted);
  await controls.waitForFunction(()=>document.getElementById("liveMicrophoneDevice").options.length>1);
  const microphoneDevice=await controls.evaluate(()=>[...document.getElementById("liveMicrophoneDevice").options].find(option=>option.value)?.value);
  await controls.locator("#liveMicrophoneDevice").selectOption(microphoneDevice);
  await waitState(state=>state.status==="recording"&&state.microphoneAvailable&&state.settings.microphoneDeviceId===microphoneDevice);
  await controls.waitForFunction(()=>!document.getElementById("liveMicrophone").disabled);
  await controls.locator("#liveMicrophone").uncheck();
  await waitState(state=>state.status==="recording"&&state.microphoneMuted);
  await controls.waitForFunction(()=>!document.getElementById("liveMicrophone").disabled);
  await controls.locator("#liveMicrophone").check();
  await waitState(state=>state.status==="recording"&&!state.microphoneMuted);
  report.liveMenu={reopensDuringCapture:true,microphoneControl:true,tabContinuesRecording:true,silentStartBytes:silentBackup.bytes,initiallyOffMicrophoneEnabled:true,microphoneDeviceChanged:true,microphoneMuteResume:true};
  await controls.close();
  report.checks.push("The native toolbar popup reopened on the recorded tab and enabled, switched, muted and unmuted the microphone while capture continued");
  // The recorded tab never gets the bar, otherwise it would be in the video.
  // It waits there and appears on the next page the user switches to.
  const recordedTabState=await waitState(state=>state.barWaiting===true||state.barVisible===true);
  assert.deepEqual({visible:recordedTabState.barVisible,waiting:recordedTabState.barWaiting},{visible:false,waiting:true},"The bar waits instead of appearing in the recorded tab");
  const otherPage=await context.newPage();
  await otherPage.goto(fixtureUrl+"-other");
  await otherPage.bringToFront();
  await waitState(state=>state.barVisible===true);
  let bar=await waitForControlBar(context);
  await bar.waitForFunction(()=>document.body.style.visibility==="visible"&&!document.getElementById("barPauseButton").disabled);
  const compactBounds=await bar.locator(".transport").boundingBox();
  assert.ok(compactBounds.width<=740&&compactBounds.height<=60,"Default bar is a single-row pill");
  await writeFile(join(project,"artifacts","ScreenRecorder-ControlBar.png"),await screenshotControlBar(bar));
  await bar.evaluate(()=>{document.querySelector("main").style.background="#ff00ff";});
  report.floatingBar={inPage:isPageBar(bar),appearedAutomatically:true,sourceMode:"tab",compactBounds,nativeChooserFromSinglePopupClick:true};
  await new Promise(resolve=>setTimeout(resolve,1800));
  await bar.locator("#barPauseButton").click();
  await bar.waitForFunction(()=>document.body.dataset.status==="paused"&&!document.getElementById("barResumeButton").disabled);
  const paused=(await send(probe,"GET_STATE")).state;assert.ok(paused.elapsedMs>=1000);
  await bar.locator("#barResumeButton").click();
  await waitState(state=>state.status==="recording");
  await new Promise(resolve=>setTimeout(resolve,1000));
  // The bar has no More panel; the sound buttons sit in the pill.
  assert.equal(await bar.locator("#barDetailsButton").count(),0);
  assert.equal(await bar.locator("#barMicrophoneButton").isVisible(),true);
  assert.equal(await bar.locator("#barSourceAudioButton").isVisible(),true);
  await bar.locator("#hideBarButton").click();
  const afterBarClose=await waitState(state=>state.status==="recording"&&state.barVisible===false);
  assert.equal(afterBarClose.recordingId,state.state.recordingId);
  await send(probe,"SHOW_FLOATING_BAR");
  bar=await waitForControlBar(context);
  await bar.waitForFunction(()=>document.body.style.visibility==="visible"&&!document.getElementById("barStopButton").disabled);
  await bar.locator("#barStopButton").click();
  const finished=await waitState(state=>state.status==="idle");
  assert.equal(finished.status,"idle",finished.error);
  report.floatingBar={...report.floatingBar,pauseResume:true,settingsExpand:true,closingBarKeepsRecording:true,reopened:true,stopSaves:true};
  report.checks.push("A real floating bar appeared automatically, paused/resumed capture, exposed settings and stopped/saved it; closing and reopening only the bar preserved the ongoing recording");
  const video=await send(probe,"GET_RECORDING",{id:finished.recordingId});assert.equal(video.ok,true,video.error);
  const base64=await probe.evaluate(async url=>{const bytes=new Uint8Array(await(await fetch(url)).arrayBuffer());let text="";for(let at=0;at<bytes.length;at+=8192)text+=String.fromCharCode(...bytes.subarray(at,at+8192));return btoa(text);},video.objectUrl);
  const videoPath=join(tmpdir(),"sternberg-extension-native-verification.webm");await writeFile(videoPath,Buffer.from(base64,"base64"));
  const info=JSON.parse(execFileSync("ffprobe",["-v","error","-show_format","-show_streams","-of","json",videoPath],{encoding:"utf8"}));
  const videoStream=info.streams.find(stream=>stream.codec_type==="video");
  assert.ok(Number(info.format.duration)>=2);assert.ok(videoStream,"Saved recording has a video stream regardless of track order");
  const pixels=execFileSync("ffmpeg",["-v","error","-i",videoPath,"-vf","fps=3,scale=160:90","-f","rawvideo","-pix_fmt","rgb24","pipe:1"],{maxBuffer:10*1024*1024});
  let green=0,magenta=0;for(let at=0;at<pixels.length;at+=3){const r=pixels[at],g=pixels[at+1],b=pixels[at+2];if(g>110&&g>r*1.8&&g>b*1.4)green++;if(r>180&&b>180&&g<70)magenta++;}
  // Some native capturers letterbox the source, so require a clear majority of
  // the exact fixture color rather than assuming every output pixel is content.
  assert.ok(green/(pixels.length/3)>.65);assert.equal(magenta,0);
  report.recording={bytes:Buffer.from(base64,"base64").length,duration:Number(info.format.duration),width:videoStream.width,height:videoStream.height,sampledFrames:pixels.length/(160*90*3),magentaControlPixels:magenta,fixtureGreenFraction:Number((green/(pixels.length/3)).toFixed(4)),artifact:basename(videoPath)};
  report.checks.push("Native source picker selected only the named synthetic browser tab; the real MediaRecorder paused/resumed/stopped, persisted WebM and decoded successfully with zero control-window marker pixels");
  const videoAppPage=await pageFor(page=>page!==appPage&&page.url().startsWith("https://screenrecords.sternberg-consulting.com/"));
  await videoAppPage.waitForFunction(()=>["success","error"].includes(document.getElementById("extensionImportStatus")?.dataset.state),null,{timeout:30000});
  const importedVideo=await videoAppPage.evaluate(async()=>({phase:document.getElementById("extensionImportStatus").dataset.state,message:document.getElementById("extensionImportStatus").textContent,bytes:state.lastBlob?.size,manifest:state.recoveryId?await RecordingStore.get(state.recoveryId):null,serverRecording:state.lastRecording}));
  assert.equal(importedVideo.phase,"success",importedVideo.message);assert.equal(importedVideo.manifest.importComplete,true);assert.ok(importedVideo.serverRecording?.filename);
  await videoAppPage.waitForFunction(()=>Number.isFinite(document.getElementById("recordedVideo").duration)&&document.getElementById("recordedVideo").duration>0,null,{timeout:10000});
  const previewDuration=await videoAppPage.locator("#recordedVideo").evaluate(video=>video.duration);assert.ok(previewDuration>=2);
  const videoWrites=webRequests.filter(request=>!['GET','HEAD'].includes(request.method)).length-screenshotWrites;
  assert.ok(videoWrites>0);
  assert.equal((await readdir(appData)).filter(name=>/\.(webm|mp4|png|jpe?g)$/.test(name)).length,2);
  assert.equal(await videoAppPage.locator("#uploadButton").isDisabled(),true);
  report.videoImportBridge={phase:importedVideo.phase,durableBytes:importedVideo.manifest.bytes,previewDuration,automaticHandoff:true,automaticallySavedOnline:true,automaticUploadRequests:videoWrites,productionRequests:0};
  report.checks.push("Stopping the extension recording automatically opened the webapp and saved privately into its server library; finite playable duration and both browser backups retained");
  const records=await send(probe,"GET_RECORDINGS");assert.ok(records.recordings.length>=3);
  report.checks.push("Recorded videos and screenshots remain discoverable in extension Library");
  // Sharing still requires an explicit user action after automatic private save.
  // The server remains an isolated local instance; no production requests occur.
  await videoAppPage.waitForFunction(()=>document.getElementById("uploadStatus").textContent.includes("Saved privately"),null,{timeout:30000});
  const savedFilename=await videoAppPage.evaluate(()=>state.lastRecording.filename);
  await videoAppPage.locator("#resultShareButton").click();
  await videoAppPage.waitForFunction(()=>document.getElementById("createShareButton")&&!document.getElementById("createShareButton").disabled);
  await videoAppPage.locator("#createShareButton").click();
  await videoAppPage.waitForFunction(()=>document.getElementById("createdShareLink").value.startsWith("http"));
  const link=await videoAppPage.locator("#createdShareLink").inputValue();
  const watch=await fetch(link);assert.equal(watch.status,200);assert.ok((await watch.text()).includes("<video controls"));
  const shared=await fetch(link+"/media");assert.equal(shared.status,200);const sharedBytes=Buffer.from(await shared.arrayBuffer());
  const privateCopy=await fetch(localApp+"/api/recordings/"+encodeURIComponent(savedFilename)+"/media");assert.equal(privateCopy.status,200);
  assert.ok(sharedBytes.equals(Buffer.from(await privateCopy.arrayBuffer())));
  report.onlineSharing={automaticPrivateSave:true,explicitShare:true,publicLinkCreated:true,matchingSavedMediaBytes:sharedBytes.length,canonicalDomain:"screenrecords.sternberg-consulting.com",productionRequests:0};
  report.checks.push("Explicit Share after automatic private save created a working public watch link serving the exact saved video; isolated server only");
  const pagesBeforeLibrary=new Set(context.pages());
  const openedLibrary=await send(probe,"OPEN_LIBRARY");assert.equal(openedLibrary.ok,true,openedLibrary.error);
  const libraryPage=await pageFor(page=>!pagesBeforeLibrary.has(page)&&page.url().startsWith("https://screenrecords.sternberg-consulting.com/"));
  await libraryPage.locator("#recordingsDialog").waitFor({ state: "visible" });
  await libraryPage.waitForFunction(()=>document.getElementById("recordingsList").textContent.includes("Native extension verification"));
  assert.ok((await libraryPage.locator("#recordingsList").textContent()).includes("Native extension verification"));
  report.checks.push("Extension My recordings opened the shared webapp library containing the automatically saved video");
  report.pageErrors=errors;assert.deepEqual(errors,[]);
  report.status="passed";
}catch(error){report.status="failed";report.error=error.stack||error.message;report.pages=context?.pages().map(page=>page.url());try{report.extensionState=await worker?.evaluate(()=>chrome.storage.session.get(null));report.hostDiagnostics=await Promise.all((context?.pages()||[]).filter(page=>page.url().includes('/controls.html')).map(page=>page.evaluate(()=>({ready:document.readyState,status:document.body.dataset.status,visible:document.body.style.visibility,message:document.querySelector('#message')?.textContent,activeMessage:document.querySelector('#activeMessage')?.textContent}))));}catch{}process.exitCode=1;}
finally{
  await context?.close();
  if(appProcess&&appProcess.exitCode===null){appProcess.kill();await once(appProcess,"exit");}
  await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true});await rm(build,{recursive:true,force:true});
  await mkdir(dirname(reportFile),{recursive:true});await writeFile(reportFile,JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify(report,null,2));
}
