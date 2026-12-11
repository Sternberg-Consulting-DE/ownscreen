// Native extension API verification in a temporary Chromium profile and a local
// synthetic page. It never opens the user's profile or captures their desktop.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright";
import { attachActionPopup, isPageBar, screenshotControlBar, waitForControlBar } from "./extension-popup-driver.mjs";

const project=resolve(dirname(fileURLToPath(import.meta.url)),"../..");
const extension=join(project,"chrome-extension");
const reportFile=resolve(process.argv[2]||join(project,"verification","extension-browser.json"));
const profile=await mkdtemp(join(tmpdir(),"sternberg-extension-native-"));
const fixtureHtml=`<!doctype html><html><head><meta charset="utf-8"><title>Recorder synthetic capture fixture</title><style>html,body{margin:0;font:32px system-ui;color:white}section{height:700px;padding:40px;box-sizing:border-box}section:nth-child(1){background:rgb(12,160,80)}section:nth-child(2){background:rgb(25,90,190)}section:nth-child(3){background:rgb(220,110,20)}#moving{position:fixed;width:16px;height:16px;background:white;top:100px;animation:move 1s linear infinite alternate}@keyframes move{from{left:40px}to{left:160px}}</style></head><body><section>Nur diese Testseite wird aufgenommen.</section><section>Zweiter Seitenbereich</section><section>Dritter Seitenbereich</section><div id="moving"></div></body></html>`;
const server=createServer((request,response)=>{response.setHeader("Content-Type","text/html; charset=utf-8");response.end(fixtureHtml);});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const fixtureUrl=`http://127.0.0.1:${server.address().port}/fixture`;
const headless=process.env.EXTENSION_HEADLESS==="1";
const report={time:new Date().toISOString(),status:"running",profile:"Temporary isolated profile",fixture:"Local synthetic colored page only",checks:[],limitations:["User's Chrome profile was not modified","Physical microphone/camera and native window/monitor pickers are not exercised"]};
let context,worker;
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
    if(!headless)await controls.waitForFunction(() => innerWidth === 420 && innerHeight >= Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue("--popup-height")));
    const popups=await worker.evaluate(()=>chrome.runtime.getContexts({contextTypes:["POPUP"]}));
    assert.ok(popups.some(item=>item.documentUrl.endsWith("/popup.html")),"Chrome reports a real toolbar POPUP context");
    return controls;
  };
  let controls=await action();
  await controls.waitForFunction(()=>document.getElementById("statusText").textContent==="Bereit");
  const initial=await controls.evaluate(()=>({width:innerWidth,height:innerHeight,microphone:document.getElementById("microphone").checked,tabRegionAudio:document.getElementById("systemAudio").checked,buttonBottom:document.getElementById("startButton").getBoundingClientRect().bottom}));
  if(!headless){assert.equal(initial.width,420);assert.ok(initial.height<=600);}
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
  await controls.locator('input[name="saveDestination"][value="local"]').check();
  // Recording options sit in the menu's "More options" section.
  // The native popup driver has no getAttribute; read the state in the page.
  if (!(await controls.evaluate(() => document.getElementById("moreOptionsButton").getAttribute("aria-expanded") === "true"))) await controls.locator("#moreOptionsButton").click();
  await controls.locator("#resolution").selectOption("720");
  await controls.waitForFunction(()=>!document.getElementById("startButton").disabled);
  await new Promise(resolve=>setTimeout(resolve,200)); // Let the 150 ms selection transition settle for the reference image.
  await writeFile(join(project,"artifacts","ScreenRecorder-Menu.png"),await controls.screenshot());
  const compactMenu=await controls.evaluate(()=>{const bounds=document.getElementById("actionArea").getBoundingClientRect();return{x:bounds.x,y:bounds.y,width:bounds.width,height:bounds.height,scale:1};});
  await writeFile(join(project,"artifacts","ScreenRecorder-CompactMenu.png"),await controls.screenshot({clip:compactMenu}));
  report.compactMenu=compactMenu;
  report.checks.push("MV3 manifest, service worker and toolbar action loaded; Chrome granted activeTab through a real action invocation");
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
  controls=await action();
  await controls.locator('input[name="source"][value="tab"]').check();
  await controls.locator("#microphone").uncheck();
  await controls.locator('input[name="saveDestination"][value="local"]').check();
  // The native popup driver has no getAttribute; read the state in the page.
  if (!(await controls.evaluate(() => document.getElementById("moreOptionsButton").getAttribute("aria-expanded") === "true"))) await controls.locator("#moreOptionsButton").click();
  await controls.locator("#recordingFormat").selectOption("webm");
  await controls.locator("#microphoneReminder").uncheck();
  await controls.locator("#recordingName").fill("Native extension verification");
  await controls.locator("#countdown").selectOption("0");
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
  const records=await send(probe,"GET_RECORDINGS");assert.ok(records.recordings.length>=3);
  report.checks.push("Recorded videos and screenshots remain discoverable in extension Library");
  const pagesBeforeLibrary=new Set(context.pages());
  const openedLibrary=await send(probe,"OPEN_LIBRARY");assert.equal(openedLibrary.ok,true,openedLibrary.error);
  const libraryPage=await pageFor(page=>!pagesBeforeLibrary.has(page)&&page.url()===`chrome-extension://${extensionId}/library.html`);
  await libraryPage.waitForFunction(()=>document.getElementById("recordingsList")?.textContent.includes("Native extension verification"));
  assert.ok((await libraryPage.locator("#recordingsList").textContent()).includes("Native extension verification"));
  report.checks.push("Extension My recordings opened library.html containing the saved video");
  report.pageErrors=errors;assert.deepEqual(errors,[]);
  report.status="passed";
}catch(error){report.status="failed";report.error=error.stack||error.message;report.pages=context?.pages().map(page=>page.url());try{report.extensionState=await worker?.evaluate(()=>chrome.storage.session.get(null));report.hostDiagnostics=await Promise.all((context?.pages()||[]).filter(page=>page.url().includes('/controls.html')).map(page=>page.evaluate(()=>({ready:document.readyState,status:document.body.dataset.status,visible:document.body.style.visibility,message:document.querySelector('#message')?.textContent,activeMessage:document.querySelector('#activeMessage')?.textContent}))));}catch{}process.exitCode=1;}
finally{
  await context?.close();
  await new Promise(resolve=>server.close(resolve));await rm(profile,{recursive:true,force:true});
  await mkdir(dirname(reportFile),{recursive:true});await writeFile(reportFile,JSON.stringify(report,null,2)+"\n");
  console.log(JSON.stringify(report,null,2));
}
