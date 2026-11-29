// Bounded text-only workflows. Array indices identify dependencies.
const names={openai:'ChatGPT',google:'Gemini',claude:'Claude',ollm:'OLLM'};
const kinds=['extract','summarise','code','reason','write','review','general'];
const documentNoun = /^(?:assignment|assiment|assment|assessment|essay|report|article|paper|story|guide|document|research paper)\b/i;
const lengthPattern = /\b(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(k)?(?:[\s-]*words?\b)?/gi;

function lengths(text) {
  const found=[];
  for(const match of text.matchAll(lengthPattern)){
    const after=text.slice(match.index+match[0].length);
    const document=documentNoun.test(after.replace(/^[\s-]+/,''));
    // Bare shorthand counts only when it describes a document, e.g. "10k essay".
    if(!/words?$/i.test(match[0]) && !(match[2] && document && /^[\s-]/.test(after)))continue;
    found.push({before:text.slice(0,match.index),after,document,
      words:Math.round(Number(match[1].replace(/,/g,''))*(match[2]?1000:1))});
  }
  return found;
}

export function writingTarget(question) {
  let target=0;
  for(const {before,after,document,words} of lengths(question.toLowerCase())){
    const writing=/\b(?:write|draft|compose|rewrite|create|produce|generate|make|give)\b[^.!?;\n]{0,120}$/.test(before);
    const length=/\b(?:in|of|target(?:ing)?|aim for|about|around|roughly|approximately|length of)\s*$/.test(before);
    const source=(document || /^\s*(?:source|input|transcript|notes|text|book)\b/.test(after))
      && /\b(?:summari[sz]e|condense|extract|review|analyse|analyze|from|based on|using|of the|of a)\b[^.!?;\n]{0,70}$/.test(before);
    if(!source && (writing||length||document))target=words;
  }
  return target>=2000?target:0;
}

// A pasted, titled document plan can supply the brief as well as the total length.
// Read only the heading block so a chapter budget cannot become the paper's target.
function pastedPlanTarget(text){
  const clean=text.trim().replace(/[*_`#]/g,'');
  const lines=clean.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
  if(lines.length<3 || !/^(?:(?:\d[\d,.]*k?(?:[ -]+words?)?[ -]+)?(?:assignment|assessment|assiment|essay|report|research paper|document|writing)\s+(?:plan|outline)|(?:plan|outline)\s+for\b)/i.test(lines[0]))return 0;
  if(!/^(?:(?:section|chapter)\s+\d+|(?:[IVX]+|\d+)[.)]\s|introduction\b)/im.test(clean))return 0;
  const header=lines.slice(0,4).filter((line,i)=>i===0 || /^(?:target length|total(?: word count| length)?|word count|length)\s*:/i.test(line)).join(' ');
  return lengths(header).find(item=>item.words>=2000)?.words || 0;
}

export function draftTarget(question,preset,previous) {
  if(preset==='review')return 0;
  const text=question.trim().toLowerCase();
  const plan=pastedPlanTarget(text);
  if(plan)return plan;
  // Apply intent checks to the instruction, separately from any pasted source.
  const instruction=text.split(/\r?\n/)[0];
  const explicit=writingTarget(instruction);
  if(explicit)return explicit;
  const overallBudget=text.match(/^\s*(?:target length|total word count|word count|target)\s*:\s*(.+)$/im);
  if(overallBudget){
    const item=lengths(overallBudget[1]).find(item=>item.words>=2000);
    if(item)return item.words;
  }
  const reference=/^(?:please\s+|now\s+|(?:can|could) you\s+)*(?:write|draft|create|compose|produce|generate|make|finish|do)\s+(?:(?:up|out)\s+)?(?:it|(?:the|this|that|my)\s+(?:(?:full|whole|final)\s+)?(?:assignment|assiment|assment|assessment|essay|report|paper|draft|document|article|story|guide))(?:\s+(?:now|please|using (?:that|the) plan|from (?:that|the) (?:plan|outline)))*[.!?]*$/;
  if(!reference.test(instruction))return 0;
  for(const source of [text.slice(instruction.length),previous?.question,previous?.answer]){
    if(!source)continue;
    const planWords=pastedPlanTarget(source);
    if(planWords)return planWords;
    const overall=lengths(source.slice(0,900)).find(item=>item.document);
    if(overall)return overall.words>=2000?overall.words:0;
  }
  return 0;
}

export async function draftOutline({question,history,words,signal,call,show,localPlanner}){
  requirePlanner(localPlanner);
  const count=Math.ceil(words/800);
  if(count>40)throw Error('This draft would exceed 40 sections. Request one part of up to 32,000 words at a time.');
  const task='Outline the requested document in exactly '+count+' numbered sections, with one short line per section. Include an introduction and a conclusion where appropriate. Return the outline only.';
  const view=show('Outline · OLLM',task);
  try{
    const outline=await call({action:'routed',preset:'chat',provider:'ollm',question,history,task,inputs:[],final:false},signal,view.progress,undefined,view.outer,'Outline');
    const lines=outline.split(/\r?\n/).map(line=>line.replace(/[*_#`]/g,'').trim());
    const numbers=lines.map(line=>line.match(/^(?:[-•]\s*)?(?:section\s+)?(\d+)[.):\s-]+\S/i)).filter(Boolean);
    if(numbers.length!==count || numbers.some((match,i)=>Number(match[1])!==i+1) || outline.length>64000)
      throw Error('OLLM returned an incomplete outline. Send the request again to generate all '+count+' sections.');
    view.finish(outline);
    return outline;
  }catch(err){view.finish(signal.aborted?'Stopped.':err.message,true);throw err;}
}

