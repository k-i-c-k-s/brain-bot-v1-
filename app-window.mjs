import path from 'node:path';
import {existsSync} from 'node:fs';
import {spawn} from 'node:child_process';

export function windowCommand(origin,env=process.env){
  const url=new URL(origin);
  if(url.protocol!=='http:'||url.hostname!=='127.0.0.1'||!url.port)throw Error('Expected the local Brain Bot address.');
  const roots=[env.ProgramFiles,env['ProgramFiles(x86)'],env.LOCALAPPDATA].filter(Boolean);
  for(const relative of ['Microsoft/Edge/Application/msedge.exe','Google/Chrome/Application/chrome.exe']){
    for(const root of roots){
      const executable=path.join(root,relative);
      if(existsSync(executable)){
        const previous=path.join(env.LOCALAPPDATA,'BrainBop','Window');
        const profile=existsSync(previous)?previous:path.join(env.LOCALAPPDATA,'Brain Bot','Window');
        return [executable,['--app='+url.href,'--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-mode']];
      }
    }
  }
  throw Error('Install Microsoft Edge or Google Chrome to open the Brain Bot app window. Open in Browser.cmd is also available.');
}

export function openWindow(origin){
  return new Promise((resolve,reject)=>{
    const [exe,args]=windowCommand(origin);
    const child=spawn(exe,args,{stdio:'ignore',detached:true});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}
export function reportWindowError(message='Brain Bot could not open its app window. Check that Microsoft Edge or Google Chrome is installed and opens normally. You can also use Open in Browser.cmd.'){
  console.error(message);
  if(process.platform==='win32'){
    const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const dialog=spawn(exe,['-NoProfile','-NonInteractive','-Command',"Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show('"+message+"','Brain Bot')"],{stdio:'ignore',windowsHide:true});
    dialog.on('error',()=>{});
  }
}
