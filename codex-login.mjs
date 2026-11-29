import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import os from 'node:os';

let active;
export function cancelCodexLogin(){
  active?.stop('Sign-in was cancelled.');
}
export function codexLogin(command,env,onComplete){
  cancelCodexLogin();
  return new Promise((resolve,reject)=>{
    const child=spawn(command[0],[...command.slice(1),'app-server'],{
      cwd:os.tmpdir(),env,windowsHide:true,stdio:['pipe','pipe','ignore']
    });
    const input=createInterface({input:child.stdout});
    let loginId, timer, ended=false;
    function stop(reason){
      if(ended)return;
      ended=true;clearTimeout(timer);input.close();child.stdin.end();
      if(child.exitCode===null && child.signalCode===null)child.kill();
      active=null;
      if(reason){
        if(loginId)onComplete(false,reason);
        else reject(Error(reason));
      }
    }
    active={stop};
    function send(message){child.stdin.write(JSON.stringify(message)+'\n');}
    child.on('error',()=>stop('Codex could not start. Reinstall Codex or use the PowerShell command below.'));
    child.stdin.on('error',()=>stop('Codex stopped before sign-in finished.'));
    child.on('close',()=>stop('Codex closed before completing sign-in. Try Sign in again.'));
    input.on('line',line=>{
      if(ended)return;
      let msg;try{msg=JSON.parse(line);}catch{return;}
      if(msg.error && [1,2].includes(msg.id)){stop('Codex could not start browser sign-in. Update Codex, or run codex.cmd login in PowerShell.');return;}
      if(msg.id===1){
        send({method:'initialized'});
        send({id:2,method:'account/login/start',params:{type:'chatgpt'}});
      }else if(msg.id===2){
        let url;try{url=new URL(msg.result.authUrl);}catch{}
        if(!url || url.protocol!=='https:' || !['auth.openai.com','chatgpt.com','auth0.openai.com'].includes(url.hostname) || url.username||url.password||url.port||!msg.result.loginId){
          stop('Codex did not return an OpenAI sign-in link. Update Codex or run codex.cmd login in PowerShell.');return;
        }
        loginId=msg.result.loginId;clearTimeout(timer);
        timer=setTimeout(()=>stop('The sign-in link expired. Click Sign in for a new link.'),10*60*1000);
        resolve(url.href);
      }else if(msg.method==='account/login/completed' && loginId && msg.params?.loginId===loginId){
        if(msg.params.success===true){stop();onComplete(true,'');}
        else stop('OpenAI sign-in did not complete. Click Sign in to try again.');
      }
    });
    timer=setTimeout(()=>stop('Codex did not provide a sign-in link in time. Run codex.cmd login in PowerShell or try again.'),15000);
    send({id:1,method:'initialize',params:{clientInfo:{name:'brain_bot',title:'Brain Bot',version:'1.0'},capabilities:{}}});
  });
}
