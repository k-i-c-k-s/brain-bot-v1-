import {projectFiles} from './project-files.js';

function reviewResult(raw,draft){
  const json=raw.trim().replace(/^`{3}(?:json)?\s*/i,'').replace(/\s*`{3}$/,'');
  let value;
  try{value=JSON.parse(json);}catch{return null;}
  if(!value || !['achieved','revise','blocked'].includes(value.status) || typeof value.reason!=='string' ||
    !value.reason.trim() || value.reason.length>6000)return null;
  if(value.status==='achieved' && (typeof value.evidence!=='string' || !value.evidence.trim() ||
    value.evidence.length>1000 || !draft.includes(value.evidence.trim())))return null;
  return value;
}

export async function followGoal({question,draft,signal,ask,display,save,updated}){
  const seen=new Set([draft.trim()]);
  for(let pass=1; ;pass++){
    if(signal.aborted)throw Error('Stopped.');
    const check=display('review',pass);
    let result;
    try{
      for(let attempt=0;attempt<2 && !result;attempt++){
        if(signal.aborted)throw Error('Stopped.');
        const raw=await ask('review',{phase:'review',draft,formatRetry:attempt===1},check);
        if(signal.aborted)throw Error('Stopped.');
        result=reviewResult(raw,draft);
      }
      if(!result)throw Error('The reviewer could not verify the draft. The latest work is saved.');
      if(result.status==='achieved'){
        const exact=question.match(/^\s*(?:in exactly|(?:write|give me) (?:an? )?(?:answer |response |essay )?(?:of |in )?exactly)\s+(\d[\d,]*)[ -]+words?\b/i);
        const count=draft.trim().split(/\s+/).length;
        if(exact && Number(exact[1].replace(/,/g,''))!==count)
          result={status:'revise',reason:'The goal requests '+exact[1]+' words. The current draft contains '+count+' whitespace-separated words. Adjust the length.'};
        try{projectFiles(draft);}catch(err){result={status:'revise',reason:err.message};}
      }
    }catch(err){check.finish(signal.aborted?'Stopped.':err.message,true);throw err;}
    const label={achieved:'Goal met',revise:'Needs revision',blocked:'Goal paused'}[result.status];
    check.finish(label+' — '+result.reason+(result.status==='achieved'?'\nEvidence: '+result.evidence:''));
    await save();
    if(result.status==='achieved')return 'Goal met · model review.';
    if(result.status==='blocked')return 'Goal paused. '+result.reason;
    if(signal.aborted)throw Error('Stopped.');
    const revision=display('revise',pass);
    try{
      const next=await ask('revise',{phase:'revise',draft,feedback:result.reason},revision);
      if(signal.aborted)throw Error('Stopped.');
      if(seen.has(next.trim())){
        revision.finish('Goal paused. The writer repeated an earlier draft without resolving the review.');
        await save();
        return 'Goal paused. The writer repeated an earlier draft.';
      }
      draft=next;
      seen.add(draft.trim());
      revision.finish(draft);
      updated(draft,revision);
    }catch(err){revision.finish(signal.aborted?'Stopped.':err.message,true);throw err;}
    await save();
  }
}
