'use strict';
module.exports=function bridge(tools){
  const repository_full_name='MohanadFalih/pulsestock', branch='dev/adam03-shadow-20261226';
  const ids={Leila:'libfile_fde3_f-4732e8be1dcc8191b37a7505eebc6821_a7a0caa7d35481919ef809b3908b0570',Noor:'libfile_fde3_f-57ad26cda1a48191a63b2f189a1fde3e_a7a0caa7d35481919ef809b3908b0570'};
  const allowed=/^sandbox\/adam03\/runs\/2026-12-2[78]\/(0700|0830|0900|0930|1000|1100)\.json$/;
  async function file(path,ref=branch,missing=false){
    const r=await tools.mcp__codex_apps__github_fetch_file({repository_full_name,path,ref});
    if(missing&&/GitHub API error 404/.test(r.content?.[0]?.text||'')&&!r.structuredContent?.content)return null;
    if(r.isError||!r.structuredContent?.content)throw Error('READ_FAILED');
    return JSON.parse(r.structuredContent.content);
  }
  return engine=>({
    clock:async()=>{
      const r=await tools.exec_command({cmd:"date -u +%FT%TZ"});
      if(r.exit_code!==0)throw Error('CLOCK');
      return r.output.trim();
    },
    enabled:async()=> (await file('sandbox/adam03/control.json')).shadowEnabled===true,
    read:async path=>{if(!allowed.test(path))throw Error('PATH');return file(path,branch,true)},
    create:async(path,r)=>{
      if(!allowed.test(path)||r.mode!=='SHADOW_ONLY'||path!=='sandbox/adam03/runs/'+r.day+'/'+r.slot+'.json')throw Error('PATH');
      const res=await tools.mcp__codex_apps__github_create_file({repository_full_name,branch,path,
        content:JSON.stringify(r,null,2)+'\n',message:'ADAM-03 simulation only '+r.day+' '+r.slot});
      if(!res.structuredContent?.commit_sha)throw Error('CREATE_FAILED');
    },
    daily:async role=>{
      if(!Object.hasOwn(ids,role))throw Error('ROLE');
      const r=await tools.mcp__codex_apps__library_read({read:[{ref_id:ids[role],mode:'full',max_lines:2000}]});
      const x=r.structuredContent.results[0];
      if(x.library_file_id!==ids[role]||x.has_more)throw Error('SOURCE');
      return {version:x.version_id,modified:x.modified_at,body:x.content.join('')};
    },
    market:async plan=>{
      const r=await tools.mcp__codex_apps__github_fetch_commit({repo_full_name:repository_full_name,commit_sha:'main'});
      const revision=r.structuredContent.commit.sha;
      const inputs=await Promise.all(['public/data/live.json','public/data/posted.json','ops/posting_log.json','public/data/selvim-radar.json'].map(p=>file(p,revision)));
      return {...engine.project(plan,...inputs),revision};
    }
  });
};