export async function longDraft({question,history,words,outline,providers,isEnabled=()=>true,signal,call,show,checkpoint}){
  const count=Math.ceil(words/800);
  const unavailable=new Set();
  function chooseWriter(){
    return ['claude','openai','google','ollm'].find(id=>providers.includes(id) && isEnabled(id) && !unavailable.has(id));
  }
  let lastWriter;
  const authors=new Set();
  let saving=Promise.resolve();

  async function step(provider,title,task,inputs){
    if(!provider)throw Error('Enable and connect a writer in Settings to continue.');
    const view=show(title+' · '+names[provider],task);
    let answer;
    try{
      if(signal.aborted)throw Error('Stopped.');
      answer=await call({action:'routed',preset:'chat',provider,question,history,task,inputs,final:false},signal,view.progress,undefined,view.outer,title);
    }catch(err){
      if(!signal.aborted && err.code==='provider_disabled'){
        unavailable.add(provider);
        const next=chooseWriter();
        if(next){
          view.finish(err.message+' Continuing with '+names[next]+'.');
          return step(next,title,task,inputs);
        }
      }
      view.finish(signal.aborted?'Stopped.':err.message,true);
      throw err;
    }
    lastWriter=provider;
    authors.add(names[provider]);
    view.finish(answer);
    saving=saving.then(checkpoint);
    await saving;
    return answer;
  }
  const sections=[];
  let written=0;
  const serial=/\b(?:one (?:section|chapter) at a time|sequentially|each (?:section|chapter) (?:must |should )?(?:follow|build on) the previous|(?:novel|novella|short story))\b/i.test(question);
  for(let i=0;i<count;){
    const both=['openai','google'].every(id=>providers.includes(id) && isEnabled(id) && !unavailable.has(id));
    // The last section gets the preceding sections as context after both writers finish.
    const writers=both && !serial && i+1<count-1?['openai','google']:[chooseWriter()];
    const target=Math.max(350,Math.min(1000,Math.round((words-written)/(count-i))));
    const inputs=[{task:'Document outline',answer:outline.slice(0,64000)}];
    if(i===count-1 && i){
      inputs.push({task:'Excerpts from the completed sections in order',answer:sections.map((s,index)=>
        'Section '+(index+1)+'\n'+(s.length<=700?s:s.slice(0,350)+' … '+s.slice(-350))).join('\n\n')});
    }else if(i){
      inputs.push({task:'End of the last completed section',answer:sections[i-1].slice(-1800)});
    }
    const results=await Promise.allSettled(writers.map((writer,offset)=>{
      const number=i+offset+1;
      const title='Section '+number+' of '+count;
      const task='Write only section '+number+' of '+count+' from the outline. Aim for '+target+' words of finished prose. Start with its heading. Use the shared outline to keep other sections’ topics out of this section.';
      return step(writer,title,task,inputs);
    }));
    for(const result of results){
      if(result.status==='rejected')throw result.reason;
      sections.push(result.value);
      written+=result.value.trim().split(/\s+/).length;
    }
    i+=writers.length;
  }
  return {provider:lastWriter,authors:[...authors],answer:sections.join('\n\n'),written};
}
export function route(kind,models,previous) {
  const lightOpen=/luna/i.test(models.openai||''), fastGem=/flash/i.test(models.google||'');
  if(kind==='review' && previous) return [previous==='openai'?'google':'openai','A second provider checks the earlier work against the question.'];
  if(['extract','summarise'].includes(kind)) {
    if(lightOpen&&!fastGem) return ['openai','The selected Luna model suits bounded text transformations.'];
    return ['google',fastGem?'Your selected Flash model is a useful first pass for a bounded text task.':'Gemini gets the source-reading step. Check its extracted details against the supplied text.'];
  }
  if(['code','reason'].includes(kind) && lightOpen && /pro|high|neon|hydrogen/i.test(models.google||'')) return ['google','Your Gemini selection favours reasoning and the selected ChatGPT model favours bounded tasks.'];
  if(kind==='code') return ['openai','ChatGPT gets the implementation or debugging step.'];
  if(kind==='reason') return ['openai','ChatGPT weighs the constraints and works through the decision.'];
  if(kind==='write') return ['openai','ChatGPT turns the inputs into the requested deliverable.'];
  return ['openai','A single general-purpose response is the default for this task.'];
}
export function parsePlan(raw) {
  const cleaned=raw.trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
  let steps;
  try {steps=JSON.parse(cleaned).steps;} catch {}
  const valid=Array.isArray(steps) && steps.length>=1 && steps.length<=3 && steps.every((s,i)=>
    s && typeof s.task==='string' && s.task.trim() && s.task.length<=1400 && kinds.includes(s.kind) &&
    Array.isArray(s.deps) && s.deps.length<=i && new Set(s.deps).size===s.deps.length && s.deps.every(d=>Number.isInteger(d)&&d>=0&&d<i));
  if(valid) {
    const needed=new Set([steps.length-1]);
    for(let i=steps.length-1;i>=0;i--) if(needed.has(i)) for(const dep of steps[i].deps) needed.add(dep);
    if(needed.size===steps.length) return steps;
  }
  throw Error('The planner returned an unusable task list.');
}
function requirePlanner(enabled){
  if(!enabled)throw Error('Turn on OLLM under Settings → Add more AI agents to plan this workflow.');
}

