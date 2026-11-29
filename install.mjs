import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const src=path.dirname(fileURLToPath(import.meta.url));
const system=process.env.SystemRoot;
const files=['app-window.mjs','workspace.mjs','backups.mjs','server.mjs','providers.mjs','subscriptions.mjs','codex-login.mjs','credentials.mjs','agents.mjs','plugins.mjs','catalog.json','preferences.mjs','Connect Accounts.cmd','GoogleSignIn.cmd','Open in Browser.cmd','START-HERE.txt','ROUTING-GUIDE.md'];
for(const entry of readdirSync(path.join(src,'public'),{withFileTypes:true})){
  if(!entry.isFile())throw Error('Unexpected item in the public folder. Extract a fresh copy of Brain Bot.');
  files.push(path.join('public',entry.name));
}
const script=`
$ErrorActionPreference='Stop'
$systemDir=[Environment]::SystemDirectory
$programFiles=[Environment]::GetFolderPath('ProgramFiles')
$dest=Join-Path (Join-Path $programFiles 'Brain Bot') $env:BRAINBOT_BUILD
$copyArgs='"'+$env:BRAINBOT_STAGE+'" "'+$dest+'" /E /XJ /COPY:DT /DCOPY:T /R:1 /W:1 /NP'
try {
  $copy=Start-Process -FilePath (Join-Path $systemDir 'robocopy.exe') -ArgumentList $copyArgs -WorkingDirectory $systemDir -Verb RunAs -PassThru -Wait
} catch {
  $cause=$_.Exception
  while ($cause) {
    if ($cause -is [ComponentModel.Win32Exception] -and $cause.NativeErrorCode -eq 1223) { exit 2 }
    $cause=$cause.InnerException
  }
  throw
}
if ($copy.ExitCode -ge 8) { throw "Windows could not install the Brain Bot files (copy exit code $($copy.ExitCode))." }
$shell=New-Object -ComObject WScript.Shell
foreach ($folder in @([Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('Programs'))) {
  $lnk=$shell.CreateShortcut((Join-Path $folder 'Brain Bot.lnk'))
  $lnk.TargetPath=Join-Path $env:SystemRoot 'System32\\conhost.exe'
  $lnk.Arguments='--headless "'+$env:BRAINBOT_NODE+'" server.mjs --app-window'
  $lnk.WindowStyle=1
  $lnk.WorkingDirectory=$dest
  $lnk.IconLocation=(Join-Path $dest 'public\\brain-bot.ico')+',0'
  $lnk.Description='Open Brain Bot'
  $lnk.Save()
  $oldPath=Join-Path $folder 'BrainBop.lnk'
  if (Test-Path -LiteralPath $oldPath) {
    $old=$shell.CreateShortcut($oldPath)
    $oldInstall=Join-Path $env:LOCALAPPDATA 'Programs\\BrainBop'
    if ($old.WorkingDirectory -eq $oldInstall -and ($old.Arguments -eq 'server.mjs --app-window' -or $old.TargetPath -eq (Join-Path $oldInstall 'BrainBop.exe'))) {
      Remove-Item -LiteralPath $oldPath
    }
  }
}`;
const stage=mkdtempSync(path.join(tmpdir(),'BrainBot-install-'));
try {
  mkdirSync(path.join(stage,'public'));
  // Publish a new release before switching shortcuts, so a failed copy leaves the prior version usable.
  const build=createHash('sha256');
  for(const name of files.sort()){
    const target=path.join(stage,name);
    copyFileSync(path.join(src,name),target);
    const digest=createHash('sha256').update(readFileSync(target)).digest('hex');
    build.update(name+'\0'+digest+'\0');
  }
  console.log('Windows will ask for administrator permission to install the Brain Bot program files.');
  execFileSync(path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-NonInteractive','-Command',script],{
    env:{...process.env,BRAINBOT_STAGE:stage,BRAINBOT_BUILD:build.digest('hex').slice(0,20),BRAINBOT_NODE:process.execPath},
    stdio:'inherit'
  });
  console.log('Installed. Open Brain Bot on your desktop or in Start.');
} catch(err) {
  if(err.status===2)console.log('Installation cancelled. Your current shortcuts were kept.');
  else console.error('Brain Bot setup did not finish. '+(err.status?'See the Windows message above.':err.message));
  process.exitCode=err.status===2?2:1;
} finally {
  rmSync(stage,{recursive:true,force:true,maxRetries:3});
}