export async function localPlan({question,history,call,signal,show,localPlanner=true}){
  requirePlanner(localPlanner);
  const planner=show('Task plan · OLLM','Local Qwen is preparing the work before any agent starts.');
  try{
    if(signal.aborted)throw Error('Stopped.');
    const raw=await call({action:'plan',provider:'ollm',question,history},signal,planner.progress,undefined,planner.outer);
    const steps=parsePlan(raw);
    planner.finish(steps.map((s,i)=>(i+1)+'. '+s.task).join('\n'));
    return steps;
  }catch(err){
    planner.finish(signal.aborted?'Stopped.':err.message,true);
    throw err;
  }
}

export async function runRoute({question,history,models,call,signal,show,steps,available=['openai','google']}) {
  const jobs=[], providers=[];
  for(const [i,s] of steps.entries()) {
    const previous=providers[s.deps[0]];
    let [provider,reason]=route(s.kind,models,previous);
    if(available.includes('claude') && (s.kind==='write'||(s.kind==='review' && previous!=='claude'))){
      provider='claude';reason=s.kind==='write'?'Claude drafts the requested text.':'Claude reviews the work against the brief.';
    }else if(!available.includes(provider)){
      provider=available.find(id=>id!==previous)||available[0];
      reason=names[provider]+' is available for this step.';
    }
    if(!s.deps.length && providers.some((id,j)=>id===provider && !steps[j].deps.length)){
      const other=['openai','google'].find(id=>available.includes(id) && !providers.includes(id));
      if(other){provider=other;reason=names[other]+' can handle this independent step alongside the other provider.';}
    }
    providers.push(provider);
    const view=show((i+1)+'. '+names[provider]+' · '+s.kind,s.task+'\n'+reason+
      (s.deps.length?' Uses step '+s.deps.map(d=>d+1).join(', ')+'.':''));
    jobs.push((async()=>{
      try {
        if(s.deps.length)view.progress?.('Waiting for '+(s.deps.length===1?'step ':'steps ')+s.deps.map(d=>d+1).join(', '));
        const inputs=await Promise.all(s.deps.map(async d=>({task:steps[d].task,answer:await jobs[d]})));
        if(signal.aborted) throw Error('Stopped.');
        if(inputs.some(x=>x.answer.length>64000)) throw Error('An earlier answer is too long to pass on in full. Try a shorter question.');
        const answer=await call({action:'routed',provider,question,history,task:s.task,inputs,final:i===steps.length-1},signal,view.progress,undefined,view.outer);
        view.finish(answer);return answer;
      } catch(err) {view.finish(signal.aborted?'Stopped.':err.message,true);throw err;}
    })());
  }
  // Observe every rejection and keep the turn open until independent branches settle.
  const results=await Promise.allSettled(jobs);
  const last=results[results.length-1];if(last.status==='rejected')throw last.reason;
  return {provider:providers[providers.length-1],answer:last.value};
}
